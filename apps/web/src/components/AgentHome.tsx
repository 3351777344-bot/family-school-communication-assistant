import type { MouseEventHandler } from "react";
import { pageHref, practiceEntry, workbenchPages, type PracticeStage } from "../navigation";
import type { Health } from "../types";

export function AgentHome({ health, healthError, practiceStage, onReferral }: {
  health: Health | null;
  healthError: boolean;
  practiceStage: PracticeStage;
  onReferral?: MouseEventHandler<HTMLButtonElement>;
}) {
  const unavailableText = health ? "暂未开放" : healthError ? "请刷新重试" : "连接中…";
  const preparationPage = health && !health.analysisEnabled ? "form" : "analysis";
  const practice = practiceEntry[practiceStage];

  return (
    <>
      <div className="home-intro">
        <div className="home-heading">
          <h1 id="home-title" tabIndex={-1}>家校工作台</h1>
          {health?.mock && <span className="mode-badge mock">离线示例</span>}
          {healthError && <span className="mode-badge" role="status">连接异常</span>}
        </div>
      </div>
      <div className="agent-grid">
        <article className="agent-card">
          <h2>{workbenchPages.analysis.title}</h2>
          <p>{preparationPage === "analysis" ? "粘贴或导入记录，核准可告知的内容，生成并审查家长底稿。" : "填写已掌握的情况，起草并核对家长沟通底稿。"}</p>
          <a className="agent-card-action" href={pageHref(preparationPage)}>
            开始准备<span aria-hidden="true">→</span>
          </a>
        </article>
        <article className="agent-card agent-practice">
          <h2>{workbenchPages.practice.title}</h2>
          <p>用虚构案例练习回应家长，结束后根据本次对话复盘。</p>
          {health?.practiceEnabled ? (
            <a className="agent-card-action" href={pageHref(practice.page)}>
              {practice.action}<span aria-hidden="true">→</span>
            </a>
          ) : <span className="agent-card-status">{unavailableText}</span>}
        </article>
      </div>
      {onReferral && (
        <section className="home-referral" aria-label="校内人工协助">
          <div className="home-referral-copy">
            <h2>人工协助</h2>
            <p>需要核实安全情况、请专业人员协助，或找院系共同处理？</p>
          </div>
          <button type="button" className="referral-trigger" aria-haspopup="dialog" onClick={onReferral}>
            查看校内渠道 <span aria-hidden="true">→</span>
          </button>
        </section>
      )}
    </>
  );
}
