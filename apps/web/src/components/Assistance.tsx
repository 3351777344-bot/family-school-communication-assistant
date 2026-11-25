import type { RefObject } from "react";
import { referralChannels, type AssistanceContext } from "../referral";
import { Dialog } from "./Dialog";
import { ReferralAssessment } from "./ReferralAssessment";

const guidance = {
  manual_review: {
    title: "先按校内流程核实安全情况",
    steps: [
      "请辅导员核实相关情况，按学校现行流程联系心理中心或承担专业研判的校内人员。",
      "涉及是否告知家长或如何处置，请交由有职责的校内人员按流程研判。",
    ],
  },
  disclosure_pending: {
    title: "先核实学生意愿与可告知范围",
    steps: [
      "先和学生核对哪些信息可以说明、哪些需要保密。",
      "披露范围或例外有疑问时，请向院系负责人员或校内心理中心核对适用流程。",
    ],
  },
  needs_information: {
    title: "先补充事实，或请校内同事协助核实",
    steps: [
      "按工作台的缺项提示核对联系目的、具体事件或已有观察。",
      "事实无法确认或超出本人职责时，请向院系负责人员或相应校内专业人员核实。",
    ],
  },
  ready: {
    title: "沟通卡住或需要专业判断时",
    steps: [
      "先暂停拟稿，梳理卡在哪一步、哪些情况仍待核实。",
      "按学校现行流程找院系负责人员协助。涉及心理健康或安全判断时，请联系心理中心或相应校内专业人员。",
    ],
  },
};

export function Assistance({ context, previewEnabled, returnFocusTo, onClose }: {
  context: AssistanceContext;
  previewEnabled: boolean;
  returnFocusTo: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const status = context.source === "record" ? context.status : "ready";
  const { title, steps } = guidance[status];
  return (
    <Dialog title={previewEnabled ? "人工转介" : "人工协助"} onClose={onClose} wide={previewEnabled} returnFocusTo={returnFocusTo}>
      {previewEnabled && (
        <section className="referral-paths" aria-label="现在需要人工协助">
          <h3>现在需要人工协助</h3>
          <dl>
            <div><dt>当前需要立即协助</dt><dd>{referralChannels.urgent}</dd></div>
            <div><dt>心理健康或安全核实</dt><dd>{referralChannels.professional}</dd></div>
            <div><dt>院系协助与沟通核对</dt><dd>{referralChannels.department}</dd></div>
          </dl>
          <p>具体联系方式、服务时间及备用入口待校方核验。请通过学校现行渠道联系，并由人工确认接收。</p>
        </section>
      )}
      {(!previewEnabled || status !== "ready") && <div className="detail-body">
        <h3>{title}</h3>
        <ol className="assistance-steps">{steps.map(step => <li key={step}>{step}</li>)}</ol>
      </div>}
      {previewEnabled ? <ReferralAssessment /> : <p>请通过学校现有渠道联系相关人员。</p>}
      <div className="dialog-actions">
        <button className="primary" onClick={onClose}>返回工作台</button>
      </div>
    </Dialog>
  );
}
