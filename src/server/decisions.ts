// Adapted from paseo-coordinator-board server/decisions.ts @ 2e9d128. Sending goes through fleet.deliver
// instead of agent.send: a refused send leaves nothing behind and drops its pending receipt, and a
// pending receipt is settled by fleet.reconcile, which never sends again. A coordinate action waits for
// an idle coordinator, as Orca cannot steer a running turn. Photos are saved as Paseo saves them and
// named by path in the message (./photo-files.ts), as Orca cannot attach them.
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Fleet, PluginHandlerContext, SessionId } from "../orca";
import type { Decision, DecisionInput } from "../paseo/shared/decision-actions";
import type { Note, SessionRow } from "../paseo/shared/contract";
import type { NoteStore } from "../paseo/server/notes";
import { isManagedCoordinator, type Preferences, type PreferenceStore } from "../paseo/server/preferences";
import { classify, ConversationReader, lastConversationQuestion, type Evidence } from "./conversation";
import { restoreClarifiedDecision } from "./clarifications";
import { sessionReplyMessage } from "./decision-message";
import { canReceiveBoardInput, discoverSessions } from "./discovery";
import { isCurrentMembership, managedSessions } from "./session-links";
import { unmanagedCoordinatorRow } from "./coordinator-card";
import { SessionPhotoStore } from "../paseo/server/session-photos";
import { describePhotos, photoReceiptId } from "../paseo/server/reply-photos";
import { photoFiles } from "./photo-files";

type Sdk = PluginHandlerContext["paseo"];
type Receipt = { ok: true; recipientId: string; messageId: string };
type Sending = Pick<Fleet, "deliver" | "reconcile">;
const changed = "决策卡片或接收者已发生变化。请刷新看板。";
const blocked = "在此会话的当前状态下无法发送。请在原会话中确认权限请求和工作状态。";
const uncertain = "未能确认发送结果。请重新确认同一请求，或打开接收会话。";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * escalation: the board's question for work whose fix attempts ran out (src/server/work-items.ts escalationQuestion).
 * It is the board's own state, not a guess from the transcript, so it comes right after a permission request.
 */
export function decorateDecision(row: SessionRow, note: Note | undefined, prefs: Preferences, evidence?: Evidence, escalation?: string | null) {
  const answer = prefs.answers[row.id];
  const noteQuestion = note?.kind === "question";
  const answeredNote = noteQuestion && answer?.noteRevision === note.revision;
  const dismissed = row.evidenceId && row.evidenceId === note?.evidenceId && note.origin === "person" && note.kind !== "question";
  let content: Omit<Decision, "version">;
  if (row.nativePending) {
    content = { source: "permission", question: row.detail };
  } else if (escalation && row.status === "idle" && row.evidenceId) {
    content = { source: "coordinator", question: escalation };
    row.lane = "human";
    row.detail = "看板 · 验证反复失败，需要由人决策";
  } else if (row.status === "idle" && row.evidenceId && !dismissed && row.lane === "human") {
    const judgment = prefs.judgments[row.id];
    const structured = judgment?.kind === "question" && judgment.evidenceId === row.evidenceId && judgment.projectId === row.projectId;
    content = structured
      ? { ...judgment.content, source: "coordinator", question: judgment.content?.question || judgment.text }
      : { source: "conversation", question: row.detail.replace(/^(?:会话的确认请求|세션의 확인 요청) · /, "") };
  } else if (noteQuestion && !answeredNote && row.status === "idle" && row.evidenceId) {
    content = { source: note.origin === "agent" ? "agent-note" : "person-note", question: note.text };
  } else {
    if (answeredNote && !row.nativePending) row.decisionAnswered = true;
    return;
  }
  const version = hash([row.projectId, row.id, row.nativePending ? row.permissionVersion : row.evidenceId, note?.revision ?? 0, content]);
  if (content.source !== "permission" && answer?.version === version) {
    row.decisionAnswered = true;
    row.lane = "review";
    row.detail = "已发送回复。正在等待负责会话的结果。";
  } else {
    row.decision = { ...content, version };
    if (content.source === "conversation" && evidence) {
      const excerpt = lastConversationQuestion(evidence, row.id === prefs.coordinator);
      if (excerpt?.question === content.question && excerpt.markdown !== content.question) {
        row.decision.questionMarkdown = excerpt.markdown;
      }
    }
  }
}

/** The coordinator's own card may sit outside the managed projects (./coordinator-card.ts); its row is checked when read. */
function requireScope(scope: Preferences, input: DecisionInput) {
  const recipient = input.action === "coordinate" ? scope.coordinator : input.sessionId;
  const ownCard = input.sessionId === scope.coordinator;
  if (!(scope.projects.includes(input.projectId) || ownCard) || !recipient || recipient !== input.recipientId) throw Error(changed);
}

function messageUuid(key: string) {
  const h = hash(["coordinator-board/decision", key]);
  return [h.slice(0, 8), h.slice(8, 12), "4" + h.slice(13, 16), "8" + h.slice(17, 20), h.slice(20, 32)].join("-");
}

export class DecisionSender {
  private active = new Map<string, { fingerprint: string; result: Promise<Receipt> }>();
  private sendingCards = new Set<string>();
  private photoDirectory: string;
  private sessionPhotos: SessionPhotoStore;
  constructor(private store: PreferenceStore, private notes: NoteStore, private reader: ConversationReader, private fleet: Sending,
    private escalation: (sessionId: string) => string | null = () => null) {
    this.photoDirectory = join(store.directory, "session-photos");
    this.sessionPhotos = new SessionPhotoStore(this.photoDirectory);
  }

  send(paseo: Sdk, input: DecisionInput): Promise<Receipt> {
    const messageId = messageUuid(input.requestKey);
    const photos = describePhotos(input.images);
    const content = [input.projectId, input.sessionId, input.recipientId, input.version, input.action, input.text];
    // Keep text-only keys compatible with receipts written before photo support.
    const fingerprint = hash(photos.length ? [...content, photos] : content);
    const running = this.active.get(messageId);
    if (running) {
      if (running.fingerprint === fingerprint) return running.result;
      return Promise.reject(Error("不能使用相同的发送键发送不同的答复。"));
    }
    if (this.sendingCards.has(input.sessionId)) return Promise.reject(Error("正在确认此卡片先前的发送。"));
    this.sendingCards.add(input.sessionId);
    const result = this.deliver(paseo, input, messageId, fingerprint).finally(() => {
      this.active.delete(messageId);
      this.sendingCards.delete(input.sessionId);
    });
    this.active.set(messageId, { fingerprint, result });
    return result;
  }

  private async deliver(paseo: Sdk, input: DecisionInput, messageId: string, fingerprint: string): Promise<Receipt> {
    const scope = this.store.read();
    requireScope(scope, input);
    messageId = photoReceiptId(messageId, !!input.images?.length, scope.decisionReceipts);
    const requestId = messageId;
    let earlier = scope.decisionReceipts[messageId];
    if (!earlier) {
      const previous = Object.entries(scope.decisionReceipts).find(([, saved]) =>
        saved.sessionId === input.sessionId && saved.version === input.version &&
        (saved.fingerprint === fingerprint || saved.status === "pending"));
      if (previous) {
        [messageId, earlier] = previous;
        if (earlier.fingerprint !== fingerprint) throw Error("请先在接收会话中确认此卡片先前的发送结果。");
      }
    }
    messageId = earlier?.messageId ?? messageId;
    const receipt: Receipt = { ok: true, recipientId: input.recipientId, messageId };
    const rows = await discoverSessions(paseo);
    const managed = managedSessions(rows, this.store.read());
    const own = unmanagedCoordinatorRow(rows, this.store.read());
    const row = managed.find(r => r.id === input.sessionId && r.projectId === input.projectId) ??
      (own?.id === input.sessionId && own.projectId === input.projectId ? own : undefined);
    // On the coordinator's own card every recipient is the coordinator itself.
    const onBoard = (session: SessionRow, current: Preferences) => isCurrentMembership(session, current) || (session === own && session.id === current.coordinator);
    const destination = managed.find(r => r.id === input.recipientId) ?? (row === own && input.recipientId === own?.id ? own : undefined) ??
      (isManagedCoordinator(scope, input.recipientId) ? rows.find(r => r.id === input.recipientId) : undefined);
    if (!row || !destination) throw Error(changed);
    if (earlier) {
      if (earlier.fingerprint !== fingerprint) throw Error("不能使用相同的发送键发送不同的答复。");
      if (earlier.status === "sent") {
        if (requestId !== messageId && !scope.decisionReceipts[requestId]) {
          this.store.change(current => { current.decisionReceipts[requestId] = { ...current.decisionReceipts[messageId], messageId }; });
        }
        return receipt;
      }
      // A worker can restart after Orca took the message but before the receipt was saved.
      const outcome = await this.fleet.reconcile(messageId);
      const latestScope = this.store.read();
      requireScope(latestScope, input);
      if (!onBoard(row, latestScope) || (!onBoard(destination, latestScope) && !isManagedCoordinator(latestScope, destination.id))) throw Error(changed);
      if (outcome?.status === "delivered") {
        this.finish(input, messageId, requestId);
        return receipt;
      }
      if (outcome) throw Error("未能确认先前的发送结果。请在接收会话中确认。");
      // Never attempted, so nothing went out: the pending receipt is dropped and the card is sent as new.
      const stale = messageId;
      this.store.change(current => { delete current.decisionReceipts[stale]; });
    }

    if (row.nativePending || row.status !== "idle") throw Error(blocked);
    requireScope(this.store.read(), input);
    const evidence = await this.reader.read(paseo, row, true);
    if (!evidence) throw Error(changed);
    const latest = await Promise.all([...new Set([input.sessionId, input.recipientId])].map(async id => ({
      id, agent: (await paseo.agents.ref(id).refresh())?.agent,
    })));
    for (const { id, agent } of latest) {
      if (!agent || agent.id !== id || agent.internal || agent.archivedAt || !canReceiveBoardInput(agent, false)) throw Error(blocked);
      if (id === input.sessionId && row.activityAt !== agent.updatedAt) throw Error(changed);
    }
    const recipientAt = Date.parse(latest.find(l => l.id === input.recipientId)!.agent!.updatedAt);
    const note = this.notes.visible(new Set([row.id]))[row.id];
    let text = "";
    this.store.change(current => {
      requireScope(current, input);
      if (!onBoard(row, current) || (!onBoard(destination, current) && !isManagedCoordinator(current, destination.id))) throw Error(changed);
      const judgment = current.judgments[row.id];
      Object.assign(row, classify(evidence, row, judgment?.projectId === row.projectId ? judgment : undefined, row.id === current.coordinator), { evidenceId: evidence.id });
      decorateDecision(row, note, current, evidence, this.escalation(row.id));
      restoreClarifiedDecision(row, note, current, evidence);
      if (!row.decision || row.decision.source === "permission" || row.decision.version !== input.version) throw Error(changed);
      text = sessionReplyMessage(row, input);
      if (input.images?.length) this.sessionPhotos.save(input.recipientId, messageId, input.images);
      current.decisionReceipts[messageId] = {
        ...(input.images?.length ? {messageId} : {}),
        messageHash: hash(text),
        activity: { origin: { sessionId: row.id, cardId: row.id, revision: input.version, questions: [{ id: input.version }] },
          title: row.decision.question || row.title, at: new Date().toISOString(), projectId: input.projectId,
          ...(input.images?.length ? {imageCount:input.images.length} : {}),
          answer: input.text, recipientId: input.recipientId, coordinator: input.action === "coordinate" },
        fingerprint, sessionId: row.id, version: input.version, evidenceId: evidence.id, status: "pending", beforeAnswer: current.answers[row.id]?.version, ...(note?.kind === "question" ? { noteRevision: note.revision } : {}),
      };
    });
    let outcome;
    try {
      const photos = input.images?.length ? photoFiles(this.photoDirectory, input.recipientId, messageId, input.images) : [];
      outcome = await this.fleet.deliver({ messageId, to: input.recipientId as SessionId, text, subject: row.title,
        from: { kind: "person" }, whenWorking: "refuse", unchangedSince: recipientAt, photos });
    } catch {
      throw Error(uncertain);
    }
    if (outcome.status === "refused") {
      this.store.change(current => { delete current.decisionReceipts[messageId]; });
      throw Error(outcome.reason === "changed" || outcome.reason === "gone" ? changed : blocked);
    }
    if (outcome.status === "unconfirmed") throw Error(uncertain);
    this.finish(input, messageId);
    return receipt;
  }

  private finish(input: DecisionInput, messageId: string, requestId = messageId) {
    this.store.change(current => {
      const delivery = current.decisionReceipts[messageId];
      delivery.status = "sent";
      if (requestId !== messageId) current.decisionReceipts[requestId] = { ...delivery, messageId };
      if (input.action === "reply" && (current.projects.includes(input.projectId) || input.sessionId === current.coordinator) && current.answers[input.sessionId]?.version === delivery.beforeAnswer) {
        current.answers[input.sessionId] = { version: input.version, noteRevision: delivery.noteRevision };
      }
    });
  }
}
