import { Lexer, Parser } from "./vendor/marked/marked";
import type { Translate } from "../view-types";
import { sessionDetail, type Card } from "./model";

// A button can describe a Markdown title without putting links inside its press target.
export function plainDecisionTitle(title: string) {
  const parser = new Parser({ gfm: true });
  const label = title.trim().replace(/^#{1,6}\s+/, "");
  return parser.parseInline(Lexer.lexInline(label), parser.textRenderer).replace(/\s+/g, " ").trim();
}

// Older coordinator reports combine status, evidence and the question in one text field.
function excerptQuestion(text: string, dedicatedQuestion: boolean) {
  const lines = text
    .replace(/^```[^\n]*\n[\s\S]*?(?:^```[^\n]*$|(?![\s\S]))/gm, "")
    .split(/\r?\n/)
    .filter(line => !/^\s*>/.test(line))
    .map(line => line.trim().replace(/^[-*•]\s+/, ""))
    .filter(Boolean);
  const marker = /(?:^|[\s;·|—])(?:\*\*|__)?(?:需要决策|我的决策|待决定(?:事项)?|决策请求|问题|决定事项|decision\s+(?:needed|required)|question)(?:\*\*|__)?\s*[:：](?:\*\*|__)?\s*/i;
  // A question that starts its own structured field can carry a checklist or code after it.
  if (dedicatedQuestion && text.includes("\n") && marker.exec(text.trimStart())?.index === 0) return text.trim();
  for (const [index, line] of lines.entries()) {
    const match = marker.exec(line);
    if (!match) continue;
    const after = line.slice(match.index + match[0].length).trim() || lines[index + 1] || "";
    if (after) return after.split(/(?<=[?？])\s|\s+(?=(?:依据|证据|状态|背景|下一步|근거|evidence|status|context)\s*[:：])/i)[0];
  }
  if (dedicatedQuestion) return text.trim();
  // Select an actual question without including a preceding status sentence or changing its words.
  for (const line of lines) {
    const question = line.split(/(?<=[.!。])\s+/).find(sentence => /[?？]/.test(sentence));
    if (question) return question.slice(0, question.search(/[?？]/) + 1);
  }
  return lines[0] || "";
}

export function decisionSummary({ session, note }: Card, t: Translate) {
  const decision = session.decision;
  const question = decision?.question || (note?.kind === "question" && note.text) || session.detail;
  const formal = !!session.nativePending || decision?.source === "permission";
  const raw = question.replace(/^(?:协调者判断|会话的确认请求) · /, "");
  const headline = formal ? sessionDetail(question, t)
    : decision?.source === "conversation" ? decision.questionMarkdown ?? raw
    : excerptQuestion(raw, !!decision || note?.kind === "question");
  const normalize = (text: string) => text.replace(/^(?:协调者判断|会话的确认请求) · /, "").trim();
  const evidence: string[] = [];
  for (const source of [question, session.detail, note?.kind !== "clear" && note?.text]) {
    const text = source && decision?.questionMarkdown && normalize(source) === normalize(question)
      ? decision.questionMarkdown : source;
    if (text && !evidence.some(prior => normalize(prior) === normalize(text))) evidence.push(text);
  }
  return {
    formal,
    headline: headline || t("打开会话以查看该决策。", "Open the session to review the decision."),
    evidence,
  };
}
