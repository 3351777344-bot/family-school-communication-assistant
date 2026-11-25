import { isStale, type State } from "./state";

export type AssistanceStatus = "ready" | "needs_information" | "manual_review" | "disclosure_pending";
export type AssistanceContext =
  | { source: "home" | "general" }
  | { source: "record"; status: AssistanceStatus };

export function currentAssistanceStatus(state: State): AssistanceStatus {
  if (!state.result || isStale(state)) return "ready";
  if (state.result.status === "manual_review") return "manual_review";
  if (state.result.notices?.length) return "disclosure_pending";
  return state.result.status;
}

// Use the school's existing procedures until campus-specific paths are approved.
export const referralChannels = {
  urgent: "按学校现行应急流程联系校内值班或应急处置人员。主渠道无法联系或处于非工作时段时，按本校预案查找备用渠道。",
  professional: "按学校现行流程联系心理健康教育中心或承担专业研判的校内人员。",
  department: "按学校现行流程联系院系负责人员，核对事实、职责或可告知范围。",
};

type Answer = "" | "yes" | "no" | "unknown";
export type ReferralAnswers = {
  immediate: Answer;
  safety: "" | "current" | "context" | "none" | "unknown";
  source: "" | "observed" | "student" | "reported" | "unknown";
  verifiable: Answer;
  impact: Answer;
  support: "" | "requested" | "following" | "none" | "unknown";
  scope: "" | "disclosure" | "professional" | "within" | "unknown";
};

export const emptyReferralAnswers: ReferralAnswers = {
  immediate: "", safety: "", source: "", verifiable: "", impact: "", support: "", scope: "",
};

type ReferralAction = "urgent" | "verify" | "consult" | "routine" | "insufficient";
type ReferralChannel = keyof typeof referralChannels;
type ReferralAdvice = {
  action: ReferralAction;
  reason: string;
  toConfirm: string[];
  channel: ReferralChannel;
};

export const actionTitles: Record<ReferralAction, string> = {
  urgent: "立即走校内应急流程",
  verify: "联系专业人员核实当前安全情况",
  consult: "请校内人员协助会商",
  routine: "可继续核实情况或准备沟通",
  insufficient: "信息不足，暂无法给出行动建议",
};

// Candidate rules for synthetic cases. Results have no effect on the records or API.
export function assessReferral(answers: ReferralAnswers): ReferralAdvice {
  if (answers.immediate === "yes") return {
    action: "urgent",
    reason: "辅导员确认当前需要立即协助。",
    toConfirm: ["由校内应急人员接手核实现场情况。"],
    channel: "urgent",
  };

  if (answers.safety === "current") {
    const toConfirm = ["核对当前情况及是否需要立即协助。"];
    if (answers.source === "reported") toConfirm.push("区分转述和直接观察，向知情人员核实。");
    if (!answers.source || answers.source === "unknown") toConfirm.push("核对线索来源。");
    if (answers.verifiable !== "yes") toConfirm.push("核对发生时间及可验证的事实。");
    return {
      action: "verify",
      reason: "已描述现实中的当前或近期安全线索，需由校内人员核实。",
      toConfirm,
      channel: "professional",
    };
  }

  const toConfirm: string[] = [];
  if (answers.immediate !== "no") toConfirm.push("当前是否需要立即协助。");
  if (answers.safety === "context") toConfirm.push("原话的时间、语境及是否有新的现实线索。");
  if (!answers.safety || answers.safety === "unknown") toConfirm.push("是否存在当前或近期的现实安全线索。");
  if (!answers.impact || answers.impact === "unknown") toConfirm.push("近期变化及对学习、生活的影响。");
  if (!answers.support || answers.support === "unknown") toConfirm.push("学生的求助意愿和现有跟进。");
  if (!answers.scope || answers.scope === "unknown") toConfirm.push("是否涉及职责或可告知范围。");

  const reasons: string[] = [];
  if (answers.impact === "yes") reasons.push("困扰持续、明显加重或影响日常生活");
  if (answers.support === "requested") reasons.push("学生希望获得专业帮助");
  if (answers.support === "following") reasons.push("已有专业跟进，需要协调");
  if (answers.scope === "professional") reasons.push("需要职责范围外的专业判断");
  if (answers.scope === "disclosure") {
    reasons.push("需要核对学生意愿、保密或家长告知范围");
    toConfirm.push("由有职责的人员核对可告知范围和例外。");
  }
  if (reasons.length) return {
    action: "consult",
    reason: `${reasons.join("，")}。`,
    toConfirm: toConfirm.length ? toConfirm : ["已有支持、负责接手的人员和后续安排。"],
    channel: reasons.length === 1 && answers.scope === "disclosure" ? "department" : "professional",
  };

  if (answers.immediate === "no" && (answers.safety === "none" || answers.safety === "context") &&
      answers.impact === "no" && answers.support === "none" && answers.scope === "within") return {
    action: "routine",
    reason: "目前填写的情况以常规核实或沟通事项为主。",
    toConfirm: [...toConfirm, "核对已知事实、信息来源和下一次沟通安排。"],
    channel: "department",
  };

  return {
    action: "insufficient",
    reason: "还缺少选择下一步所需的信息。",
    toConfirm,
    channel: "department",
  };
}
