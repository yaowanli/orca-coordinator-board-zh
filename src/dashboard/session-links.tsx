/** @jsxImportSource react */
// Paseo's SessionLinks and LinkPicker (client/session-links.tsx).
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import type { Snapshot } from "../paseo/client/model";
import { linkSession, listSessionLinks } from "../paseo/shared/session-links";
import { call } from "./rpc";
import { Button, column, Disclosure, row } from "./ui/controls";
import { useBoardLanguage } from "./ui/language";

type Projects = Snapshot["projects"];
type Entry = z.output<typeof listSessionLinks.output>["sessions"][number];
type Props = { projects: Projects; onChange: () => void };

function projectName(project: Projects[number], projects: Projects) {
  return projects.some(other => other.id !== project.id && other.title === project.title)
    ? project.title + " · " + (project.path || project.id) : project.title;
}

function LinkPicker({ projects, onChange }: Props) {
  const { t } = useBoardLanguage();
  const generation = useRef(0);
  const sending = useRef(false);
  const [rows, setRows] = useState<Entry[]>([]);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(12);
  const [chosen, setChosen] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState<"lookup" | "save" | null>(null);
  const [saved, setSaved] = useState<{ title: string; target: string | null } | null>(null);
  const [busy, setBusy] = useState(true);

  const load = async () => {
    const seq = ++generation.current;
    setBusy(true); setError(null);
    try {
      const result = await call(listSessionLinks, {});
      if (generation.current === seq) setRows(result.sessions);
    } catch {
      if (generation.current === seq) { setRows([]); setError("lookup"); }
    } finally {
      if (generation.current === seq) setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, []);

  const session = rows.find(entry => entry.sessionId === chosen);
  const eligible = session ? projects.filter(p => p.selected && p.id !== session.sourceProjectId) : [];
  const destination = eligible.find(p => p.id === target);
  const keyword = query.trim().toLocaleLowerCase();
  const filtered = rows.filter(entry => [entry.title, entry.sessionId, entry.workspaceTitle, entry.sourceProjectTitle, entry.sourceProjectId].some(v => v.toLocaleLowerCase().includes(keyword)));
  async function change(next: Projects[number] | null) {
    if (busy || sending.current || !session || (!session.available && next) || session.targetProjectId === (next?.id ?? null)) return;
    const seq = generation.current;
    sending.current = true; setBusy(true); setError(null); setSaved(null);
    try {
      await call(linkSession, { sessionId: session.sessionId, sourceProjectId: session.sourceProjectId,
        expectedTargetProjectId: session.targetProjectId, targetProjectId: next?.id ?? null });
      onChange();
      if (seq !== generation.current) return;
      setSaved({ title: session.title, target: next ? projectName(next, projects) : null });
      setTarget(null);
      await load();
    } catch {
      if (seq === generation.current) setError("save");
    } finally {
      sending.current = false;
      if (seq === generation.current) setBusy(false);
    }
  }
  const currentProject = projects.find(p => p.id === session?.targetProjectId);
  const currentLabel = currentProject ? projectName(currentProject, projects) : session?.targetProjectId;
  return <>
    <p className="muted">{t("将单个会话的对话与决策纳入受管项目的摘要。会话和文件保留在原工作区。", "Include one session's conversation and decisions in a managed project's digest. The session and files stay in their original workspace.")}</p>
    <input className="input" aria-label={t("搜索要关联的会话", "Search sessions to link")} value={query} placeholder={t("按会话、项目或 ID 搜索", "Search by session, project or ID")}
      onChange={event => {
        setQuery(event.target.value); setLimit(12); setChosen(null); setTarget(null); setSaved(null);
        if (error === "save") setError(null);
      }} />
    {busy && <p role="status" className="muted">{t("确认中…", "Loading…")}</p>}
    {!!error && <div style={{ ...column, alignItems: "flex-start", gap: 5 }}>
      <p role="status" className="danger">{error === "lookup"
        ? t("无法加载会话列表。", "Could not load sessions.")
        : t("关联变更未确认，请刷新列表查看当前状态。", "The link change was not confirmed. Refresh the list to check its current state.")}</p>
      <Button size="sm" label={t("刷新会话关联", "Refresh session links")} disabled={busy} onPress={() => { setTarget(null); void load(); }} />
    </div>}
    {!!saved && <p role="status" className="ok">{saved.target
      ? t(`${saved.title} → ${saved.target} 已连接`, `Linked ${saved.title} to ${saved.target}.`)
      : t(`已解除 ${saved.title} 的连接。`, `Unlinked ${saved.title}.`)}</p>}
    {!busy && !error && !filtered.length && <p className="muted">{t("没有匹配的会话。", "No matching sessions.")}</p>}
    <div style={{ ...column, gap: 6, alignItems: "flex-start" }}>
      {filtered.slice(0, limit).map(entry => {
        const name = [entry.title, entry.sourceProjectTitle, entry.workspaceTitle, entry.sessionId].filter(Boolean).join(" · ");
        return <Button key={entry.sessionId} size="sm" project={entry.sourceProjectTitle} projectId={entry.sourceProjectId} selected={chosen === entry.sessionId} disabled={busy}
          label={name + (entry.available ? "" : t(" · 会话不存在", " · Missing session"))}
          onPress={() => { setChosen(entry.sessionId); setTarget(null); setError(null); setSaved(null); }} />;
      })}
      {limit < filtered.length && <Button size="sm" variant="ghost" label={t(`查看更多会话 (${filtered.length - limit})`, `Show more sessions (${filtered.length - limit})`)} onPress={() => setLimit(limit + 12)} />}
    </div>
    {!!session && <div style={{ ...column, gap: 7, padding: 10, borderRadius: "var(--r-md)", border: "1px solid var(--border)", background: "var(--card)" }}>
      <p style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{session.title}</p>
      <p className="muted" style={{ overflowWrap: "anywhere" }}>{t("原所属", "Source")} · {session.sourceProjectTitle} · {session.workspaceTitle}</p>
      {!!currentLabel && <p className="muted">{t("关联项目", "Linked project")} · {currentLabel}</p>}
      {session.available && <>
        {!eligible.length && <p className="muted">{t("请先选择一个与原项目不同的受管项目。", "Select a managed project other than the source project first.")}</p>}
        {!!eligible.length && <p>{t("目标项目", "Destination project")}</p>}
        <div style={{ ...row, gap: 5 }}>
          {eligible.map(p => <Button key={p.id} size="sm" disabled={busy || p.id === session.targetProjectId}
            projectId={p.id} project={p.title} label={projectName(p, projects)} selected={p.id === target} onPress={() => { setTarget(p.id); setSaved(null); }} />)}
        </div>
        {!!destination && <div><Button variant="default" disabled={busy} label={t("关联到此项目", "Link to this project")} onPress={() => void change(destination)} /></div>}
      </>}
      {!!session.targetProjectId && <div><Button disabled={busy} label={t("取消关联项目", "Unlink from project")} onPress={() => void change(null)} /></div>}
    </div>}
  </>;
}

export function SessionLinks(props: Props) {
  const { t } = useBoardLanguage();
  const [opened, setOpened] = useState(false);
  return <Disclosure title={t("关联其他项目的会话", "Link a session from another project")} expanded={opened} onPress={() => setOpened(!opened)}>
    <LinkPicker {...props} />
  </Disclosure>;
}
