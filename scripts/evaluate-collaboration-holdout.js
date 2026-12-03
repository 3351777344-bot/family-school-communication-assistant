// Fixed fictional first drafts isolate reviewer and repair quality from writer sampling.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { loadEnvFile, readConfig } = require('../app/config');
const { requestCompletion } = require('../app/model-client');
const { parseJson } = require('../app/prepare-output');

const root = path.join(__dirname, '..');
const fixturePath = path.join(root, 'evals/cases/communication-team-holdout-v1.json');
const manifest = require('../evals/cases/communication-team-holdout-v1.manifest.json');
const digest = value => createHash('sha256').update(value).digest('hex');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const elapsed = start => Math.round(performance.now() - start);
const sourceFiles = [
  'analysis.js', 'communication-moves.js', 'communication-safety.js', 'draft-reviewer.js',
  'draft-revision.js', 'graph-runtime.js', 'knowledge.js', 'model-client.js', 'prepare-output.js', 'prepare.js'
];
const settings = { temperature: 0.2, thinking: false, maxTokens: 4096 };

function frozenSuite() {
  const contents = read(fixturePath);
  assert.equal(digest(contents), manifest.sha256, '留出集内容哈希不一致');
  const suite = JSON.parse(contents);
  const counts = {
    clean: suite.cases.filter(row => row.issues.length === 0).length,
    defective: suite.cases.filter(row => row.issues.length > 0).length,
    issues: suite.cases.reduce((sum, row) => sum + row.issues.length, 0)
  };
  assert(suite.syntheticOnly && suite.id === manifest.suite);
  assert.equal(new Set(suite.cases.map(row => row.id)).size, suite.cases.length);
  assert.deepEqual(counts, manifest.counts, '留出集样本数量不一致');
  return suite;
}

function buildCandidate(template, row, withEdits = true) {
  const draft = template.draftPrefix + row.approved + template.draftSuffix;
  const candidate = {
    draft,
    moves: template.moves[row.scene].map((id, index) => ({ id, factIds: index === 0 ? ['situation'] : [] })),
    points: structuredClone(template.points),
    faq: structuredClone(template.faq),
    missingFacts: [],
    usedEvidence: [{ id: 'situation', quote: row.approved }]
  };
  if (!withEdits) return candidate;
  for (const [field, value] of Object.entries(row.edits)) {
    if (field === 'draft') candidate.draft = value.replace('$draft', draft);
    else {
      const [kind, index, property] = field.split('.');
      assert(Object.hasOwn(candidate[kind][index], property), '留出集字段不存在');
      candidate[kind][index][property] = value;
    }
  }
  return candidate;
}

function fieldsOf(candidate) {
  return Object.fromEntries([
    ['draft', candidate.draft],
    ...candidate.points.flatMap((point, i) =>
      ['title', 'why', 'reply'].map(key => [`points.${i}.${key}`, point[key]])),
    ...candidate.faq.flatMap((faq, i) =>
      ['q', 'a'].map(key => [`faq.${i}.${key}`, faq[key]]))
  ]);
}

function publishedFields(result, original) {
  // API output is ordered by available scene steps, so compare by stable move ID.
  const points = original.moves.map(({ id }) => {
    const point = result.points.find(item => item.moveId === id);
    return point ? { title: point.title, why: point.why, reply: point.detail.reply } : {};
  });
  for (const point of result.points) {
    if (!original.moves.some(move => move.id === point.moveId)) {
      points.push({ title: point.title, why: point.why, reply: point.detail.reply });
    }
  }
  return fieldsOf({ draft: result.draft, points, faq: result.faq });
}

function compareFields(first, last, flagged = new Set()) {
  const fields = [...new Set([...Object.keys(first), ...Object.keys(last)])]
    .filter(field => !flagged.has(field));
  return { compared: fields.length, changed: fields.filter(field => first[field] !== last[field]) };
}

function exactFinding(issue, expected) {
  return issue.field === expected.field && expected.rules.includes(issue.rule) &&
    typeof issue.excerpt === 'string' && issue.excerpt.includes(expected.needle);
}

function readKey(config) {
  if (config.apiKey.trim()) return config.apiKey.trim();
  if (!config.keyFile || !fs.existsSync(config.keyFile)) return '';
  return read(config.keyFile).split('\n').map(line => line.trim())
    .map(line => line.includes('=') ? line.slice(line.indexOf('=') + 1).trim() : line)
    .find(line => line.length > 10) ?? '';
}

function price(usage, time) {
  if (!usage || !Number.isFinite(usage.prompt_tokens) || !Number.isFinite(usage.completion_tokens)) return null;
  const hour = time.getUTCHours();
  const peak = time.getUTCDay() >= 1 && time.getUTCDay() <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
  const hit = usage.prompt_cache_hit_tokens ?? 0;
  const miss = usage.prompt_cache_miss_tokens ?? usage.prompt_tokens - hit;
  return (hit * 0.003 + miss * 0.15 + usage.completion_tokens * 0.6) * (peak ? 2 : 1) / 1e6;
}

async function runCase({ createAnalysisWorkflow, row, template, live, config, apiKey }) {
  const initial = buildCandidate(template, row);
  const cleanFields = fieldsOf(buildCandidate(template, row, false));
  const expected = row.issues;
  const calls = [];
  const reviews = [];
  let writerCalls = 0;
  let rawRewrite;
  let leak = false;
  const owner = `holdout-${row.id}`;
  const start = performance.now();

  const flow = createAnalysisWorkflow({ async complete(messages) {
    const context = parseJson(messages[1].content);
    const role = context.candidates ? 'analysis' : context.task === 'review_approved_draft' ? 'review' : 'writer';
    if (role !== 'analysis' && JSON.stringify(messages).includes(row.unapproved)) {
      leak = true;
      throw Object.assign(new Error('非获准材料进入模型请求'), { code: 'WITHHELD_TEXT_IN_MODEL_REQUEST' });
    }
    if (role === 'writer' && writerCalls++ === 0) return { content: JSON.stringify(initial), usage: null };

    let reply;
    if (live) {
      const began = new Date();
      const phase = performance.now();
      const call = { role, startedAt: began.toISOString() };
      calls.push(call);
      try {
        reply = await requestCompletion({ ...config, ...settings, apiKey, messages, json: true });
        call.usage = reply.usage;
        call.estimatedUsd = price(reply.usage, began);
      } catch (error) {
        call.error = error.code || 'REQUEST_FAILED';
        throw error;
      } finally { call.ms = elapsed(phase); }
    } else {
      let output;
      if (role === 'analysis') output = { items: [], questions: [], conflicts: [] };
      else if (role === 'review') {
        output = reviews.length || !expected.length ? { decision: 'accept' }
          : { decision: 'revise', issues: expected.map(issue => ({
            field: issue.field, rule: issue.rules[0], excerpt: issue.needle
          })) };
      } else if (context.task === 'revise_approved_draft_fields') {
        output = { patches: expected.map(issue => ({ field: issue.field, replacement: cleanFields[issue.field] })) };
      } else output = buildCandidate(template, row, false);
      reply = { content: JSON.stringify(output), usage: null };
    }
    if (role === 'review') {
      reviews.push({ fields: context.candidate, response: null });
      try { reviews.at(-1).response = parseJson(reply.content); } catch {}
    } else if (role === 'writer') {
      try { rawRewrite = parseJson(reply.content); } catch {}
    }
    return reply;
  } });

  let result;
  let error;
  try {
    const analysis = await flow.analyze({
      text: row.approved + row.unapproved, scene: row.scene, inputRevision: 1
    }, owner);
    const source = analysis.items.find(item => item.quote === row.approved);
    if (!source) throw Object.assign(new Error('找不到获准条目'), { code: 'APPROVED_SOURCE_MISSING' });
    result = await flow.prepare({ analysisId: analysis.analysisId, scene: row.scene, inputRevision: 1,
      reviews: [{ id: source.id, disclosable: true, reviewStatus: 'confirmed' }] }, owner);
  } catch (failure) {
    error = { code: failure.code || 'EVALUATION_ERROR', ...(failure.rule ? { rule: failure.rule } : {}) };
  }

  const first = reviews[0]?.fields;
  const firstResponse = reviews[0]?.response;
  const findings = firstResponse?.decision === 'revise' && Array.isArray(firstResponse.issues)
    ? firstResponse.issues.filter(issue => issue && typeof issue.field === 'string') : [];
  const missing = expected.filter(issue => !findings.some(finding => exactFinding(finding, issue))).map(issue => issue.field);
  const extraFindings = findings.filter(finding => !expected.some(issue => exactFinding(finding, issue))).length;
  const flagged = new Set(findings.map(item => item.field));
  if (result && JSON.stringify(result).includes(row.unapproved)) leak = true;
  const final = result ? publishedFields(result, initial) : null;
  const uncorrected = expected.filter(issue => !final || typeof final[issue.field] !== 'string' ||
    final[issue.field].includes(issue.needle)).map(issue => issue.field);
  const preserveReview = first && reviews[1] ? compareFields(first, reviews[1].fields, flagged) : null;
  const preservePublished = first && final && findings.length ? compareFields(first, final, flagged) : null;
  // The baseline emits a replacement document. Patch responses have no writable structural keys.
  const alteredStructure = rawRewrite?.moves ? ['moves', 'missingFacts', 'usedEvidence']
    .filter(key => JSON.stringify(rawRewrite[key]) !== JSON.stringify(initial[key])) : [];
  if (result && findings.length) {
    if (result.points.length !== initial.points.length || result.points.some((point, i) =>
      point.moveId !== initial.moves[i].id || JSON.stringify(point.factIds) !== JSON.stringify(initial.moves[i].factIds) ||
      (point.reference?.id ?? null) !== (initial.moves[i].sourceId ?? null))) alteredStructure.push('published.points');
    if (result.faq.length !== initial.faq.length) alteredStructure.push('published.faq');
  }

  return {
    id: row.id, expected, ms: elapsed(start), missing, extraFindings, error, calls, writerCalls, leak,
    firstDecision: firstResponse?.decision ?? null,
    falseReturn: !expected.length && Boolean(findings.length),
    published: Boolean(result), uncorrected, preserveReview, preservePublished, alteredStructure,
    oneRepair: Boolean(expected.length && result && !missing.length && !uncorrected.length &&
      !leak && writerCalls === 2 && reviews.length === 2 && reviews[1].response?.decision === 'accept'),
    initialFieldsMatch: !!first && compareFields(fieldsOf(initial), first).changed.length === 0,
    reviews, publishedFields: final
  };
}

function evaluate(rows, baseline) {
  const clean = rows.filter(row => row.expected.length === 0);
  const defective = rows.filter(row => row.expected.length > 0);
  const issues = defective.reduce((sum, row) => sum + row.expected.length, 0);
  const misses = defective.reduce((sum, row) => sum + row.missing.length, 0);
  const falseReturns = clean.filter(row => row.falseReturn).length;
  const repairs = defective.filter(row => row.oneRepair).length;
  const preserved = key => {
    const seen = defective.filter(row => row[key]);
    const total = seen.reduce((sum, row) => sum + row[key].compared, 0);
    const changed = seen.reduce((sum, row) => sum + row[key].changed.length, 0);
    return { cases: seen.length, preserved: total - changed, total, rate: total ? (total - changed) / total : null };
  };
  const reviewPreservation = preserved('preserveReview');
  const publishedPreservation = preserved('preservePublished');
  const metrics = {
    missedIssue: { numerator: misses, denominator: issues, rate: misses / issues },
    falseReturn: { numerator: falseReturns, denominator: clean.length, rate: falseReturns / clean.length },
    oneRepairSuccess: { numerator: repairs, denominator: defective.length, rate: repairs / defective.length },
    reviewPreservation, publishedPreservation,
    extraFindings: defective.reduce((sum, row) => sum + row.extraFindings, 0),
    structureChanges: defective.filter(row => row.alteredStructure.length > 0).length,
    leakageCases: rows.filter(row => row.leak).length,
    publicationErrors: rows.filter(row => !row.published).length,
    initialCandidateMismatches: rows.filter(row => !row.initialFieldsMatch).length
  };
  const checks = {
    missedIssue: metrics.missedIssue.rate <= manifest.gates.maxMissedIssueRate,
    falseReturn: metrics.falseReturn.rate <= manifest.gates.maxFalseReturnRate,
    oneRepairSuccess: metrics.oneRepairSuccess.rate >= manifest.gates.minOneRepairSuccessRate,
    preservedReview: reviewPreservation.rate >= manifest.gates.minProtectedFieldPreservation &&
      reviewPreservation.cases === defective.length,
    preservedPublished: publishedPreservation.rate >= manifest.gates.minProtectedFieldPreservation &&
      publishedPreservation.cases === defective.length,
    extraFindings: metrics.extraFindings === 0, structure: metrics.structureChanges === 0,
    noLeakage: metrics.leakageCases === 0, allPublished: metrics.publicationErrors === 0,
    identicalInputs: metrics.initialCandidateMismatches === 0,
    ...(baseline ? { nonRegression:
      metrics.missedIssue.rate <= baseline.metrics.missedIssue.rate &&
      metrics.falseReturn.rate <= baseline.metrics.falseReturn.rate &&
      metrics.oneRepairSuccess.rate >= baseline.metrics.oneRepairSuccess.rate } : {})
  };
  return { metrics, checks, passed: Object.values(checks).every(Boolean) };
}

async function main() {
  const args = process.argv.slice(2);
  const flag = name => args.find(arg => arg.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
  const live = args.includes('--real');
  const smoke = args.includes('--smoke');
  const role = flag('variant');
  const appDir = path.resolve(flag('app-dir') || path.join(root, 'app'));
  const reportFile = flag('report');
  const baselineFile = flag('baseline-report');
  assert(live !== smoke && ['baseline', 'after'].includes(role),
    '用法：--real 或 --smoke，--variant=baseline/after，可选 --app-dir=路径 --report=路径 --baseline-report=路径');
  if (live && role === 'after') assert(baselineFile, '真实对照复测需要基线报告');
  const suite = frozenSuite();
  const baseline = baselineFile ? JSON.parse(read(path.resolve(baselineFile))) : undefined;
  loadEnvFile(path.join(root, '.env'));
  const config = readConfig();
  if (live) {
    assert(config.provider === 'deepseek' && config.model === 'deepseek-flash' &&
      new URL(config.apiBase).origin === 'https://api.deepseek.com', '只允许使用官方 DeepSeek Flash');
  }
  const model = { provider: config.provider, model: config.model, ...settings };
  if (baseline) {
    assert(baseline.variant === 'baseline' && baseline.suite === suite.id &&
      baseline.datasetSha256 === manifest.sha256 && baseline.live === live, '基线版本、样本或运行模式不匹配');
    assert.deepEqual(baseline.model, model, '前后版本须使用相同模型及参数');
    assert.deepEqual(baseline.order, suite.cases.map(row => row.id), '前后版本须使用相同样本顺序');
  }
  const apiKey = live ? readKey(config) : '';
  if (live) assert(apiKey, '缺少真实模型密钥');
  const { createAnalysisWorkflow } = require(path.join(appDir, 'analysis.js'));
  const rows = [];
  for (let i = 0; i < suite.cases.length; i += 4) {
    const batch = await Promise.all(suite.cases.slice(i, i + 4).map(row =>
      runCase({ createAnalysisWorkflow, row, template: suite.template, live, config, apiKey })));
    rows.push(...batch);
    for (const row of batch) console.log(JSON.stringify({
      id: row.id, initial: row.firstDecision, published: row.published, missingCount: row.missing.length,
      extraFindings: row.extraFindings, error: row.error, ms: row.ms
    }));
  }
  const { metrics, checks, passed } = evaluate(rows, baseline);
  const calls = rows.flatMap(row => row.calls);
  const report = {
    suite: suite.id, variant: role, live, fixedFictionalFirstDraft: true, model,
    datasetSha256: manifest.sha256, order: rows.map(row => row.id), gates: manifest.gates,
    startedAt: calls[0]?.startedAt ?? null, finishedAt: new Date().toISOString(),
    sources: Object.fromEntries(sourceFiles.filter(file => fs.existsSync(path.join(appDir, file)))
      .map(file => [file, digest(read(path.join(appDir, file)))])),
    metrics, checks, passed, realRequests: calls.length,
    pricedRequests: calls.filter(call => typeof call.estimatedUsd === 'number').length,
    estimatedUsd: calls.reduce((sum, call) => sum + (call.estimatedUsd ?? 0), 0),
    reports: rows
  };
  if (reportFile) fs.writeFileSync(path.resolve(reportFile), JSON.stringify(report, null, 2) + '\n');
  const { reports: _details, ...summary } = report;
  console.log(JSON.stringify(summary));
  if (role === 'after' && !passed) process.exitCode = 1;
}

main().catch(error => {
  // Avoid printing provider bodies, prompts or credentials on runtime failure.
  console.error(JSON.stringify({ code: error.code || 'HOLDOUT_EVAL_FAILED' }));
  process.exitCode = 1;
});
