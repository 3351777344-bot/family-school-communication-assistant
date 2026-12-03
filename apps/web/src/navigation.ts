export const workbenchPages = {
  analysis: { title: "准备家校沟通", description: "整理记录，核准可告知的内容，再拟稿和审查。" },
  form: { title: "快速填写", description: "直接填写已掌握的情况，生成初稿后由你核对。" },
  practice: { title: "练习家校对话", description: "选择虚构案例，与模拟家长对话。结束后可生成复盘。" },
  review: { title: "沟通复盘", description: "结合本次练习原话，查看表达反馈和改进建议。" },
} as const;

export type Page = "home" | keyof typeof workbenchPages;
export type PracticeStage = "new" | "active" | "empty-ended" | "ready-for-review" | "reviewed";

export const practiceEntry = {
  new: { page: "practice", action: "开始演练" },
  active: { page: "practice", action: "继续练习" },
  "empty-ended": { page: "practice", action: "回看演练" },
  "ready-for-review": { page: "review", action: "前往复盘" },
  reviewed: { page: "review", action: "查看复盘" },
} as const satisfies Record<PracticeStage, { page: "practice" | "review"; action: string }>;

export function pageFromHash(hash: string): Page {
  const value = hash.replace(/^#\/?/, "");
  return Object.hasOwn(workbenchPages, value) ? value as keyof typeof workbenchPages : "home";
}

export const pageHref = (page: Page) => page === "home" ? "#/" : `#/${page}`;
