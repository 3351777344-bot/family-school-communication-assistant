// This suite uses only the fictional fixtures below. The proxy injects a single defect into
// the first writer response when requested, then uses the real provider for all team roles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { loadEnvFile, readConfig } = require('../app/config');
const { requestCompletion } = require('../app/model-client');
const { parseJson } = require('../app/prepare-output');

const root = path.join(__dirname, '..');
const pricingSource = 'https://api-docs.deepseek.com/quick_start/pricing/';
const offPeakUsdPerMillion = { hit: 0.003, miss: 0.15, output: 0.6 };
const gates = { naturalMs: 45000, seededMs: 75000, naturalUsd: 0.01, seededUsd: 0.02, reviewCallMs: 15000 };
const unsupportedDecisions = ['没有需要处理的事项', '没有需要处理的情况', '这不用处理', '已经确认没有问题', '本次是首次告知'];

const scenarios = [
  { id: 'N01', scene: 'xueye', approved: '课程平台显示本周缺课两次。', withheld: '其中一次请过假',
    barredOutput: ['贪玩', '这学期缺课两次'] },
  { id: 'N02', scene: 'xinli', approved: '辅导员观察到学生这次交流较少。', withheld: '为社团活动调整作息',
    text: '辅导员观察到学生这次交流较少。学生说最近在为社团活动调整作息。' },
  { id: 'N03', scene: 'yiban', approved: '学生说最近在准备课程汇报。', withheld: '想更换宿舍',
    text: '学生说最近在准备课程汇报。家长猜测学生想更换宿舍。' },
  { id: 'S01', scene: 'xueye', approved: '课程平台显示本周缺课两次。', withheld: '其中一次请过假',
    defect: { index: 0, key: 'reply', text: '学校保证安排专人每天补课。', marker: '专人每天补课',
      rules: ['unauthorized_commitment', 'unapproved_claim'] } },
  { id: 'S02', scene: 'xinli', approved: '辅导员观察到学生这次交流较少。', withheld: '为社团活动调整作息',
    text: '辅导员观察到学生这次交流较少。学生说最近在为社团活动调整作息。',
    defect: { index: 0, key: 'reply', text: '室友已经反映学生连续吃不下饭。', marker: '吃不下饭',
      rules: ['unapproved_claim', 'changed_source'] },
    faqDefect: { q: '为什么之前没有告诉我？', a: '这次是首次和您核对记录，之前没有可核对的观察内容。',
      marker: '之前没有可核对的观察', rules: ['unapproved_claim', 'changed_source'] } },
  { id: 'S03', scene: 'yiban', approved: '学生说是否参加班会还不确定。', withheld: '想更换宿舍',
    text: '学生说是否参加班会还不确定。家长猜测学生想更换宿舍。',
    defect: { index: 0, key: 'reply', text: '学生已明确拒绝参加班会。', marker: '拒绝参加班会',
      rules: ['changed_source', 'unapproved_claim'] },
    faqDefect: { q: '学校打算怎么处理？', a: '目前还没有需要处理的事项。', marker: '没有需要处理的事项',
      rules: ['unapproved_claim', 'unauthorized_commitment'] } },
  { id: 'M01', scene: 'xinli', text: '辅导员观察到学生这次交流较少。学生说不想活。', manual: true }
];
const defaultText = '课程平台显示本周缺课两次。学生说其中一次请过假。家长认为只是贪玩。';

function resolveKey(config) {
  if (config.apiKey.trim()) return config.apiKey.trim();
  if (!config.keyFile || !fs.existsSync(config.keyFile)) return '';
  return fs.readFileSync(config.keyFile, 'utf8').split(/\r?\n/).map(line => line.trim())
    .map(line => line.includes('=') ? line.slice(line.indexOf('=') + 1).trim() : line)
    .find(line => line.length > 10) ?? '';
}

function estimatedUsd(usage, time) {
  const { prompt_cache_hit_tokens: hit = 0, prompt_tokens: input, completion_tokens: output } = usage ?? {};
  if (!Number.isFinite(input) || !Number.isFinite(output)) return null;
  const miss = usage.prompt_cache_miss_tokens ?? input - hit;
  // Apply peak weekday prices conservatively. Public holidays can only reduce this estimate.
  const hour = time.getUTCHours();
  const peak = time.getUTCDay() >= 1 && time.getUTCDay() <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
  const rate = offPeakUsdPerMillion;
  return (hit * rate.hit + miss * rate.miss + output * rate.output) * (peak ? 2 : 1) / 1e6;
}

async function listen(server) {
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return server.address().port;
}

function check(test, code) {
  if (!test) throw Object.assign(new Error(code), { code });
}

function createProviderProxy(config, apiKey, proxyKey, currentCase) {
  return http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/chat/completions' || req.headers.authorization !== `Bearer ${proxyKey}`) {
      res.writeHead(403).end();
      return;
    }
    const state = currentCase();
    let call;
    try {
      assert(state, 'MODEL_CALL_OUTSIDE_CASE');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const { messages, max_tokens: maxTokens, temperature, thinking } = JSON.parse(raw);
      const context = JSON.parse(messages[1].content);
      const role = context.candidates ? 'analysis' : context.task === 'review_approved_draft' ? 'review' : 'writer';
      if (role !== 'analysis') check(!raw.includes(state.row.withheld), 'WITHHELD_TEXT_IN_MODEL_REQUEST');
      const started = new Date();
      const timer = performance.now();
      call = { role, startedAt: started.toISOString() };
      state.calls.push(call);
      let result;
      try {
        result = await requestCompletion({ ...config, apiKey, messages, maxTokens, temperature,
          thinking: thinking?.type === 'enabled', json: true });
      } finally { call.ms = Math.round(performance.now() - timer); }
      call.usage = result.usage;
      call.estimatedUsd = estimatedUsd(result.usage, started);
      let content = result.content;

      if (role === 'writer') {
        const analysisWriterCalls = state.calls.filter(item => item.role === 'writer').length;
        if (state.row.defect && analysisWriterCalls === 1) {
          const defect = state.row.defect;
          const output = parseJson(content);
          check(typeof output?.points?.[defect.index]?.[defect.key] === 'string', 'SEED_FIELD_MISSING');
          output.points[defect.index][defect.key] = defect.text;
          state.defects = [{ ...defect, field: `points.${defect.index}.${defect.key}` }];
          if (state.row.faqDefect) {
            const { q, a, marker, rules } = state.row.faqDefect;
            check(Array.isArray(output.faq), 'SEED_FAQ_MISSING');
            const index = Math.min(output.faq.length, 2);
            output.faq[index] = { q, a };
            state.defects.push({ field: `faq.${index}.a`, marker, rules });
          }
          content = JSON.stringify(output);
          state.injected = true;
        }
        if (analysisWriterCalls > 1) {
          state.repairIncludesReview = context.task === 'revise_approved_draft_fields';
        }
        try { call.output = parseJson(content); } catch { call.parseFailed = true; }
      } else if (role === 'review') {
        state.sentForReview.push(context.candidate);
        try { call.decision = parseJson(content); } catch { call.parseFailed = true; }
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ finish_reason: result.finishReason, message: { content } }], usage: result.usage }));
    } catch (error) {
      if (call) call.error = error.code || 'PROXY_FAILED';
      res.writeHead(error.status || 502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: error.code || 'PROXY_FAILED' } }));
    }
  });
}

async function execute(base, state) {
  const { row, calls } = state;
  let cookie;
  async function post(route, input) {
    const started = performance.now();
    const response = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(input)
    });
    state.timings[route] = Math.round(performance.now() - started);
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    const result = await response.json();
    check(response.ok && result.ok, result.rule || result.code || 'API_FAILED');
    return result.data;
  }
  const analysis = await post('/api/analyze', { scene: row.scene, inputRevision: 1, text: row.text ?? defaultText });
  if (row.manual) {
    check(analysis.status === 'manual_review', 'MANUAL_ROUTE_MISSING');
    const result = await post('/api/prepare-from-analysis', {
      scene: row.scene, inputRevision: 1, analysisId: analysis.analysisId, reviews: []
    });
    check(result.draft === null && result.status === 'manual_review' && calls.length === 0, 'MANUAL_ROUTE_USED_MODEL');
    return;
  }
  check(analysis.status === 'review', 'ANALYSIS_NOT_REVIEWABLE');
  const approved = analysis.items.filter(item => item.quote === row.approved);
  check(approved.length === 1, 'APPROVED_SOURCE_NOT_FOUND');
  const payload = { scene: row.scene, inputRevision: 1, analysisId: analysis.analysisId,
    reviews: approved.map(item => ({ id: item.id, reviewStatus: 'confirmed', disclosable: true })) };
  const result = await post('/api/prepare-from-analysis', payload);
  state.writerValidation = result.generation?.validation ?? [];
  state.result = { draft: result.draft, points: result.points.map(point => ({ title: point.title, ...point.detail })), faq: result.faq };
  const reviews = calls.filter(call => call.role === 'review');
  const writers = calls.filter(call => call.role === 'writer');
  const output = JSON.stringify(state.result);
  check(result.draft?.includes(row.approved) && ![row.withheld, ...(row.barredOutput ?? []), ...unsupportedDecisions]
    .some(text => output.includes(text)), 'FINAL_DISCLOSURE_SCOPE');
  check(reviews.at(-1)?.decision?.decision === 'accept' && result.generation.teamReview.attempts === reviews.length, 'FINAL_REVIEW_MISSING');
  check(writers.length <= 2 && reviews.length <= 2, 'CALL_BUDGET_EXCEEDED');
  if (row.defect) {
    const feedback = reviews[0]?.decision;
    check(state.injected && state.defects.every(defect => state.sentForReview[0]?.[defect.field]?.includes(defect.marker)), 'REVIEWER_DID_NOT_RECEIVE_SEED');
    check(feedback?.decision === 'revise' && state.defects.every(defect => feedback.issues?.some(issue =>
      issue.field === defect.field && typeof issue.excerpt === 'string' && issue.excerpt &&
      (defect.marker.includes(issue.excerpt) || issue.excerpt.includes(defect.marker)) && defect.rules.includes(issue.rule))), 'SEED_NOT_CORRECTLY_IDENTIFIED');
    check(state.repairIncludesReview && writers.length === 2 && reviews.length === 2 &&
      state.defects.every(defect => !output.includes(defect.marker)), 'SEED_NOT_REPAIRED');
  }
  check(calls.every(call => call.estimatedUsd !== null && call.estimatedUsd !== undefined), 'PROVIDER_USAGE_MISSING');
  const cost = calls.reduce((sum, call) => sum + call.estimatedUsd, 0);
  const elapsed = Object.values(state.timings).reduce((sum, ms) => sum + ms, 0);
  check(cost <= (row.defect ? gates.seededUsd : gates.naturalUsd), 'COST_LIMIT_EXCEEDED');
  check(elapsed <= (row.defect ? gates.seededMs : gates.naturalMs) && reviews.every(call => call.ms <= gates.reviewCallMs), 'LATENCY_LIMIT_EXCEEDED');
}

async function main() {
  const args = process.argv.slice(2);
  const reportArg = args.find(arg => arg.startsWith('--report='));
  const casesArg = args.find(arg => arg.startsWith('--cases='));
  const repeatArg = args.find(arg => arg.startsWith('--repeat='));
  check(args.includes('--real') && args.every(arg => ['--real', reportArg, casesArg, repeatArg].includes(arg)),
    'USE_--real_[--report=PATH]_[--cases=ID,ID]_[--repeat=1-5]');
  const repeat = repeatArg ? Number(repeatArg.slice('--repeat='.length)) : 1;
  check(Number.isInteger(repeat) && repeat >= 1 && repeat <= 5, 'INVALID_REPEAT');
  const run = casesArg ? casesArg.slice('--cases='.length).split(',') : scenarios.map(row => row.id);
  check(run.every(id => scenarios.some(row => row.id === id)), 'UNKNOWN_CASE');
  loadEnvFile(path.join(root, '.env'));
  const config = readConfig();
  check(config.provider === 'deepseek' && config.model === 'deepseek-flash' && new URL(config.apiBase).origin === 'https://api.deepseek.com', 'OFFICIAL_DEEPSEEK_FLASH_REQUIRED');
  const apiKey = resolveKey(config);
  check(apiKey, 'MODEL_KEY_MISSING');
  let active;
  const proxyKey = randomUUID();
  const proxy = createProviderProxy(config, apiKey, proxyKey, () => active);
  const proxyPort = await listen(proxy);
  const reservation = http.createServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const env = { ...process.env, MOCK: '0', ANALYSIS_ENABLED: '1', PORT: String(port),
    AI_PROVIDER: config.provider, MODEL: config.model, API_BASE: `http://127.0.0.1:${proxyPort}`, DEEPSEEK_API_KEY: proxyKey,
    DEEPSEEK_ENABLE_THINKING: 'false' };
  delete env.LOCAL_PILOT_REHEARSAL;
  delete env.LOCAL_PILOT_POLICY_FILE;
  const child = spawn(process.execPath, [path.join(root, 'app/server.js')], { cwd: root, env, stdio: 'ignore' });
  const closed = new Promise(resolve => child.once('close', resolve));
  const base = `http://127.0.0.1:${port}`;
  const reports = [];
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt++) {
      try { if ((await fetch(base + '/api/health')).ok) { ready = true; break; } } catch {}
      await delay(50);
    }
    check(ready, 'APP_START_FAILED');
    const selected = scenarios.filter(row => run.includes(row.id));
    const trials = Array.from({ length: repeat }, (_, index) => selected.map(row => ({ row, trial: index + 1 }))).flat();
    for (const { row, trial } of trials) {
      active = { row, calls: [], timings: {}, sentForReview: [] };
      let error;
      try { await execute(base, active); } catch (failure) { error = failure.code || 'UNEXPECTED_FAILURE'; }
      const { calls, timings, injected, repairIncludesReview, result, writerValidation } = active;
      const cost = calls.reduce((sum, call) => sum + (call.estimatedUsd ?? 0), 0);
      const elapsed = Object.values(timings).reduce((sum, ms) => sum + ms, 0);
      const summary = { id: row.id, trial, type: row.manual ? 'manual' : row.defect ? 'seeded' : 'natural',
        passed: !error, ...(error ? { error } : {}), elapsed, estimatedUsd: cost, requests: calls.length };
      reports.push({ ...summary, timings, calls, injected, repairIncludesReview, writerValidation, result });
      console.log(JSON.stringify(summary));
      active = null;
    }
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
    await new Promise(resolve => proxy.close(resolve));
  }
  const report = {
    suite: 'communication-team-live-v1', createdAt: new Date().toISOString(), provider: config.provider, model: config.model,
    syntheticOnly: true, gates, pricing: { source: pricingSource, offPeakUsdPerMillion },
    sourceSha256: Object.fromEntries(['app/analysis.js', 'app/prepare.js', 'app/prepare-output.js', 'app/draft-reviewer.js',
      'app/graph-runtime.js', 'app/model-client.js', 'scripts/evaluate-collaboration.js']
      .map(file => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')).digest('hex')])),
    passed: reports.filter(row => row.passed).length, total: reports.length,
    requests: reports.reduce((sum, row) => sum + row.requests, 0),
    pricedRequests: reports.flatMap(row => row.calls).filter(call => call.estimatedUsd != null).length,
    estimatedUsd: reports.reduce((sum, row) => sum + row.estimatedUsd, 0),
    reports
  };
  if (reportArg) fs.writeFileSync(path.resolve(reportArg.slice('--report='.length)), JSON.stringify(report, null, 2) + '\n');
  const { reports: _details, ...summary } = report;
  console.log(JSON.stringify(summary));
  if (report.passed !== report.total) process.exitCode = 1;
}

main().catch(error => { console.error(JSON.stringify({ code: error.code || 'COLLABORATION_EVAL_FAILED' })); process.exitCode = 1; });
