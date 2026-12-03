const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { generateValidated } = require('../../app/graph-runtime');
const { OutputError } = require('../../app/prepare-output');
const { ModelError } = require('../../app/model-client');

test('并发运行的图各自校验和修复，保留独立的模型上下文、用量与失败规则', async () => {
  async function run(label) {
    const messages = [{ role: 'user', content: label }];
    const result = await generateValidated(messages, {
      async complete(prompt) {
        assert.equal(prompt[0].content, label);
        await new Promise(resolve => setImmediate(resolve));
        const repaired = prompt.length === 2;
        return { content: repaired ? prompt[1].content : 'invalid', usage: repaired ? 2 : 1 };
      },
      validate(content) {
        if (content !== label) throw new OutputError(label, '需修复', 'TEST_RULE');
        return content;
      },
      repair(error, previous) {
        assert.equal(previous, 'invalid');
        return [{ role: 'user', content: error.field }];
      }
    });
    assert.equal(messages.length, 1);
    assert.deepEqual(result.usage, [1, 2]);
    assert.deepEqual(result.failures.map(({ field, rule }) => ({ field, rule })), [{ field: label, rule: 'TEST_RULE' }]);
    return result.value;
  }
  assert.deepEqual(await Promise.all([run('梳理'), run('复盘')]), ['梳理', '复盘']);
});

test('校验修复时上游失败保留原错误，累计一次已收到的响应且不发第三次请求', async () => {
  const upstreamError = new ModelError('MODEL_TIMEOUT', '请求超时', 504);
  let calls = 0;
  let recorded;
  await assert.rejects(generateValidated([], {
    async complete() {
      if (++calls === 2) throw upstreamError;
      return { content: 'invalid', usage: { total_tokens: 5 } };
    },
    validate() { throw new OutputError('reply', '格式无效'); },
    repair() { return []; },
    recordFailure(error, { usage, failures }) {
      recorded = { error, usage, fields: failures.map(failure => failure.field) };
    }
  }), error => error === upstreamError);
  assert.equal(calls, 2);
  assert.deepEqual(recorded, { error: upstreamError, usage: [{ total_tokens: 5 }], fields: ['reply'] });
});

test('宿主或父运行打开追踪和详细日志时，应用图不外发或记录输入', () => {
  const script = `
    const assert = require('node:assert/strict');
    let requests = 0;
    globalThis.fetch = async () => { requests++; return new Response('{}'); };
    const { getCurrentRunTree, withRunTree } = require('langsmith/traceable');
    const { generateValidated } = require(${JSON.stringify(require.resolve('../../app/graph-runtime'))});

    async function run() {
      await withRunTree({ tracingEnabled: true }, async () => {
        assert.equal(getCurrentRunTree(true).tracingEnabled, true);
        const result = await generateValidated([{ role: 'user', content: 'TRACE_PRIVATE_FIXTURE' }], {
          complete() {
            assert.equal(getCurrentRunTree(true).tracingEnabled, false);
            return { content: '虚构回复' };
          },
          validate: content => content
        });
        assert.equal(result.value, '虚构回复');
      });
    }
    run().catch(error => { console.error(error); process.exitCode = 1; });
    process.on('beforeExit', () => assert.equal(requests, 0));
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8', timeout: 10000,
    env: { ...process.env, LANGSMITH_TRACING: 'true', LANGSMITH_TRACING_V2: 'true',
      LANGCHAIN_TRACING: 'true', LANGCHAIN_TRACING_V2: 'true', LANGCHAIN_VERBOSE: 'true' }
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /TRACE_PRIVATE_FIXTURE/);
});
