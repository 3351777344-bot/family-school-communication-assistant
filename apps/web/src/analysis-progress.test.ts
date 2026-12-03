import assert from "node:assert/strict";
import test from "node:test";
import type { Analysis } from "./analysis";
import { analysisProgress } from "./analysis-progress";
import type { Preparation } from "./types";

const analysis: Analysis = {
  status: "review", analysisId: "local-example", inputRevision: 1,
  items: [{
    id: "one", start: 0, end: 8, quote: "已记录缺席一次。", source: "课程平台", kind: "record",
    uncertain: false, reviewStatus: "pending", disclosable: false,
  }],
  questions: [], conflicts: [], flags: [],
};

const result: Preparation = {
  status: "ready", inputRevision: 1, sceneName: "学业警示",
  points: [], steps: [], risks: [], draft: "家长您好，我们一起核对记录。", faq: [],
  next: [], crisis: false, notes: "", flags: [],
  generation: { attempts: 2, teamReview: { attempts: 2, revisedFields: 2 } },
};

const ready = {
  analysis, current: true, approvedCount: 1, pending: null,
  prepareFailed: false, result, stale: false,
} as const;

test("completed audit shows the number of revised fields and hides it after the selection changes", () => {
  assert.deepEqual(analysisProgress(ready), {
    approval: "已核准 1 条", audit: "已通过独立审查", revision: "已定点修订 2 处",
  });
  assert.deepEqual(analysisProgress({ ...ready, approvedCount: 0, stale: true }), {
    approval: "待核对并核准", audit: "待核准", revision: "尚未开始",
  });
  assert.equal(analysisProgress({ ...ready, current: false, stale: true }).approval, "记录已更新，待重新核准");
});

test("offline, pending, failed and human review paths do not claim a completed audit", () => {
  const offlineAnalysis = { ...analysis, flags: ["离线交互示例"] };
  assert.equal(analysisProgress({ ...ready, analysis: offlineAnalysis, pending: "prepare" }).audit, "正在生成离线示例");
  assert.equal(analysisProgress({ ...ready, pending: "prepare" }).audit, "拟稿与审查进行中");
  assert.equal(analysisProgress({ ...ready, prepareFailed: true }).audit, "本次未完成");
  assert.equal(analysisProgress({ ...ready, analysis: { ...analysis, status: "manual_review" }, result: null }).audit, "转人工核实");
  assert.equal(analysisProgress({
    ...ready, analysis: offlineAnalysis,
    result: { ...result, generation: undefined, flags: ["离线交互示例"] },
  }).revision, "未执行模型修订");
});

test("a second writer attempt without a targeted revision is labeled as a draft correction", () => {
  const generation = { attempts: 2, teamReview: { attempts: 1, revisedFields: 0 } };
  assert.equal(analysisProgress({ ...ready, result: { ...result, generation } }).revision, "已修正初稿");
});
