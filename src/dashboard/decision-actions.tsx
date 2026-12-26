/** @jsxImportSource react */
// Paseo's DecisionActions (client/decision-actions.tsx): the session decision card with its reply composer.
// The recommendation and coordination controls appear only once the board has a coordinator.
import { useRef, useState, type ReactNode } from "react";
import { sessionReplyDraft } from "../paseo/client/decision-reply-state";
import { decisionSummary } from "../paseo/client/decision-summary";
import type { Card } from "../paseo/client/model";
import { sendDecision, type DecisionInput } from "../paseo/shared/decision-actions";
import { requestRecommendation } from "../paseo/shared/recommendation";
import type { OpenSession } from "./board-layout";
import { useDecisionInteraction } from "./decision-editing";
import { DecisionReplyInput } from "./decision-reply";
import { PhotoComposer, usePhotoDraft, type PhotoDraft } from "./photo-composer";
import { noRetry, retryKey } from "./request-key";
import { call } from "./rpc";
import { SendButton } from "./send-input";
import { Button, column, Disclose, ProjectText, row, SessionChip } from "./ui/controls";
import { useBoardLanguage } from "./ui/language";
import { Markdown } from "./ui/markdown";

type Action = DecisionInput["action"];
type CoordinationDraft = { text: string; recipientId: string };
export type DecisionReceipt = { projectId: string; sessionId: string; version: string; source: string; project: string; recipient: string | null; recipientId: string; action: Action; answer?: string };
const wrap = { ...row, gap: 6 };
const korean = { reply: "回复", question: "问题", coordinate: "协调请求" };
const english = { reply: "reply", question: "question", coordinate: "coordination request" };

export function ReceiptText({ receipt }: { receipt: DecisionReceipt }) {
  const { t } = useBoardLanguage();
  const name = receipt.recipient || t("协调者会话", "coordinator session");
  const kind = receipt.action;
  return <p role="status" className="ok">
    {receipt.project} · {receipt.source} · {t(`已向 ${name} 发送${korean[kind]}。`, `Sent a ${english[kind]} to ${name}.`)}
  </p>;
}

export function DecisionActions({ card, hostLabel, coordinator, coordinatorTitle, open, onSent, receipt, clarification, priorityLabel, embedded = false }: {
  card: Card; hostLabel?: string; coordinator: string | null; coordinatorTitle?: string; open?: OpenSession;
  onSent: (result: DecisionReceipt) => void; receipt?: DecisionReceipt; clarification?: ReactNode; priorityLabel?: string; embedded?: boolean;
}) {
  const { t, language } = useBoardLanguage();
  const { session } = card;
  const decision = session.decision;
  const [showMethods, setShowMethods] = useState(false);
  const [reviewedReply, setReviewedReply] = useState<string | null>(null);
  const [showEvidence, setShowEvidence] = useState(false);
  const [requestedFrom, setRequestedFrom] = useState<string | null>(null);
  const recommendationKey = useRef({ recipient: "", key: "" });
  const [selection, setSelection] = useState<number | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [coordination, setCoordination] = useState<CoordinationDraft | null>(null);
  const replyPhotos = usePhotoDraft();
  const editorPhotos = usePhotoDraft();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<[string, string] | null>(null);
  const pending = useRef(false);
  const retry = useRef(noRetry);
  const delivered = useRef("");
  const chosen = selection === null ? null : decision?.options?.[selection];
  const proposed = chosen?.reply || (decision?.needsInput ? undefined : decision?.recommendation);
  const reply = sessionReplyDraft(proposed, draft, reviewedReply, !!replyPhotos.photos.length);
  const sendReply = { disabled: busy || replyPhotos.blocked || !reply.canSend, onPress: () => void submit("reply", reply.text, session.id, replyPhotos) };
  const inputFocus = useDecisionInteraction(!!coordination || (draft !== null && draft !== (proposed ?? "")) ||
    selection !== null || !!reviewedReply || busy || replyPhotos.blocked || !!replyPhotos.photos.length ||
    editorPhotos.blocked || !!editorPhotos.photos.length);
  const { headline, formal, evidence } = decisionSummary(card, t);
  const marker = [session.projectTitle, session.title, hostLabel && t(`执行主机 · ${hostLabel}`, `Host · ${hostLabel}`), session.sourceProjectTitle && t(`原所属 ${session.sourceProjectTitle}`, `From ${session.sourceProjectTitle}`)].filter(Boolean).join(" · ");
  const named = (label: string) => ({ label, accessibilityLabel: `${session.title} · ${label}` });

  function selectReply(index: number | null) {
    setSelection(index); setDraft(null); setReviewedReply(null); setShowMethods(false); setError(null);
  }
  async function submit(action: Action, text: string, recipientId: string, attachments: PhotoDraft) {
    const photos = attachments.latest.current;
    if (!decision || formal || (!text.trim() && !photos.length) || pending.current || attachments.blocksSubmit()) return;
    if (recipientId !== (action === "coordinate" ? coordinator : session.id)) {
      setError(["接收会话已变更。请重新选择目标。", "The recipient changed. Choose the recipient again."]); return;
    }
    const input = { projectId: session.projectId, sessionId: session.id, version: decision.version, action, recipientId, text };
    const payload = JSON.stringify([input, photos.map(photo => photo.id)]);
    if (delivered.current === payload) { setError(["你已从该卡片发送过此消息。", "You already sent this message from this card."]); return; }
    retry.current = retryKey(retry.current, payload, "decision");
    pending.current = true; setBusy(true); setError(null);
    try {
      const result = await call(sendDecision, { ...input, requestKey: retry.current.key, ...(photos.length ? { images: photos.map(photo => photo.image) } : {}) });
      if (!result.ok || result.recipientId !== recipientId) {
        setError(["回执未能确认收件人。请检查原始会话。", "The receipt does not confirm the recipient. Check the original session."]); return;
      }
      delivered.current = payload; attachments.clear(); setCoordination(null);
      if (action === "reply") setDraft("");
      onSent({ projectId: session.projectId, sessionId: session.id, version: decision.version, recipientId: result.recipientId,
        project: session.projectTitle, source: session.title, recipient: action === "coordinate" ? coordinatorTitle || recipientId : session.title, action, answer: text.trim() || undefined });
    } catch {
      setError(["未能确认发送。请检查最新卡片和接收会话后重试。",
        "Delivery was not confirmed. Check the latest card and recipient before retrying."]);
    } finally { pending.current = false; setBusy(false); }
  }
  async function requestAdvice() {
    if (!decision || formal || !coordinator || decision.recommendation || decision.needsInput || pending.current || requestedFrom === coordinator) return;
    if (recommendationKey.current.recipient !== coordinator) {
      recommendationKey.current = { recipient: coordinator, key: retryKey(noRetry, coordinator, "advice").key };
    }
    pending.current = true; setBusy(true); setError(null);
    try {
      const result = await call(requestRecommendation, { projectId: session.projectId, sessionId: session.id,
        version: decision.version, coordinator, language, requestKey: recommendationKey.current.key });
      if (!result.ok || result.recipientId !== coordinator) throw Error();
      setRequestedFrom(coordinator);
    } catch {
      setError(["未能确认推荐请求。请检查最新卡片和协调者。",
        "Could not confirm the recommendation request. Check the current card and coordinator."]);
    } finally { pending.current = false; setBusy(false); }
  }

  const targetChanged = !!coordination && coordination.recipientId !== coordinator;
  const sendCoordination = {
    disabled: busy || editorPhotos.blocked || targetChanged || (!coordination?.text.trim() && !editorPhotos.photos.length),
    onPress: () => { if (coordination) void submit("coordinate", coordination.text, coordination.recipientId, editorPhotos); },
  };
  const canCoordinate = !!coordinator && coordinator !== session.id;
  const canRestore = !!decision?.recommendation && !decision.needsInput && (selection !== null || draft !== null);
  const sourceExcerpts = evidence.filter(text => text !== headline);
  const hasEvidence = !!decision?.recommendationReason || sourceExcerpts.length > 0;
  const adviceSent = !!coordinator && requestedFrom === coordinator;
  const disclose = (label: string, expanded: boolean, onPress: () => void) =>
    <Disclose label={label} accessibilityLabel={named(label).accessibilityLabel} expanded={expanded} onPress={onPress} />;
  return <div style={{ ...column, gap: 7, ...(embedded && { paddingTop: 10, borderTop: "1px solid var(--border)" }) }}>
    <Markdown source={headline} heading />
    <div style={wrap}>
      <ProjectText projectId={session.projectId} projects={[session.projectTitle]} className="muted sm">{[marker, priorityLabel].filter(Boolean).join(" · ")}</ProjectText>
      {open && <SessionChip label={t("已分配会话", "Assigned session")} accessibilityLabel={named(t("打开已分配会话", "Open assigned session")).accessibilityLabel} onPress={() => open(session.id)} />}
    </div>
    {formal || !decision ? formal && <p className="muted">
      {t("请在负责的会话中查看审批请求。", "Review the approval request in the assigned session.")}
    </p> : <>
      {!coordination && <>
        {!proposed && !!decision.needsInput && decision.needsInput !== headline && <Markdown source={decision.needsInput} />}
        {!!decision.options?.length && <div style={wrap}>{decision.options.map((option, index) =>
          <Button key={index} label={option.label} selected={selection === index}
            accessibilityLabel={named(t("选择", "Choose") + " · " + option.label).accessibilityLabel} disabled={busy}
            onPress={() => selectReply(index)} />)}</div>}
        <PhotoComposer draft={replyPhotos} disabled={busy}>
          <DecisionReplyInput {...inputFocus} send={sendReply} value={reply.text} onChangeText={setDraft}
            accessibilityLabel={named(t("回复内容", "Reply text")).accessibilityLabel}
            placeholder={t("输入要发送给负责会话的回复", "Write a reply to the assigned session")}
            maxLength={24000} disabled={busy} reviewRequired={reply.needsReview} onReview={() => setReviewedReply(proposed ?? null)} />
        </PhotoComposer>
        <div style={wrap}>
          <SendButton {...named(t("向已分配会话发送回复", "Send reply to assigned session"))} send={sendReply} selected={!sendReply.disabled} />
          {clarification}
        </div>
        {((!proposed && !decision.needsInput && coordinator) || canRestore || canCoordinate) && <div style={wrap}>
          {!proposed && !decision.needsInput && coordinator && (adviceSent
            ? <p role="status" className="ok">{t("已请求推荐 · 等待协调者回复", "Recommendation requested · Awaiting coordinator")}</p>
            : <Button {...named(t("向协调者请求推荐", "Ask coordinator for a recommendation"))} disabled={busy} onPress={() => void requestAdvice()} />)}
          {(canRestore || canCoordinate) && disclose(showMethods ? t("隐藏其他方式", "Hide alternatives") : t("其他操作", "Other actions"), showMethods, () => setShowMethods(v => !v))}
        </div>}
        {showMethods && <div style={wrap}>
          {canRestore && <Button {...named(t("恢复建议回复", "Restore suggested reply"))} disabled={busy} onPress={() => selectReply(null)} />}
          {canCoordinate && <Button {...named(t("请协调者协调", "Ask coordinator to coordinate"))} disabled={busy || replyPhotos.reading}
            onPress={() => { setError(null); setCoordination({ recipientId: coordinator, text: "" }); }} />}
        </div>}
      </>}
      {coordination && <div style={{ ...column, gap: 7 }}>
        <p className="muted">{t("接收者", "Recipient")} · {targetChanged ? coordination.recipientId : coordinatorTitle || coordinator}</p>
        {targetChanged && <p className="warn">{t("协调者已变更。请取消并检查新的接收者。", "The coordinator changed. Cancel and check the new recipient.")}</p>}
        <PhotoComposer draft={editorPhotos} disabled={busy || targetChanged}>
          <DecisionReplyInput {...inputFocus} send={sendCoordination} accessibilityLabel={named(t("协调请求内容", "Coordination request text")).accessibilityLabel}
            placeholder={t("输入协调请求内容", "Write your coordination request")} value={coordination.text}
            disabled={busy || targetChanged} maxLength={24000} onChangeText={text => setCoordination({ ...coordination, text })} />
        </PhotoComposer>
        <div style={wrap}>
          <SendButton {...named(busy ? t("发送中…", "Sending…") : t("向协调者发送请求", "Send request to coordinator"))} send={sendCoordination} />
          <Button {...named(t("取消", "Cancel"))} disabled={busy || editorPhotos.reading} onPress={() => { setCoordination(null); setError(null); editorPhotos.clear(); }} />
        </div>
      </div>}
    </>}
    {(formal || !decision || coordination) && clarification && <div style={wrap}>{clarification}</div>}
    {hasEvidence && <div style={{ ...column, alignItems: "flex-start", gap: 4 }}>
      {disclose(showEvidence ? t("隐藏来源", "Hide source") : t("查看来源", "View source"), showEvidence, () => setShowEvidence(v => !v))}
      {showEvidence && decision?.recommendationReason && <div style={{ ...column, gap: 3 }}>
        <p className="muted sm">{t("推荐理由", "Reason for recommendation")}</p>
        <Markdown source={decision.recommendationReason} />
      </div>}
      {showEvidence && sourceExcerpts.map(text => <Markdown key={text} source={text} muted />)}
    </div>}
    {receipt && <ReceiptText receipt={receipt} />}
    {!!error && <p role="status" className="danger" style={{ overflowWrap: "anywhere" }}>{t(...error)}</p>}
  </div>;
}
