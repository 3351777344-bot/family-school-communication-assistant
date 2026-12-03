import type { Analysis } from "./analysis";
import type { Preparation } from "./types";

interface ProgressInput {
  analysis: Analysis | null;
  current: boolean;
  approvedCount: number;
  pending: "analyze" | "prepare" | null;
  prepareFailed: boolean;
  result: Preparation | null;
  stale: boolean;
}

export function analysisProgress({ analysis, current, approvedCount, pending, prepareFailed, result, stale }: ProgressInput) {
  const currentResult = stale ? null : result;
  const offline = current && analysis?.flags.includes("离线交互示例");
  const approval = pending === "analyze" ? "正在梳理记录"
    : current && analysis?.status === "manual_review" ? "暂停核准"
    : current && approvedCount > 0 ? `已核准 ${approvedCount} 条`
    : current && !analysis?.items.length ? "暂无可核准条目"
    : current ? "待核对并核准"
    : analysis ? "记录已更新，待重新核准" : "待梳理记录";

  if (pending === "prepare") {
    return { approval, audit: offline ? "正在生成离线示例" : "拟稿与审查进行中", revision: "等待本次结果" };
  }
  if (prepareFailed) {
    return { approval, audit: "本次未完成", revision: "本次结果未发布" };
  }
  if ((current && analysis?.status === "manual_review") || currentResult?.status === "manual_review") {
    return { approval, audit: "转人工核实", revision: "未执行" };
  }
  if (pending !== "analyze" && currentResult) {
    const audit = currentResult.generation?.teamReview;
    const revisedFields = audit?.revisedFields;
    if (audit && audit.attempts > 0) {
      const revision = typeof revisedFields === "number" && revisedFields > 0 ? `已定点修订 ${revisedFields} 处`
        : audit.attempts > 1 ? "已定点修订"
        : revisedFields === 0 && (currentResult.generation?.attempts ?? 0) > 1 ? "已修正初稿"
        : "无需修订";
      return { approval, audit: "已通过独立审查", revision };
    }
    if (currentResult.flags.includes("离线交互示例")) {
      return { approval, audit: "离线示例 · 未执行", revision: "未执行模型修订" };
    }
    return { approval, audit: "暂无审查记录", revision: "暂无修订记录" };
  }
  return { approval, audit: current && approvedCount > 0 ? "待生成底稿" : "待核准", revision: "尚未开始" };
}
