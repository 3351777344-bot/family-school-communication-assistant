import assert from "node:assert/strict";
import { test } from "node:test";
import { assessReferral, currentAssistanceStatus, emptyReferralAnswers, type ReferralAnswers } from "./referral";
import { initialState, type State } from "./state";
import type { Preparation } from "./types";

const ordinary: ReferralAnswers = {
  ...emptyReferralAnswers,
  immediate: "no", safety: "none", impact: "no", support: "none", scope: "within",
};

const scenarios = [
  { name: "确认立即协助时跳过其余问题并优先显示应急路径", input: { immediate: "yes", scope: "disclosure" }, action: "urgent", channel: "urgent" },
  { name: "近期转述待核实优先于披露会商", input: { safety: "current", source: "reported", verifiable: "no", scope: "disclosure" }, action: "verify", channel: "professional" },
  { name: "已有专业跟进不抵消现实安全线索", input: { safety: "current", support: "following" }, action: "verify", channel: "professional" },
  { name: "功能影响与主动求助可触发专业会商", input: { ...ordinary, impact: "yes", support: "requested" }, action: "consult", channel: "professional" },
  { name: "单独披露疑问走院系核对", input: { ...ordinary, scope: "disclosure" }, action: "consult", channel: "department" },
  { name: "普通沟通可继续核实", input: ordinary, action: "routine", channel: "department" },
  { name: "培训引用、否定语境和既往叙述保留待核实项", input: { ...ordinary, safety: "context" }, action: "routine", channel: "department", pending: /原话的时间、语境/ },
  { name: "仍不清楚安全情况时保留信息不足", input: { ...ordinary, safety: "unknown" }, action: "insufficient", channel: "department", pending: /现实安全线索/ },
  { name: "全空时保留人工入口", input: {}, action: "insufficient", channel: "department" },
] satisfies { name: string; input: Partial<ReferralAnswers>; action: string; channel: string; pending?: RegExp }[];

for (const { name, input, action, channel, pending } of scenarios) {
  test(name, () => {
    const advice = assessReferral({ ...emptyReferralAnswers, ...input });
    assert.equal(advice.action, action);
    assert.equal(advice.channel, channel);
    assert.ok(advice.reason);
    assert.ok(advice.toConfirm.length);
    if (pending) assert.match(advice.toConfirm.join(" "), pending);
  });
}

test("共享指引仅取当前结果的原因类别，并优先显示人工安全核实", () => {
  const result: Preparation = {
    inputRevision: 2, status: "manual_review", sceneName: "一般家校沟通", draft: null, crisis: true,
    points: [], steps: [], risks: [], faq: [], next: [], flags: [], notes: "", notices: ["可告知范围待核实"],
  };
  const state: State = { ...initialState, inputRevision: 2, result };
  assert.equal(currentAssistanceStatus(initialState), "ready");
  assert.equal(currentAssistanceStatus(state), "manual_review");
  assert.equal(currentAssistanceStatus({ ...state, inputRevision: 3 }), "ready");
  assert.equal(currentAssistanceStatus({ ...state, result: { ...result, status: "ready", draft: "示例" } }), "disclosure_pending");
});
