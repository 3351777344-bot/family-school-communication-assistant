import type { MouseEventHandler } from "react";
import { agentPages, pageHref, type AgentPage } from "../navigation";
import type { Health } from "../types";

const agents = [
  { id: "analysis", step: "01 · 记录梳理", description: "梳理学生记录和待核实事项，区分事实来源与可告知范围。", action: "开始分析" },
  { id: "form", step: "02 · 话术准备", description: "整理沟通要点与问答参考，起草经核对的家长消息底稿。", action: "准备沟通" },
  { id: "practice", step: "03 · 对话练习", description: "围绕虚构角色卡与模拟家长多轮对话，按自己的节奏练习回应。", action: "进入演练" },
  { id: "review", step: "04 · 表达反馈", description: "结合练习原话回看沟通亮点，获取可替换表达与改进建议。", action: "查看复盘" },
] satisfies { id: AgentPage; step: string; description: string; action: string }[];

export function AgentHome({ health, healthError, onReferral }: {
  health: Health | null;
  healthError: boolean;
  onReferral?: MouseEventHandler<HTMLButtonElement>;
}) {
  const unavailableText = health ? "暂未开放" : healthError ? "请刷新重试" : "连接中…";

  return (
    <>
      <div className="home-intro">
        <div className="home-heading">
          <h1 id="home-title" tabIndex={-1}>家校工作台</h1>
          {health?.mock && <span className="mode-badge mock">离线示例</span>}
          {healthError && <span className="mode-badge" role="status">连接异常</span>}
        </div>
        <p className="home-subtitle">面向辅导员的日常沟通梳理、底稿核对与情景演练空间。</p>
      </div>
      {onReferral && (
        <section className="home-referral" aria-label="校内人工协助">
          <div className="home-referral-copy">
            <span className="referral-pill" aria-hidden="true">校内协同</span>
            <p>需要核实安全情况、请专业人员协助，或找院系共同处理？</p>
          </div>
          <button type="button" className="referral-trigger" aria-haspopup="dialog" onClick={onReferral}>
            人工转介 <span aria-hidden="true">→</span>
          </button>
        </section>
      )}
      <div className="agent-grid">
        {agents.map(({ id, step, description, action }) => {
          const enabled = id === "form" || (id === "analysis" ? health?.analysisEnabled : health?.practiceEnabled);
          const title = agentPages[id].title;

          return (
            <article key={id} className={`agent-card agent-${id}`}>
              <span className="agent-kicker" aria-hidden="true">{step}</span>
              <h2>{title}</h2>
              <p>{description}</p>
              {enabled ? (
                <a className="agent-card-action" href={pageHref(id)} aria-label={`${action} · ${title}`}>
                  {action}<span aria-hidden="true">→</span>
                </a>
              ) : (
                <span className="agent-card-status">{unavailableText}</span>
              )}
            </article>
          );
        })}
      </div>
    </>
  );
}
