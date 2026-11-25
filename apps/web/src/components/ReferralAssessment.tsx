import { useId, useRef, useState } from "react";
import { actionTitles, assessReferral, emptyReferralAnswers, referralChannels, type ReferralAnswers } from "../referral";

const yesNo = { yes: "有", no: "未发现", unknown: "不清楚" };
const questions = {
  safety: {
    label: "安全线索出现在什么情境？",
    options: {
      current: "描述当前或近期的实际情况",
      context: "仅是培训引用、否定表述或既往叙述",
      none: "未发现相关线索",
      unknown: "不清楚",
    },
  },
  source: {
    label: "线索从哪里来？",
    options: { observed: "辅导员本人观察", student: "学生直接表达", reported: "他人转述", unknown: "来源待核实" },
  },
  verifiable: {
    label: "现在能核实当前情况吗？",
    options: { yes: "能", no: "暂时不能", unknown: "不清楚" },
  },
  impact: {
    label: "困扰是否持续、明显加重或影响日常学习和生活？",
    options: yesNo,
  },
  support: {
    label: "学生是否主动求助，或已有专业人员跟进且需要协调？",
    options: { requested: "学生希望获得专业帮助", following: "已有专业跟进，需要协调", none: "未发现上述需求", unknown: "不清楚" },
  },
  scope: {
    label: "是否有需要他人协助的职责或披露问题？",
    options: { disclosure: "需要核对保密或家长告知范围", professional: "需要职责范围外的专业判断", within: "可在现有职责内继续核实", unknown: "不清楚" },
  },
} satisfies { [K in keyof Omit<ReferralAnswers, "immediate">]: { label: string; options: Record<Exclude<ReferralAnswers[K], "">, string> } };

export function ReferralAssessment() {
  const [answers, setAnswers] = useState(emptyReferralAnswers);
  const [advice, setAdvice] = useState<ReturnType<typeof assessReferral> | null>(null);
  const result = useRef<HTMLHeadingElement>(null);
  const id = useId();

  function showAdvice(input: ReferralAnswers) {
    setAdvice(assessReferral(input));
    requestAnimationFrame(() => result.current?.focus());
  }

  function change<K extends keyof ReferralAnswers>(field: K, value: ReferralAnswers[K]) {
    setAnswers({ ...answers, [field]: value });
    setAdvice(null);
  }

  function question<K extends keyof typeof questions>(field: K) {
    const { label, options } = questions[field];
    return (
      <div className="referral-question">
        <label htmlFor={`${id}-${field}`}>{label}</label>
        <select id={`${id}-${field}`} value={answers[field]} onChange={event => change(field, event.target.value as ReferralAnswers[K])}>
          <option value="">请选择</option>
          {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
      </div>
    );
  }

  return (
    <details className="referral-assessment">
      <summary>判断下一步 <span>可选 · 虚构场景</span></summary>
      <p>请用虚构场景试填。结果用于预览分流口径，选项仅保留在本次面板内。</p>
      <form className="referral-form" onSubmit={event => { event.preventDefault(); showAdvice(answers); }}>
        <div className="referral-question">
          <label htmlFor={`${id}-immediate`}>是否需要立即请校内人员协助？</label>
          <select id={`${id}-immediate`} value={answers.immediate} onChange={event => change("immediate", event.target.value as ReferralAnswers["immediate"])}>
            <option value="">请选择</option>
            <option value="yes">当前需要立即协助</option>
            <option value="no">目前未发现需要立即协助</option>
            <option value="unknown">不清楚</option>
          </select>
        </div>
        {answers.immediate !== "yes" && <>
          {question("safety")}
          {answers.safety === "current" && <>
            {question("source")}
            {question("verifiable")}
          </>}
          {question("impact")}
          {question("support")}
          {question("scope")}
        </>}
        <button type="submit">查看行动建议</button>
      </form>
      {advice && (
        <section className={advice.action === "urgent" ? "referral-advice urgent" : "referral-advice"}>
          <h4 ref={result} tabIndex={-1}>{actionTitles[advice.action]}</h4>
          <p>{advice.reason}</p>
          <p><strong>待核实</strong></p>
          <ul>{advice.toConfirm.map(item => <li key={item}>{item}</li>)}</ul>
          <p><strong>联系路径</strong> {referralChannels[advice.channel]}</p>
        </section>
      )}
    </details>
  );
}
