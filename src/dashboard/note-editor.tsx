/** @jsxImportSource react */
// Paseo's NoteEditor (client/note-editor.tsx) as a native dialog. A session card asks for it through
// EditNote, so the views that place cards need no extra prop.
import { createContext, useEffect, useRef, useState } from "react";
import { noteLabel, noteLabels, type Note, type NoteInput, type Session } from "../paseo/client/model";
import { Button, column, ProjectText, row } from "./ui/controls";
import { useBoardLanguage } from "./ui/language";

export const EditNote = createContext<((sessionId: string) => void) | null>(null);

type Props = {
  session: Session; note?: Note; onClose: () => void;
  onSetReporting: (enabled: boolean) => Promise<boolean>;
  onSave: (input: NoteInput) => Promise<{ ok: boolean; conflict: boolean }>;
};

export function NoteEditor({ session, note, onClose, onSave, onSetReporting }: Props) {
  const { t } = useBoardLanguage();
  const notices = {
    reporting: t("无法保存报告设置。", "Could not save reporting settings."),
    connection: t("无法连接 Worker 以保存报告设置。", "Could not reach the worker to save reporting settings."),
    conflict: t("此记录已在别处修改。请查看最新版本。", "This note changed elsewhere. Review the latest version."),
    save: t("无法保存记录。请重试。", "Could not save the note. Try again."),
    host: t("无法保存记录。请检查连接后重试。", "Could not save the note. Check the connection and try again."),
  };
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<keyof typeof noteLabels>(note && note.kind !== "clear" ? note.kind : "question");
  const [text, setText] = useState(note?.text ?? "");
  const [evidenceId] = useState(session.evidenceId);
  const [revision, setRevision] = useState(note?.revision ?? 0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<keyof typeof notices | null>(null);
  const submitting = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  async function toggleReporting() {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setMessage(null);
    try {
      if (!await onSetReporting(!session.reporting)) setMessage("reporting");
    } catch {
      setMessage("connection");
    } finally {
      submitting.current = false; setBusy(false);
    }
  }
  const conflict = revision !== (note?.revision ?? 0);
  async function submit(as: NoteInput["kind"]) {
    if (submitting.current || conflict || (as !== "clear" && !text.trim())) return;
    submitting.current = true; setBusy(true); setMessage(null);
    try {
      const result = await onSave({ sessionId: session.id, expectedRevision: revision, evidenceId, kind: as, text: as === "clear" ? "" : text.trim() });
      if (result.ok) onClose();
      else setMessage(result.conflict ? "conflict" : "save");
    } catch {
      setMessage("host");
    } finally {
      submitting.current = false; setBusy(false);
    }
  }
  const placeholder = { question: t("需要做出什么决策？", "What decision is needed?"), review: t("需要审查什么？", "What needs review?"),
    done: t("请添加确认完成的结果或链接。", "Add a result or link that confirms completion.") }[kind];
  return <dialog ref={dialog} className="dialog" aria-labelledby="note-editor-title"
    onCancel={event => { event.preventDefault(); if (!submitting.current) onClose(); }}>
    <div style={{ ...column, gap: 12 }}>
      <p id="note-editor-title" className="section-label">{t("会话记录", "Session note")}</p>
      <div style={{ ...column, gap: 4 }}>
        <p style={{ fontSize: 17, lineHeight: "24px", fontWeight: 600, overflowWrap: "anywhere" }}>{session.title}</p>
        <ProjectText projectId={session.projectId} projects={[session.projectTitle]} className="muted" style={{ fontSize: 13 }}>{session.projectTitle} · {session.workspaceTitle}</ProjectText>
      </div>
      <div role="radiogroup" aria-label={t("记录类型", "Note kind")} style={{ ...row, gap: 6 }}>
        {(["question", "review", "done"] as const).map(type =>
          <Button key={type} size="sm" label={noteLabel(type, t)} selected={kind === type} disabled={busy} onPress={() => setKind(type)} />)}
      </div>
      {note?.origin === "agent" && note.kind !== "clear" &&
        <p className="muted">{t("此报告由会话提交。保存前请在原对话中核实结果。", "The session submitted this report. Verify the result in the original conversation before saving.")}</p>}
      <textarea className="textarea" aria-label={noteLabel(kind, t)} maxLength={2000} disabled={busy} value={text} placeholder={placeholder}
        onChange={event => setText(event.target.value)} style={{ minHeight: 100, padding: 12 }} />
      {conflict && <div style={{ ...column, gap: 7, alignItems: "flex-start" }}>
        <p className="warn">{t("编辑期间记录已变更。你的草稿仍保留在此。", "The note changed while you were editing. Your draft is still here.")}</p>
        <p style={{ overflowWrap: "anywhere" }}>{note && note.kind !== "clear" ? [t("最新记录", "Latest note"), noteLabel(note.kind, t), note.text].join(" · ") : t("最新记录已清除。", "The latest note has been cleared.")}</p>
        <Button size="sm" label={t("确认最新记录并继续编辑", "Acknowledge latest note and keep editing")} onPress={() => { setRevision(note?.revision ?? 0); setMessage(null); }} />
      </div>}
      {!!message && <p role="status" className="warn">{notices[message]}</p>}
      <div style={{ ...row, gap: 8, justifyContent: "flex-end" }}>
        <Button variant="ghost" label={t("取消", "Cancel")} disabled={busy} onPress={onClose} />
        {note && note.kind !== "clear" && <Button label={t("清除记录", "Clear note")} disabled={busy || conflict} onPress={() => void submit("clear")} />}
        <Button variant="default" label={busy ? t("保存中…", "Saving…") : t("保存", "Save")} disabled={busy || conflict || !text.trim()} onPress={() => void submit(kind)} />
      </div>
      <div style={{ ...column, gap: 7, alignItems: "flex-start", paddingTop: 12, borderTop: "1px solid var(--border)" }}>
        <p style={{ fontWeight: 600 }}>{t("此会话的看板报告", "Board reports from this session")} · {session.reporting ? t("开", "On") : t("关", "Off")}</p>
        <p className="muted" style={{ fontSize: 13 }}>{t("开启报告的会话可使用 coordinator-board report 命令将问题和结果添加到自己的卡片。", "A session with reports on can add questions and results to its card with the coordinator-board report command.")}</p>
        <Button size="sm" label={session.reporting ? t("关闭看板报告", "Turn off board reports") : t("开启看板报告", "Turn on board reports")} disabled={busy} onPress={() => void toggleReporting()} />
      </div>
    </div>
  </dialog>;
}
