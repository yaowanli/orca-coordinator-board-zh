/** @jsxImportSource react */
// Paseo's pull request pieces (client/pull-requests.tsx): the PR card with "merge on board", its
// feedback line, the lifecycle line of a merge record, and the repository settings per project. Orca's addition:
// "convert to draft" and "close" beside the merge, each a preview and a confirm (src/server/pr-actions.ts).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { confirmPullRequestAction, previewPullRequestAction, type PullAction, type PullActionPreview, type PullActionReason, type PullActionResult } from "../contract";
import { mergeNotificationLabel } from "../paseo/client/merge-notification";
import { confirmPullRequestMerge, previewPullRequestMerge, pullUrl, readPullLifecycle, setProjectRepository, type MergeMethod, type MergePreview, type MergeReason, type MergeResult, type PullRequestView } from "../paseo/shared/prs";
import type { Translate } from "../paseo/view-types";
import { useDecisionInteraction } from "./decision-editing";
import { call } from "./rpc";
import { Button, column, Disclosure, ProjectText, row, SessionChip } from "./ui/controls";
import { useBoardLanguage } from "./ui/language";

type PullRequest = PullRequestView["items"][number];
type Lifecycle = "OPEN" | "CLOSED" | "MERGED" | "UNKNOWN";
const labels = {
  ready: ["可进行合并审查", "Ready for merge review"], draft: ["草稿", "Draft"],
  conflict: ["需要解决冲突", "Conflicts to resolve"], "checks-failed": ["检查失败", "Checks failed"],
  "checks-pending": ["检查中", "Checks pending"], "changes-requested": ["修改请求", "Changes requested"],
  blocked: ["等待合并条件", "Merge requirements pending"], unknown: ["状态未确认", "Status unknown"],
  "auto-merge": ["等待自动合并", "Auto-merge enabled"],
} as const;

export type MergeNotice = { projectId: string; target: string; status: MergeResult["status"]; reason?: MergeReason; mergeSha?: string | null; notification?: MergeResult["notification"] };
export type WorkSessionLink = { key: string; label: string; open: () => void };
const wrap = { ...row, gap: 6 };

const resultWords = {
  merged: ["已确认合并。", "Merge confirmed."],
  "already-merged": ["此 PR 已合并。", "This pull request has already merged."],
  changed: ["请使用最新信息重新打开合并预览。", "Open a new preview to review the latest state."],
  blocked: ["当前无法合并。请在 GitHub 上检查状态。", "Merge is currently blocked. Check the pull request on GitHub."],
  unconfirmed: ["无法确认合并结果。请在 GitHub 上查看当前状态。", "Merge result unknown. Check the current state on GitHub."],
} as const;

function reasonText(reason: MergeReason | undefined, t: Translate) {
  if (!reason) return null;
  const reasons: Partial<Record<MergeReason, readonly [string, string]>> = {
    ...labels,
    closed: ["已关闭的 PR", "Pull request closed"],
    queue: ["使用 GitHub 合并队列", "The repository uses a merge queue"],
    permission: ["需要确认 GitHub 合并权限", "Check GitHub merge permissions"],
    "no-method": ["仓库没有允许的合并方式", "No allowed merge method"],
    expired: ["合并预览已过期", "Preview expired"],
    scope: ["管理项目的仓库连接已变更", "The managed project's repository mapping changed"],
    unavailable: ["无法查询 GitHub 状态", "Could not read GitHub state"],
  };
  const words = reasons[reason];
  if (words && reason !== "ready" && reason !== "blocked") return t(words[0], words[1]);
  return null;
}

export type PullActionNotice = { projectId: string; target: string; action: PullAction; status: PullActionResult["status"]; reason?: PullActionReason };
const actionWords = {
  draft: {
    button: ["转为 draft", "Convert to draft"], loading: ["正在查询 PR 信息…", "Loading pull request…"],
    confirm: ["确认转为 draft", "Confirm convert to draft"], running: ["正在转为 draft…", "Converting to draft…"],
    undo: ["可以撤销：在 GitHub 上点击 Ready for review 即可回到合并审查。", "Reversible: mark it Ready for review on GitHub to undo."],
    done: ["已转为 draft。", "Converted to draft."], already: ["此 PR 已经是 draft。", "Already a draft."],
  },
  close: {
    button: ["关闭 PR", "Close pull request"], loading: ["正在查询 PR 信息…", "Loading pull request…"],
    confirm: ["确认关闭 PR", "Confirm close"], running: ["正在关闭 PR…", "Closing pull request…"],
    undo: ["可以撤销：分支会保留，在 GitHub 上可重新打开 PR。", "Reversible: the branch stays, and you can reopen the pull request on GitHub."],
    done: ["已关闭 PR。", "Pull request closed."], already: ["此 PR 已关闭。", "Already closed."],
  },
} as const;
const actionResultWords = {
  changed: ["PR 已发生变化。请使用最新信息重新打开预览。", "The pull request changed. Open a new preview to review the latest state."],
  blocked: ["当前无法执行。请在 GitHub 上检查状态。", "Not possible right now. Check the pull request on GitHub."],
  unconfirmed: ["未能确认结果。请在 GitHub 上查看当前状态。", "Result unknown. Check the current state on GitHub."],
} as const;
const actionReasons: Partial<Record<PullActionReason, readonly [string, string]>> = {
  merged: ["已合并的 PR", "Pull request already merged"], closed: ["已关闭的 PR", "Pull request closed"],
  permission: ["需要确认 GitHub 写入权限", "Check GitHub write permission"], blocked: ["已归档或不可用的仓库", "Repository archived or disabled"],
  expired: ["预览已过期", "Preview expired"], scope: ["管理项目的仓库连接已变更", "The managed project's repository mapping changed"],
  unavailable: ["无法查询 GitHub 状态", "Could not read GitHub state"],
};

export function PullActionFeedback({ notice }: { notice: PullActionNotice }) {
  const { t } = useBoardLanguage();
  const succeeded = notice.status === "done" || notice.status === "already";
  const words = notice.status === "done" || notice.status === "already" ? actionWords[notice.action][notice.status] : actionResultWords[notice.status];
  const reason = !succeeded && notice.reason ? actionReasons[notice.reason] : undefined;
  return <p role="status" className={succeeded ? "ok" : "warn"} style={{ overflowWrap: "anywhere" }}>
    {[notice.target, t(words[0], words[1]), reason && t(reason[0], reason[1])].filter(Boolean).join(" · ")}
  </p>;
}

export function MergeFeedback({ notice }: { notice: MergeNotice }) {
  const { t } = useBoardLanguage();
  const words = resultWords[notice.status];
  const reason = reasonText(notice.reason, t);
  const delivery = mergeNotificationLabel(notice.notification, t);
  const deliveryWarns = notice.notification?.status === "unavailable" || notice.notification?.status === "unconfirmed";
  return <p role="status" className={notice.status === "merged" || notice.status === "already-merged" ? "ok" : "warn"} style={{ overflowWrap: "anywhere" }}>
    {[notice.target, t(words[0], words[1]), reason, notice.mergeSha?.slice(0, 12)].filter(Boolean).join(" · ")}
    {delivery && <span className={deliveryWarns ? "warn" : "muted"}>{" · "}{delivery}</span>}
  </p>;
}

function GitHubPullLink({ repo, number }: { repo: string; number: number }) {
  const { t } = useBoardLanguage();
  const [failed, setFailed] = useState(false);
  const url = pullUrl(repo, number);
  const label = repo + " #" + number;
  function open() {
    void (orca.shell?.openExternal(url) ?? Promise.reject()).then(result => setFailed(!result.opened), () => setFailed(true));
  }
  return <>
    <a className="link" href={url} aria-label={label + " · " + t("在 GitHub 上查看", "View on GitHub")} style={{ maxWidth: "100%", fontSize: 13, overflowWrap: "anywhere" }}
      onClick={event => { event.preventDefault(); open(); }}>{label}</a>
    {failed && <span className="muted sm" style={{ overflowWrap: "anywhere", userSelect: "text" }}>{url}</span>}
  </>;
}

export function TrackedPullStatus({ repo, number, projectId, securityGate }: { repo: string; number: number; projectId: string | null; securityGate: boolean }) {
  const { t } = useBoardLanguage();
  const [state, setState] = useState<Lifecycle | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    setState(null);
    async function refresh() {
      let current: Lifecycle = "UNKNOWN";
      if (projectId) {
        try { current = (await call(readPullLifecycle, { repo, number, projectId })).state; } catch { /* Show the link when GitHub is unavailable. */ }
      }
      if (!active) return;
      setState(current);
      if (projectId && current !== "MERGED") timer = setTimeout(() => void refresh(), 60_000);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [repo, number, projectId]);
  const message = state === "MERGED" ? t("合并完成", "Merged")
    : state === "CLOSED" ? t("未合并关闭", "Closed without merging")
    : state === "OPEN" && securityGate ? t("开启 · 安全检查未验证", "Open · Security gate unverified")
    : state === "OPEN" ? t("开启 · 合并条件未验证", "Open · Merge requirements unverified")
    : state === "UNKNOWN" ? t("无法获取 PR 状态", "Pull request status unavailable")
    : t("正在检查 GitHub 状态…", "Checking GitHub status…");
  return <div style={{ ...wrap, alignItems: "baseline" }}>
    <GitHubPullLink repo={repo} number={number} />
    <span role="status" className={state === "MERGED" ? "ok" : "muted"}>{message}</span>
  </div>;
}

export function PullRequestCard({ pr, projectId, decision = false, showDivider = true, securityGate = false, openCoordinator, workSessions, onResult, onAction, clarification, priorityLabel }: {
  pr: PullRequest; projectId: string; workSessions: WorkSessionLink[]; decision?: boolean; showDivider?: boolean; securityGate?: boolean;
  openCoordinator?: () => void; onResult: (notice: MergeNotice) => void; onAction?: (notice: PullActionNotice) => void; clarification?: ReactNode; priorityLabel?: string;
}) {
  const { t } = useBoardLanguage();
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [method, setMethod] = useState<MergeMethod | null>(null);
  const [notice, setNotice] = useState<MergeNotice | null>(null);
  const [lookupError, setLookupError] = useState(false);
  const [busy, setBusy] = useState<"read" | "merge" | PullAction | "action" | null>(null);
  const [actionPreview, setActionPreview] = useState<PullActionPreview | null>(null);
  const [actionNotice, setActionNotice] = useState<PullActionNotice | null>(null);
  const locked = useRef(false);
  const target = pr.repo + " #" + pr.number;
  const named = (label: string) => ({ label, accessibilityLabel: target + " · " + label });
  const acted = (action: PullAction) => actionNotice?.action === action && (actionNotice.status === "done" || actionNotice.status === "already");
  // A drafted PR stays open (in progress), so it can still be closed; a merged or closed one is finished.
  const settled = notice?.status === "merged" || notice?.status === "already-merged" || acted("close");
  const ready = !securityGate && !!projectId && pr.lane === "review" && pr.reason === "ready" && !settled && !acted("draft");
  const canAct = !!projectId && !settled;
  const actions: PullAction[] = pr.reason === "draft" || acted("draft") ? ["close"] : ["draft", "close"];
  useDecisionInteraction(!!busy || (ready && !!preview) || (canAct && !!actionPreview));
  const status = securityGate && pr.reason === "ready" ? t("开启 · 安全检查未验证", "Open · Security gate unverified") : t(labels[pr.reason][0], labels[pr.reason][1]);
  const args = { projectId, repo: pr.repo, number: pr.number };

  async function inspect() {
    if (locked.current || !ready) return;
    locked.current = true; setBusy("read"); setNotice(null); setLookupError(false);
    try {
      const next = await call(previewPullRequestMerge, args);
      if (next.status === "ready" && next.token && next.methods.length) {
        setPreview(next); setMethod(next.defaultMethod && next.methods.includes(next.defaultMethod) ? next.defaultMethod : null);
      } else {
        const feedback: MergeNotice = { projectId, target, status: next.status === "merged" ? "already-merged" : "blocked", reason: next.reason };
        setNotice(feedback); onResult(feedback);
      }
    } catch { setLookupError(true); }
    finally { locked.current = false; setBusy(null); }
  }
  async function confirm() {
    if (locked.current || !ready || !preview?.token || !method || !preview.methods.includes(method)) return;
    locked.current = true; setBusy("merge");
    let feedback: MergeNotice;
    try {
      const result = await call(confirmPullRequestMerge, { ...args, token: preview.token, method });
      feedback = { projectId, target, ...result };
    } catch { feedback = { projectId, target, status: "unconfirmed" }; }
    finally { locked.current = false; setBusy(null); setPreview(null); setMethod(null); }
    setNotice(feedback); onResult(feedback);
  }
  async function inspectAction(action: PullAction) {
    if (locked.current || !canAct) return;
    locked.current = true; setBusy(action); setNotice(null); setActionNotice(null); setLookupError(false);
    try {
      const next = await call(previewPullRequestAction, { ...args, action });
      if (next.status === "ready" && next.token) setActionPreview(next);
      else {
        const feedback: PullActionNotice = { projectId, target, action, status: next.status === "done" ? "already" : "blocked", reason: next.reason };
        setActionNotice(feedback); onAction?.(feedback);
      }
    } catch { setLookupError(true); }
    finally { locked.current = false; setBusy(null); }
  }
  async function confirmAction() {
    const current = actionPreview;
    if (locked.current || !canAct || !current?.token) return;
    locked.current = true; setBusy("action");
    let feedback: PullActionNotice;
    try {
      const result = await call(confirmPullRequestAction, { ...args, action: current.action, token: current.token });
      feedback = { projectId, target, ...result };
    } catch { feedback = { projectId, target, action: current.action, status: "unconfirmed" }; }
    finally { locked.current = false; setBusy(null); setActionPreview(null); }
    setActionNotice(feedback); onAction?.(feedback);
  }
  const pending = actionPreview && actionWords[actionPreview.action];
  return <div style={{ ...column, gap: 6, ...(showDivider && { borderTop: "1px solid var(--border)", padding: "8px 0" }) }}>
    <div style={{ ...wrap, alignItems: "baseline" }}>
      <GitHubPullLink repo={pr.repo} number={pr.number} />
      <span className="muted sm">· {[status, priorityLabel].filter(Boolean).join(" · ")}</span>
      {workSessions.map(link => <SessionChip key={link.key} label={link.label} accessibilityLabel={target + " · " + link.label} onPress={link.open} />)}
      {!workSessions.length && <span className="muted sm">{t("未验证工作会话", "No verified work session")}</span>}
      {decision && openCoordinator && <SessionChip label={t("协调者会话", "Coordinator session")} accessibilityLabel={named(t("打开协调者会话", "Open coordinator session")).accessibilityLabel} onPress={openCoordinator} />}
    </div>
    <p style={{ fontSize: 15, lineHeight: "21px", fontWeight: 600, overflowWrap: "anywhere" }}>{preview?.title || pr.title}</p>
    {preview && ready && <div style={{ ...column, gap: 7, padding: 10, border: "1px solid var(--border)", borderRadius: "var(--r-md)", background: "var(--bg)" }}>
      <p style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{preview.baseRef} ← {preview.headRef}</p>
      <p className="muted sm" style={{ overflowWrap: "anywhere" }}>{t("已审查 HEAD", "Reviewed HEAD")} · <code>{preview.headSha}</code></p>
      <p className="muted sm" style={{ overflowWrap: "anywhere" }}>{t("基准 SHA", "Base SHA")} · <code>{preview.baseSha}</code></p>
      <p>{t("检查", "Checks")} · {preview.checks ? t(`已完成 ${preview.checks}项`, `${preview.checks} completed`) : t("无报告的检查", "No reported checks")}</p>
      {openCoordinator && <p className="muted" style={{ fontSize: 13 }}>{t("合并后，看板会请协调者跟进。", "After the merge, the board asks the coordinator to follow up.")}</p>}
      <p style={{ fontWeight: 600 }}>{t("合并方式", "Merge method")}</p>
      <div role="radiogroup" aria-label={named(t("合并方式", "Merge method")).accessibilityLabel} style={wrap}>
        {preview.methods.map(option => <Button key={option} size="sm" {...named(option)} selected={method === option} disabled={!!busy} onPress={() => setMethod(option)} />)}
      </div>
      <div style={wrap}>
        <Button variant="default" {...named(busy === "merge" ? t("正在确认合并…", "Confirming merge…") : t("确认合并", "Confirm merge"))} disabled={!method || !!busy} onPress={() => void confirm()} />
        <Button {...named(t("取消", "Cancel"))} disabled={!!busy} onPress={() => { setPreview(null); setMethod(null); }} />
      </div>
    </div>}
    {actionPreview && pending && canAct && <div style={{ ...column, gap: 7, padding: 10, border: "1px solid var(--border)", borderRadius: "var(--r-md)", background: "var(--bg)" }}>
      <p style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{actionPreview.baseRef} ← {actionPreview.headRef}</p>
      <p className="muted sm" style={{ overflowWrap: "anywhere" }}>{t("已审查 HEAD", "Reviewed HEAD")} · <code>{actionPreview.headSha}</code></p>
      <p className="muted" style={{ fontSize: 13 }}>{t(pending.undo[0], pending.undo[1])}</p>
      <div style={wrap}>
        <Button variant="default" {...named(busy === "action" ? t(pending.running[0], pending.running[1]) : t(pending.confirm[0], pending.confirm[1]))} disabled={!!busy} onPress={() => void confirmAction()} />
        <Button {...named(t("取消", "Cancel"))} disabled={!!busy} onPress={() => setActionPreview(null)} />
      </div>
    </div>}
    {((ready && !preview && !actionPreview) || (canAct && !preview && !actionPreview) || clarification) && <div style={wrap}>
      {ready && !preview && !actionPreview && <Button {...named(busy === "read" ? t("正在加载合并信息…", "Loading merge details…") : t("在看板上合并", "Merge on board"))} selected={decision} disabled={!!busy} onPress={() => void inspect()} />}
      {canAct && !preview && !actionPreview && actions.map(action => {
        const words = actionWords[action];
        return <Button key={action} {...named(busy === action ? t(words.loading[0], words.loading[1]) : t(words.button[0], words.button[1]))} disabled={!!busy} onPress={() => void inspectAction(action)} />;
      })}
      {clarification}
    </div>}
    {lookupError && <p role="status" className="warn">{t("无法加载 PR 详情。请重试或在 GitHub 中打开。", "Could not load pull request details. Try again or open GitHub.")}</p>}
    {notice && notice.status !== "merged" && notice.status !== "already-merged" && <MergeFeedback notice={notice} />}
    {actionNotice && <PullActionFeedback notice={actionNotice} />}
  </div>;
}

export function PullRequestSettings({ view, names, refresh }: { view: PullRequestView; names: ReadonlyMap<string, string>; refresh: () => void }) {
  const { t } = useBoardLanguage();
  const [expanded, setExpanded] = useState(false);
  return <Disclosure title={t("各项目的 GitHub 仓库", "GitHub repositories by project")} expanded={expanded} onPress={() => setExpanded(!expanded)}>
    {view.projects.map(project => <RepositorySetting key={JSON.stringify([project.projectId, project.mode, project.repo])} project={project}
      title={names.get(project.projectId) ?? project.projectId} refresh={refresh} />)}
  </Disclosure>;
}

function RepositorySetting({ project, title, refresh }: { project: PullRequestView["projects"][number]; title: string; refresh: () => void }) {
  const { t } = useBoardLanguage();
  const [repo, setText] = useState(project.repo ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function change(mode: "auto" | "off" | "manual") {
    if (pending) return;
    setPending(true);
    try {
      await call(setProjectRepository, { projectId: project.projectId, mode, ...(mode === "manual" ? { repo: repo.trim() } : {}), expectedMode: project.mode, expectedRepo: project.repo });
      setError(false); refresh();
    } catch { setError(true); } finally { setPending(false); }
  }
  const states = { ok: t("已连接", "Connected"), unmapped: t("连接仓库", "Link a repository"), unavailable: t("查询失败 · 请检查主机上的 gh", "Lookup failed · Check gh on the host"), off: t("关闭", "Off"), truncated: t("仅显示部分 PR 列表", "Showing a partial PR list") };
  return <div className="surface" style={{ ...column, gap: 6, padding: 10, borderRadius: "var(--r-lg)", boxShadow: "none" }}>
    <ProjectText projectId={project.projectId} projects={[title]} style={{ fontWeight: 600 }}>{title}</ProjectText>
    <p className={project.status === "unavailable" ? "warn" : "muted"}>{project.repo ? project.repo + " · " : ""}{states[project.status]}</p>
    <input className="input" aria-label={t(title + " GitHub 仓库", title + " GitHub repository")} placeholder="owner/repository" autoCapitalize="none" autoCorrect="off" spellCheck={false}
      value={repo} onChange={event => setText(event.target.value)} disabled={pending} />
    <div style={{ ...row, gap: 5 }}>
      <Button size="sm" label={t("连接仓库", "Link repository")} disabled={pending || !repo.trim()} onPress={() => void change("manual")} />
      <Button size="sm" selected={project.mode === "auto"} disabled={pending || project.mode === "auto"} label={t("自动检测", "Auto-detect")} onPress={() => void change("auto")} />
      <Button size="sm" selected={project.mode === "off"} disabled={pending || project.mode === "off"} label={t("关闭 PR 查询", "Turn off PR lookup")} onPress={() => void change("off")} />
    </div>
    {error && <p role="status" className="danger">{t("请检查仓库名称并刷新此项目的设置。", "Check the repository name and refresh this project's settings.")}</p>}
  </div>;
}
