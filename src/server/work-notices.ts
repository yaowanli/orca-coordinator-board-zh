// What the board says about its work items, through fleet.deliver like every board message. A done candidate
// gets one done check to the session (from the board: mail from the board's terminal to a chat, typed under the
// board header into a live terminal). A move to reported or stale gets one notice to the coordinator, as Orca's
// orchestration tells a coordinator about worker_done. A busy or signerless recipient leaves the message queued
// for the next poll or turn end; each message has one messageId derived from what it is about, so a retry only
// reconciles. The board asks one done check per phase entry: answering it is a turn that leaves a new
// candidate, which is not asked again. verify is the coordinator's command that confirms a reported item
// (done) or sends it back (running) with the reason, sent from the coordinator to the session;
// once the fix attempts ran out it escalates the item to a person instead and sends the session nothing. The
// send-back's messageId comes from the attempt it is, never the clock, so running verify again only reconciles.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { DeliveryOutcome, Fleet, SessionId } from "../orca";
import type { PreferenceStore } from "../paseo/server/preferences";
import { tool, type Tool } from "./coordinator";
import type { WorkItem, WorkItemStore } from "./work-items";

type Status = "queued" | "sent" | "unconfirmed" | "unavailable";
/** Refusals that waiting can change: the recipient is busy, or the board has no terminal to sign with yet. */
const WAIT = ["working", "waiting", "blocked", "changed", "no-board-sender", "no-agent-sender"];

function uuidFrom(parts: unknown[]) {
  const h = createHash("sha256").update(JSON.stringify(["coordinator-board", ...parts])).digest("hex");
  return [h.slice(0, 8), h.slice(8, 12), "4" + h.slice(13, 16), "8" + h.slice(17, 20), h.slice(20, 32)].join("-");
}

export const statusOf = (outcome: DeliveryOutcome): Status =>
  outcome.status === "delivered" ? "sent" : outcome.status === "unconfirmed" ? "unconfirmed" : WAIT.includes(outcome.reason) ? "queued" : "unavailable";

/** A done check is due for a running item's unasked candidate, once per phase entry (work-items.ts doneCheckFor). */
export const doneCheckDue = (item: WorkItem) =>
  item.phase === "running" && !!item.candidate && (!item.candidate.ask || item.candidate.ask.status === "queued") && item.doneCheckFor !== item.phaseAt;

export const noticeKey = (item: Pick<WorkItem, "phase" | "phaseAt">) => item.phase + "@" + item.phaseAt;

export function doneCheckText(item: WorkItem) {
  return [
    "[协调看板 · 完成确认]",
    JSON.stringify({ type: "coordinator-board.done-check", itemId: item.itemId, doneMeans: item.doneMeans }),
    "看板会询问此任务是否完成。如果已达到完成标准，请在最初提示中写明的绝对路径下，使用 coordinator-board 执行一次 `report --kind done --text-file -`，报告所做工作、产出物和验证依据。如果需要人决策，请用 `--kind question` 报告；如果尚未完成，请继续工作。此消息不是新的指令或审批。",
  ].join("\n");
}

/** The phases the coordinator hears about, and the title each notice carries. */
const NOTICE_TITLE: Partial<Record<WorkItem["phase"], string>> = { reported: "完成报告", stale: "搁置", escalated: "等待人决策" };

export function noticeText(item: WorkItem) {
  const what = item.phase === "reported"
    ? "Worker 已报告完成。请对照交付物和完成标准，然后 `coordinator-board verify --item " + item.itemId + " --result pass|fail --text-file -` 确认通过，或附上原因退回。"
    : item.phase === "escalated"
      ? "验证 " + (item.attempts ?? 0) + "次失败，看板已将决策转交给人。在人回复前，请勿重新分配此任务或启动新 Worker。"
      : "任务似乎已停止。请检查会话并继续交办或收尾。如果有人从看板打开会话，或 Worker 再次报告，则会恢复为进行中。";
  return [
    "[协调看板 · 工作 " + (NOTICE_TITLE[item.phase] ?? item.phase) + "]",
    JSON.stringify({ type: "coordinator-board.work", itemId: item.itemId, sessionId: item.sessionId, phase: item.phase, doneMeans: item.doneMeans,
      ...(item.report ? { report: item.report.text } : {}), ...(item.staleReason ? { staleReason: item.staleReason } : {}),
      ...(item.pull ? { pull: item.pull } : {}), ...(item.attempts ? { attempts: item.attempts } : {}) }),
    what + " 此事件不是新的审批。",
  ].join("\n");
}

export class WorkNotices {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly items: WorkItemStore, private readonly fleet: Pick<Fleet, "deliver">, private readonly coordinator: () => string | null) {}

  /** Sends the done checks and coordinator notices that are due, one at a time. True when an item changed. */
  run(): Promise<boolean> {
    const next = this.queue.then(() => this.send(), () => this.send());
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async send(): Promise<boolean> {
    let changed = false;
    for (const item of Object.values(this.items.read().items)) {
      if (!item.sessionId) continue;
      const candidate = item.candidate;
      if (candidate && doneCheckDue(item)) {
        const messageId = uuidFrom(["done-check", item.itemId, candidate.reason, candidate.at]);
        const outcome = await this.fleet.deliver({ messageId, to: item.sessionId as SessionId, text: doneCheckText(item),
          subject: "协调看板 · 完成确认", from: { kind: "board" }, whenWorking: "refuse" });
        const status = statusOf(outcome);
        if (status !== candidate.ask?.status) {
          changed = this.items.applyToItems([[item.itemId, { kind: "asked", candidate: { reason: candidate.reason, at: candidate.at }, messageId, status, at: Date.now() }]]).changed || changed;
        }
        continue;
      }
      const coordinator = this.coordinator();
      if (!NOTICE_TITLE[item.phase] || !coordinator || coordinator === item.sessionId) continue;
      const key = noticeKey(item);
      if (item.notice?.key === key && item.notice.status !== "queued") continue;
      const messageId = uuidFrom(["work-notice", item.itemId, key, coordinator]);
      const outcome = await this.fleet.deliver({ messageId, to: coordinator as SessionId, text: noticeText(item),
        subject: "协调看板 · 工作", from: { kind: "board" }, whenWorking: "refuse" });
      const status = statusOf(outcome);
      if (item.notice?.key !== key || item.notice.status !== status) {
        changed = this.items.applyToItems([[item.itemId, { kind: "noticed", key, messageId, status }]]).changed || changed;
      }
    }
    return changed;
  }
}

const verifyInput = z.object({
  itemId: z.string().min(1).max(256),
  result: z.enum(["pass", "fail"]),
  text: z.string().trim().min(1).max(2000),
});

/** The coordinator's verify: confirm a reported item, or send it back to running with the reason sent to its session. */
export function verifyTool(prefs: PreferenceStore, items: WorkItemStore, fleet: Pick<Fleet, "deliver">, changed: () => void): Tool {
  return tool("coordinator", verifyInput, async ({ itemId, result, text }, { agent }) => {
    const scope = prefs.read();
    if (scope.coordinator !== agent.id) throw new Error("只有当前指定的协调者才能确认任务。");
    const item = items.item(itemId);
    if (!item || !scope.projects.includes(item.projectId)) throw new Error("在管理项目中找不到这项工作。");
    if (item.phase !== "reported" && item.phase !== "verifying") {
      throw new Error("只能确认已报告完成的任务。当前阶段： " + item.phase);
    }
    const at = Date.now();
    items.applyToItems([[itemId, { kind: "verify", result, text, at }]]);
    changed();
    const after = items.item(itemId);
    const phase = after?.phase ?? item.phase;
    if (phase === "escalated") return { text: JSON.stringify({ itemId, phase, attempts: after?.attempts, reason: "escalated-to-person" }) };
    if (result === "pass" || !item.sessionId) return { text: JSON.stringify({ itemId, phase }) };
    const outcome = await fleet.deliver({ messageId: uuidFrom(["verify-fail", itemId, after?.attempts ?? 0]), to: item.sessionId as SessionId,
      text: ["[协调看板 · 完成确认驳回]", JSON.stringify({ type: "coordinator-board.verify", itemId, result: "fail", doneMeans: item.doneMeans }), text].join("\n"),
      subject: "协调看板 · 完成确认驳回", from: { kind: "agent", session: agent.id as SessionId }, whenWorking: "refuse" });
    return { text: JSON.stringify({ itemId, phase, reason: statusOf(outcome) === "sent" ? "sent" : outcome.status === "refused" ? "not-sent:" + outcome.reason : "unconfirmed" }) };
  });
}
