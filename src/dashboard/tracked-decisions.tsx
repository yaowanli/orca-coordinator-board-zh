/** @jsxImportSource react */
// Paseo's TrackedDecisionCard (client/tracked-decisions.tsx): a ledger record with its questions, reply,
// queued reply, evidence and result.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { z } from "zod";
import { cancelQueuedReply, mentionsSecurityGate, resolveTrackedDecision, suggestedTrackedReply, trackedAnswerText, trackedPullTarget, usesSourceCoordinator, type TrackedDecision } from "../paseo/shared/tracked-decisions";
import { useDecisionInteraction } from "./decision-editing";
import { DecisionReplyInput } from "./decision-reply";
import { PhotoComposer, usePhotoDraft } from "./photo-composer";
import { TrackedPullStatus } from "./pull-requests";
import { call } from "./rpc";
import { SendButton } from "./send-input";
import { TrackedSessionChips, type TrackedSessionLinks } from "./tracked-session-chips";
import { Button, column, Disclose, ProjectText, row } from "./ui/controls";
import { useBoardLanguage } from "./ui/language";
import { Markdown } from "./ui/markdown";

export type Resolution = z.output<typeof resolveTrackedDecision.output>["status"];
export type ResolutionMode = "send" | "save" | "review";
type Props = {
  item: TrackedDecision; priorityLabel?: string; recipientId?: string | null; links: TrackedSessionLinks; children?: ReactNode; pull?: ReactNode;
  renderClarification?: (onDraftChange: (active: boolean) => void) => ReactNode;
  onResolved: (result: Resolution, mode?: ResolutionMode, answer?: string) => Promise<void> | void;
};
const kinds = {
  check: ["待审查", "Check"], answer: ["问题", "Question"], merge: ["合并审查", "Merge review"],
  approve: ["审批审查", "Approval review"], cleanup: ["后续处理", "Follow-up"], other: ["待决策", "Decision"],
} as const;
const messages = {
  sent: ["已发送回复并关闭记录。", "Reply sent and record closed."],
  queued: ["自动发送等待中", "Queued for automatic delivery"],
  busy: ["接收会话正在工作或等待权限确认。进入等待状态后即可发送。", "The recipient is busy or waiting for permission. Send when it is idle."],
  unconfirmed: ["发送结果尚无法确认。再次用相同答复点击可确认接收记录。", "Delivery is unconfirmed. Retry the same answer to check the recipient’s history."],
  closed: ["已关闭决策记录。", "Decision record closed."],
  "already-closed": ["此决策记录已关闭。", "This decision record was already closed."],
  changed: ["记录内容已发生变化。请查看刷新后的内容。", "The record changed. Review its latest details."],
  "out-of-scope": ["这是被排除在当前看板管理对象之外的记录。", "This record is outside the board’s current scope."],
  unavailable: ["无法确认记录状态。请刷新看板。", "Could not confirm the record’s status. Refresh the board."],
} as const;
const wrap = { ...row, gap: 6 };

function Lines({ title, lines }: { title: string; lines: readonly string[] }) {
  if (!lines.length) return null;
  return <div style={{ ...column, gap: 3 }}>
    <p className="muted sm" style={{ fontWeight: 600 }}>{title}</p>
    {lines.map((line, index) => <Markdown key={index} source={line} />)}
  </div>;
}

export function TrackedDecisionCard(props: Props) {
  return <DecisionRecord key={JSON.stringify([props.item.key, props.item.fingerprint])} {...props} />;
}

function DecisionRecord({ item, links, recipientId, onResolved, children, pull, renderClarification, priorityLabel }: Props) {
  const { t } = useBoardLanguage();
  const queue = item.queuedReply;
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmedOwner, setConfirmedOwner] = useState(item.sourceCoordinatorId);
  const [skipped, setSkipped] = useState<Record<number, boolean>>({});
  const [editedReply, setEditedReply] = useState<string | null>(null);
  const [typed, setTyped] = useState<Record<number, string | undefined>>({});
  const [selected, setSelected] = useState<Record<number, number[]>>({});
  const [result, setResult] = useState<Resolution | null>(null);
  useEffect(() => {
    if (queue && result === "queued") setResult(null);
  }, [queue, result]);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hasQuestionDraft, setHasQuestionDraft] = useState(false);
  const attachments = usePhotoDraft();
  const pending = useRef(false);
  const [kindKo, kindEn] = kinds[item.kind];
  const isMerge = item.kind === "merge";
  const target = trackedPullTarget(item);
  const headline = isMerge ? undefined : item.ask[0];
  const securityGate = mentionsSecurityGate(item);
  const articleChoice = item.questions.length === 1 && /(?:글|블로그|blog|article)/i.test(item.questions[0].text);
  const followupTitle = articleChoice ? t("文章写作选择", "Article writing choice") : t("后续问题", "Follow-up questions");
  const source = item.projectTitle || item.projectId;
  const where = item.where === "human" ? t("你的操作", "Your action")
    : item.where === "session" ? t("已分配会话", "Assigned session")
    : item.where === "manager" ? t("协调者", "Coordinator") : null;
  const named = (label: string) => ({ label, accessibilityLabel: item.title + " · " + label });
  const recordActions = !item.matchedSessionId || !!item.questions.length;
  const isClosed = result === "sent" || result === "closed" || result === "already-closed";
  const needsRefresh = result === "changed" || result === "out-of-scope" || result === "unavailable";
  const suggested = suggestedTrackedReply(item);
  const template = /<[^>]+>/.test(suggested);
  const freeReply = editedReply ?? (template ? "" : suggested);
  const questionText = item.questions.map((question, index) => typed[index] ?? question.options
    .filter((_, choice) => selected[index]?.includes(choice))
    .map(option => option.key + " · " + option.text).join(", "));
  const replies = questionText.map((value, index) => {
    if (skipped[index]) return "";
    const positions = attachments.photos.flatMap((photo, position) => photo.questionIndex === index ? [position + 1] : []);
    return [value.trim(), positions.length ? t("附加照片 ", "Attached photos ") + positions.join(", ") : ""].filter(Boolean).join(" · ");
  });
  const outstanding = replies.some((value, index) => !value && !skipped[index]);
  const answer = trackedAnswerText(item, replies, freeReply);
  const followupOnly = isMerge && item.questions.length > 0;
  const owned = usesSourceCoordinator(item);
  const changedOwner = owned && item.sourceCoordinatorId !== confirmedOwner;
  const sendLabel = owned
    ? followupOnly ? t("向记录所有者发送后续回复", "Send follow-up reply to ledger owner") : t("向记录所有者发送回复", "Send reply to ledger owner")
    : item.where === "session"
    ? followupOnly ? t("向负责会话发送后续回复", "Send follow-up reply to assigned session") : t("向已分配会话发送回复", "Send reply to assigned session")
    : followupOnly ? t("向协调者发送后续回复", "Send follow-up reply to coordinator") : t("向协调者发送回复", "Send reply to coordinator");
  const hasPhotos = attachments.photos.length > 0;
  const hasAnswer = !!answer || hasPhotos;
  const tooLong = answer.length > 4000;
  const humanCheck = item.kind === "check" && item.where === "human" && !item.questions.length && !item.matchedSessionId;
  // A suggestion is visible before the person edits. Checking a record sends no reply.
  const hasDraft = hasQuestionDraft || hasPhotos || !!editedReply?.trim() || questionText.some(value => !!value.trim());
  const answerDisabled = busy || attachments.blocked || !hasAnswer || outstanding || tooLong;
  const sendReply = { disabled: !recipientId || !recordActions || answerDisabled || changedOwner, onPress: () => void acknowledge("send") };
  const inputFocus = useDecisionInteraction(!queue && !isClosed && !needsRefresh &&
    (hasDraft || editedReply !== null || Object.values(typed).some(value => value !== undefined) ||
      attachments.blocked || busy || confirming || Object.values(skipped).some(Boolean)));
  const checkLabel = t("我已核实", "I checked this");

  function choose(index: number, choice: number, multi: boolean) {
    setConfirming(false); setSkipped(previous => ({ ...previous, [index]: false }));
    setTyped(previous => ({ ...previous, [index]: undefined }));
    setSelected(previous => {
      const group = previous[index] ?? [];
      const next = multi ? group.includes(choice) ? group.filter(value => value !== choice) : [...group, choice] : [choice];
      return { ...previous, [index]: next };
    });
  }
  function skip(index: number) {
    setConfirming(false); setSkipped(previous => ({ ...previous, [index]: !previous[index] }));
    setSelected(previous => ({ ...previous, [index]: [] }));
    setTyped(previous => ({ ...previous, [index]: undefined }));
  }
  async function refreshRecord() {
    if (pending.current || !result) return;
    pending.current = true; setBusy(true);
    try { await onResolved(result); setRefreshFailed(false); setResult(null); }
    catch { setRefreshFailed(true); }
    finally { pending.current = false; setBusy(false); }
  }
  async function cancelWaiting() {
    if (!queue || pending.current) return;
    pending.current = true; setBusy(true);
    try {
      const { canceled } = await call(cancelQueuedReply, { source: item.source, id: item.id, projectId: item.projectId, fingerprint: item.fingerprint, messageId: queue.messageId });
      setResult(canceled ? null : "changed");
      await onResolved(canceled ? "queued" : "changed");
    } catch { setRefreshFailed(true); }
    finally { pending.current = false; setBusy(false); }
  }
  async function acknowledge(mode: ResolutionMode) {
    const send = mode === "send";
    if (send && (!recipientId || changedOwner)) return;
    const text = mode === "review" ? "" : answer;
    if (queue || pending.current || attachments.blocksSubmit() || isClosed || needsRefresh || outstanding || (mode !== "review" && tooLong)) return;
    if (mode === "review" ? hasDraft || attachments.latest.current.length > 0 || item.matchedSessionId : !text && !hasPhotos) return;
    pending.current = true; setBusy(true);
    let status: Resolution;
    try {
      const images = attachments.latest.current.map(photo => photo.image);
      const response = await call(resolveTrackedDecision, { source: item.source, projectId: item.projectId, id: item.id, fingerprint: item.fingerprint,
        ...(text ? { answer: text } : {}), ...(images.length ? { images } : {}),
        ...(item.questions.length ? { questionIndexes: replies.flatMap((reply, index) => reply ? [index] : []) } : {}),
        ...(send && recipientId ? { recipientId } : {}) });
      status = response.status;
      if (status === "sent" || status === "closed" || status === "already-closed") attachments.clear();
    } catch { status = send ? "unconfirmed" : "unavailable"; }
    setResult(status); setConfirming(false);
    try { await onResolved(status, mode, text.trim() || undefined); } catch { setRefreshFailed(true); }
    finally { pending.current = false; setBusy(false); }
  }

  return <div style={{ ...column, gap: 7 }}>
    <div style={wrap}>
      <ProjectText projectId={item.projectId ?? undefined} projects={item.projectId && source ? [source] : []} className="muted sm">
        {[source || t("全看板", "Board-wide"), t(kindKo, kindEn), where, item.owner, priorityLabel].filter(Boolean).join(" · ")}
      </ProjectText>
      <TrackedSessionChips title={item.title} links={links} />
    </div>
    <Markdown source={isMerge ? t("PR 合并", "PR merge") : item.title} heading />
    {!!headline && headline !== item.title && <Markdown source={headline} />}
    {isMerge && (pull || (target
      ? <TrackedPullStatus repo={target.repo} number={target.number} projectId={item.projectId} securityGate={securityGate} />
      : <p className="muted">{t("PR 链接和合并状态不可用", "Pull request link and merge status unavailable")}</p>))}
    {children}
    {!isMerge && <Lines title={t("推荐", "Recommendation")} lines={item.recommend.filter(line => line !== headline && line !== item.howToAnswer)} />}
    {queue && <div className="thread">
      <p role="status" className={queue.stopped ? "warn" : undefined} style={{ fontWeight: 600 }}>
        {queue.stopped ? t("发送已暂停。请检查卡片及其接收方。", "Delivery paused. Check the card and its recipient.")
          : t("排队中 · 会话就绪后自动发送。", "Queued · sends automatically when the session is ready.")}
      </p>
      {!!queue.answer && <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{queue.answer}</p>}
      {!!queue.imageCount && <p className="muted">{t("附加照片 " + queue.imageCount + "张", "Attached photos · " + queue.imageCount)}</p>}
      <div style={wrap}><Button size="sm" {...named(t("取消排队的回复", "Cancel queued reply"))} disabled={busy} onPress={() => void cancelWaiting()} /></div>
    </div>}
    {!queue && !isClosed && !needsRefresh && <div style={{ ...column, gap: 8 }}>
      {isMerge && !!item.questions.length && <span role="heading" aria-level={4} style={{ borderTop: "1px solid var(--border)", paddingTop: 10, fontSize: 16, fontWeight: 600 }}>{followupTitle}</span>}
      {item.questions.map((question, index) => <div key={index} role="group" aria-label={question.text} style={{ ...column, gap: 6 }}>
        <Markdown source={question.text} heading />
        {!!question.options.length && <p className="muted sm">{question.multi ? t("可多选", "Choose any that apply") : t("选择一项", "Choose one")}</p>}
        <div role={question.multi ? undefined : "radiogroup"} style={{ ...column, gap: 6 }}>
          {question.options.map((option, choice) => {
            const checked = selected[index]?.includes(choice) ?? false;
            const title = option.key + " · " + option.text;
            return <button key={choice} type="button" className="option" role={question.multi ? "checkbox" : "radio"} aria-checked={checked}
              aria-label={item.title + " · " + question.text + " · " + title} disabled={busy} onClick={() => choose(index, choice, question.multi)}>
              <span style={{ fontWeight: checked ? 700 : 500 }}>{checked ? "✓ " : ""}{title}{option.recommended ? " · " + t("推荐", "Recommended") : ""}</span>
              {expanded && !!option.note && <span className="muted">{option.note}</span>}
              {expanded && ([[t("结果", "Outcome"), option.does], [t("优点", "Benefits"), option.pros], [t("代价", "Trade-offs"), option.cons]] as const)
                .map(([label, text]) => text ? <span key={label} className="muted sm">{label} · {text}</span> : null)}
            </button>;
          })}
        </div>
        {!skipped[index] && <PhotoComposer draft={attachments} disabled={busy} questionIndex={index}>
          <DecisionReplyInput {...inputFocus} send={sendReply} value={questionText[index]} disabled={busy} maxLength={4000}
            accessibilityLabel={item.title + " · " + question.text + " · " + t("回复内容", "Reply text")}
            onChangeText={text => { setConfirming(false); setTyped(previous => ({ ...previous, [index]: text })); setSelected(previous => ({ ...previous, [index]: [] })); }}
            placeholder={question.options.length ? t("选择一个选项或输入回复", "Choose an option or write your reply") : t("输入你的回复", "Write your reply")} />
        </PhotoComposer>}
        <div style={wrap}><Button size="sm" label={skipped[index] ? t("撤销跳过", "Undo skip") : t("跳过此问题", "Skip this question")}
          accessibilityLabel={item.title + " · " + question.text + " · " + t("跳过", "Skip")} selected={!!skipped[index]}
          disabled={busy || attachments.reading || attachments.errors.has(index) || attachments.photos.some(photo => photo.questionIndex === index)}
          onPress={() => skip(index)} /></div>
      </div>)}
      {!item.questions.length && !item.matchedSessionId && <>
        <PhotoComposer draft={attachments} disabled={busy}>
          <DecisionReplyInput {...inputFocus} send={sendReply} accessibilityLabel={item.title + " · " + t("回复内容", "Reply text")}
            value={freeReply} disabled={busy} maxLength={4000} onChangeText={value => { setEditedReply(value); setConfirming(false); }}
            placeholder={t("输入你的回复", "Write your reply")} />
        </PhotoComposer>
        {template && editedReply === null && <div style={wrap}><Button size="sm" disabled={busy} label={t("加载回复模板", "Load reply template")}
          onPress={() => { setEditedReply(suggested); setConfirming(false); }} /></div>}
      </>}
      {tooLong && <p className="warn">{t("请将回答缩短至 4,000 字符以内。", "Shorten the answer to 4,000 characters.")}</p>}
      <div style={{ ...column, gap: 6 }}>
        {owned && !links.owner && item.sourceCoordinatorId && <p className="muted sm" style={{ overflowWrap: "anywhere" }}>
          {t("记录所有者会话", "Ledger owner session")} · {item.sourceCoordinatorId}
        </p>}
        {!recipientId && !item.matchedSessionId && <p className="muted sm">
          {owned ? t("无法在此主机上验证记录所有者。你可以将回答保存在看板上。", "The ledger owner could not be verified on this host. You can save your answer on the board.")
            : t("未找到已确认的接收方。你可以将回答保存在看板上。", "No verified recipient. You can save your answer on the board.")}
        </p>}
        {changedOwner && recipientId && <div style={wrap}><Button label={t("确认新记录所有者", "Confirm new ledger owner")}
          onPress={() => setConfirmedOwner(item.sourceCoordinatorId)} /></div>}
        {outstanding && <p className="muted">{t("请回答或明确跳过每个问题。", "Answer or explicitly skip each question.")}</p>}
        <div style={wrap}>
          {recipientId && recordActions && <SendButton {...named(sendLabel)} send={sendReply} selected={!sendReply.disabled} />}
          {recordActions && (!recipientId || hasAnswer) && <Button {...named(t("仅保存到看板", "Save on board only"))}
            selected={!recipientId && !answerDisabled} disabled={answerDisabled} onPress={() => void acknowledge("save")} />}
          {humanCheck && !hasDraft && <label className="check">
            <input type="checkbox" aria-label={named(checkLabel).accessibilityLabel} checked={false}
              disabled={busy} onChange={() => void acknowledge("review")} />{checkLabel}
          </label>}
          {renderClarification?.(setHasQuestionDraft)}
        </div>
      </div>
    </div>}
    <div style={{ alignSelf: "flex-start" }}>
      <Disclose label={expanded ? t("收起依据和历史", "Hide evidence and history") : t("依据和历史", "Evidence and history")}
        accessibilityLabel={named(expanded ? t("收起决策详情", "Hide decision details") : t("查看决策详情", "View decision details")).accessibilityLabel}
        expanded={expanded} onPress={() => setExpanded(value => !value)} />
    </div>
    {expanded && <div className="thread" style={{ gap: 8 }}>
      {links.owner && item.sourceCoordinatorId && <p className="muted sm" style={{ overflowWrap: "anywhere" }}>
        {t("执行协调者会话 ID", "Operating coordinator session ID")} · {item.sourceCoordinatorId}
      </p>}
      {!!item.since && <p className="muted sm">{t("记录时间", "Recorded at")} · {item.since}</p>}
      {isMerge && <>
        <Lines title={t("原始记录标题", "Original record title")} lines={[item.title]} />
        <Lines title={t("原始建议", "Original recommendation")} lines={item.recommend} />
        {item.howToAnswer && <Lines title={t("原始回复示例", "Original example reply")} lines={[item.howToAnswer]} />}
      </>}
      <Lines title={isMerge ? t("原始请求", "Original request") : t("请求的操作", "Requested action")} lines={item.ask.filter(line => line !== headline)} />
      <Lines title={t("步骤", "Steps")} lines={item.steps} />
      <Lines title={t("依据", "Evidence")} lines={item.why} />
      <Lines title={t("风险", "Risks")} lines={item.risk} />
      {!renderClarification && !!item.qa.length && <div style={{ ...column, gap: 5 }}>
        <p className="muted sm">{t("问答历史", "Question history")}</p>
        {item.qa.map((entry, i) => <div key={i} style={{ ...column, gap: 3 }}>
          <p>{[t("问题", "Question"), entry.askedAt, entry.q].filter(Boolean).join(" · ")}</p>
          <p className="muted">{entry.a ? [t("回答", "Answer"), entry.answeredAt, entry.a].filter(Boolean).join(" · ") : t("等待回复", "Awaiting reply")}</p>
        </div>)}
      </div>}
      <Lines title={t("之前的回复", "Previous replies")} lines={item.replyHistory.map(entry => [entry.at, entry.text].filter(Boolean).join(" · "))} />
      {!queue && !isClosed && !needsRefresh && !humanCheck && !item.matchedSessionId && !hasDraft && !outstanding && <div style={wrap}>
        {confirming && <p className="muted">{t("关闭此看板记录，不发送回复。", "Close this board record without sending a reply.")}</p>}
        <Button size="sm" {...named(confirming ? t("确认关闭记录", "Confirm closing record") : t("关闭记录", "Close record"))}
          disabled={busy} onPress={() => confirming ? void acknowledge("review") : setConfirming(true)} />
        {confirming && <Button size="sm" {...named(t("取消", "Cancel"))} disabled={busy} onPress={() => setConfirming(false)} />}
      </div>}
    </div>}
    {result && !(result === "queued" && queue) && <p role="status" className={isClosed ? "ok" : "warn"}>{t(messages[result][0], messages[result][1])}</p>}
    {needsRefresh && <div style={wrap}><Button {...named(t("刷新决策记录", "Refresh decision record"))}
      disabled={busy} onPress={() => void refreshRecord()} /></div>}
    {refreshFailed && <p role="status" className="warn">{t("无法重新加载列表。请刷新看板。", "Could not reload the list. Refresh the board.")}</p>}
  </div>;
}
