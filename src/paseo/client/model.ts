import { displayLane } from "../shared/decision-count";
import type { z } from "zod";
import type { boardSnapshot, saveNote } from "../shared/contract";

export type Snapshot = z.output<typeof boardSnapshot.output>;
export type Session = Snapshot["sessions"][number];
export type Note = Snapshot["notes"][string];
export type NoteInput = z.input<typeof saveNote.input>;
export type Lane = Session["lane"] | "done";
export type Card = { session: Session; note: Note | undefined; lane: Lane };
export const lanes: readonly Lane[] = ["human", "running", "review", "idle", "done", "unknown"];
export const labels: Record<Lane, string> = {
  human: "我的决策", running: "进行中", review: "等待审查", idle: "空闲", done: "已完成", unknown: "未知",
};
export const noteLabels = { question: "决策请求", review: "确认请求", done: "完成依据" } as const;

type Translate = (ko: string, en: string) => string;
const laneEnglish = { human: "My decisions", running: "In progress", review: "Awaiting review", idle: "Idle", done: "Done", unknown: "Unknown" };
const noteEnglish = { question: "Decision request", review: "Review request", done: "Completion evidence" };

export function laneLabel(lane: Lane, t: Translate) { return t(labels[lane], laneEnglish[lane]); }
export function noteLabel(kind: keyof typeof noteLabels, t: Translate) { return t(noteLabels[kind], noteEnglish[kind]); }

const statusPhrases: Record<string, string> = {
  "已发送回复。正在等待负责会话的结果。": "Reply sent. Waiting for the assigned session’s result.",
  "在会话中查看回复请求": "Review the request in the session",
  "需要确认错误": "Error needs review",
  "工作中": "In progress",
  "正在打开会话": "Opening session",
  "需要确认上一次错误": "Review the last error",
  "需要确认会话结果": "Review session results",
  "等待下一个请求": "Waiting for the next request",
  "已关闭": "Conversation closed",
  "会话状态未确认": "Session status unknown",
  "问题之后收到了一条消息。请确认是否是对该问题的回答。": "A message followed the question. Check whether it answers that question.",
};

export function sessionDetail(detail: string, t: Translate) {
  if (Object.hasOwn(statusPhrases, detail)) return t(detail, statusPhrases[detail]);
  const pending = /^(?:응답을 기다리는 요청 (\d+)건|等待响应的请求 (\d+)条)$/.exec(detail);
  if (pending) return t(detail, `Requests awaiting a response: ${pending[1] ?? pending[2]}`);
  const tasks = /^(?:대화 대기 · 백그라운드 작업 (\d+)개|对话等待 · 后台任务 (\d+) 个)$/.exec(detail);
  if (tasks) return t(detail, `Conversation idle · Background tasks: ${tasks[1] ?? tasks[2]}`);
  for (const [ko, en] of [["协调者判断 · ", "Coordinator assessment · "], ["会话的确认请求 · ", "Session question · "]]) {
    if (detail.startsWith(ko)) return t(ko, en) + detail.slice(ko.length);
  }
  return detail;
}

export function factStatus({ delivery, kind }: Pick<NonNullable<Session["boardFact"]>, "delivery" | "kind">, t: Translate) {
  if (delivery === "recorded" && kind === "report") return t("已记录进度报告", "Progress report recorded");
  const words = {
    recorded: t("已记录事实", "Fact recorded"),
    pending: t("正在确认事实发送", "Checking delivery of fact"),
    sent: t("事实已送达", "Fact delivered"),
    unconfirmed: t("事实发送未确认", "Fact delivery unconfirmed"),
  };
  return words[delivery];
}

export function projectFilterNames(projects: Pick<Snapshot["projects"][number], "id" | "title" | "path">[]) {
  const names = new Map<string, string>();
  for (const project of projects) {
    const others = projects.filter(other => other.id !== project.id && other.title === project.title);
    let label = project.title;
    if (others.length) {
      const parts = (path: string) => path.split(/[\\/]+/).filter(Boolean);
      const own = parts(project.path);
      const paths = others.map(other => parts(other.path));
      let suffix = project.id;
      for (let depth = 1; depth <= own.length; depth++) {
        const tail = own.slice(-depth).join("/");
        if (paths.every(path => path.slice(-depth).join("/") !== tail)) {
          suffix = tail;
          break;
        }
      }
      label += " · " + suffix;
    }
    names.set(project.id, label);
  }
  return names;
}

export function projectCards(snapshot: Snapshot) {
  const projects = new Map<string, { id: string; title: string; cards: Card[] }>();
  const human: Card[] = [];
  for (const session of snapshot.sessions) {
    const note = snapshot.notes[session.id];
    const card = { session, note, lane: displayLane(session, note) };
    const project = projects.get(session.projectId) ?? { id: session.projectId, title: session.projectTitle, cards: [] };
    project.cards.push(card);
    projects.set(project.id, project);
    if (card.lane === "human") human.push(card);
  }
  return { human, projects: [...projects.values()].sort((a, b) => a.title.localeCompare(b.title)) };
}
