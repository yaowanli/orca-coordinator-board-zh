/** @jsxImportSource react */
// Paseo's OperationsPanel (client/operations.tsx) on Orca. Normal mode is the coordinator composer, or the
// setup screen while the board has no coordinator; settings mode holds providers, usage, routing and the
// coordinator replacement.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { z } from "zod";
import { explainEmptyRoute } from "../paseo/client/route-options";
import { resolveRoute, type RouteChoice } from "../paseo/shared/dispatch";
import { askDigest, requestWork, setProviderInclusion, setWorkerMode, updateRouting } from "../paseo/shared/operations";
import { setUsageRouting } from "../paseo/shared/usage-routing";
import type { Translate } from "../paseo/view-types";
import { PhotoComposer, usePhotoDraft } from "./photo-composer";
import { noRetry, retryKey, type RetryKey } from "./request-key";
import { FactReplyControls } from "./fact-reply-controls";
import { ProviderSettings } from "./providers";
import { RouteEditor } from "./route-editor";
import { UsageRouting } from "./usage-routing";
import { call, operations, startCoordinator } from "./rpc";
import { SendButton, SendTextInput } from "./send-input";
import { Button, column, row, SessionChip, space } from "./ui/controls";
import { useBoardLanguage } from "./ui/language";

type Operations = z.output<typeof operations.output>;
type Feedback = { tone: "ok" | "danger"; text: string; area: Area } | null;
type Area = "provider" | "usage" | "routing" | "coordinator";
type Delivery = "work" | "digest";

export type OperationsPanelProps = {
  settings: boolean; coordinator: string | null; configured: boolean; projects: readonly { id: string; title: string }[];
  refreshBoard: () => void; openCoordinator?: (id: string) => void;
};

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const routeName = (route: RouteChoice | null, t: Translate) =>
  route ? [route.provider, route.model, route.effort].filter(Boolean).join(" / ") : t("无可用候选", "No available candidate");
const wrap = { ...row, gap: 6 };

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return <section className="surface" style={{ ...column, gap: 10, padding: 14, borderRadius: "var(--r-xl)" }}>
    <div style={{ ...row, gap: space[2] }}>
      <span role="heading" aria-level={2} style={{ fontSize: 17, lineHeight: "24px", fontWeight: 600 }}>{title}</span>
      {aside}
    </div>
    {children}
  </section>;
}

export function OperationsPanel({ settings, coordinator, configured, projects, refreshBoard, openCoordinator }: OperationsPanelProps) {
  const { t, language } = useBoardLanguage();
  const [data, setData] = useState<Operations | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [text, setText] = useState("");
  const [editorExpanded, setEditorExpanded] = useState(false);
  const photoDraft = usePhotoDraft();
  const [confirm, setConfirm] = useState(false);
  const [chosenWorkspace, setChosenWorkspace] = useState<string | null>(null);
  const live = useRef(false);
  const pending = useRef(false);
  const generation = useRef(0);
  const delivery = useRef<Record<Delivery, RetryKey>>({ work: noRetry, digest: noRetry });

  const refresh = useCallback(async (setup: boolean, clearError = true) => {
    const token = ++generation.current;
    setLoading(true);
    try {
      const next = await call(operations, setup ? { view: "setup" } : {});
      if (live.current && token === generation.current) {
        setData(next);
        if (clearError) setFeedback(prior => prior?.tone === "danger" ? null : prior);
      }
    } catch (e) {
      if (live.current && token === generation.current) setFeedback({ tone: "danger", text: message(e), area: "provider" });
    } finally {
      if (live.current && token === generation.current) setLoading(false);
    }
  }, []);
  const needsModels = settings || (configured && !coordinator);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; generation.current++; };
  }, []);
  useEffect(() => { if (needsModels) void refresh(!settings); }, [needsModels, settings, refresh]);
  useEffect(() => {
    setConfirm(false);
    delivery.current = { work: noRetry, digest: noRetry };
  }, [coordinator]);
  useEffect(() => { setConfirm(false); setFeedback(null); }, [settings, language]);

  async function act<T>(run: () => Promise<T>, done: string, area: Area = "coordinator"): Promise<T | null> {
    if (pending.current) return null;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const value = await run();
      if (live.current) { refreshBoard(); setFeedback({ tone: "ok", text: done, area }); }
      return value;
    } catch (e) {
      if (live.current) setFeedback({ tone: "danger", text: message(e), area });
      return null;
    } finally {
      pending.current = false;
      if (live.current) setBusy(false);
    }
  }

  async function post(kind: Delivery) {
    if (!coordinator || pending.current || (kind === "work" ? photoDraft.blocksSubmit() : photoDraft.readPending.current)) return;
    const images = photoDraft.latest.current;
    const request = text.trim();
    if (kind === "work" && !request && !images.length) return;
    const payload = JSON.stringify(kind === "digest" ? [coordinator, language] : [coordinator, request, images.map(photo => photo.id)]);
    delivery.current[kind] = retryKey(delivery.current[kind], payload, "board");
    const input = { coordinator, requestKey: delivery.current[kind].key };
    const sent = await act(async () => {
      const result = kind === "digest" ? await call(askDigest, { ...input, language, handleBoardFacts: true })
        : await call(requestWork, { ...input, text: request, ...(images.length > 0 && { images: images.map(photo => photo.image) }) });
      if (!result.ok) throw Error(t("未确认送达，请重试。", "Delivery was not confirmed. Please retry."));
      return result;
    }, kind === "digest"
      ? t("已请求摘要。打开协调者会话以查看回复。", "Digest requested. Open the coordinator session to read the response.")
      : images.length
        ? t(`已连同 ${images.length}张照片向协调者发送请求。`, `Sent the request to the coordinator with ${images.length} photo${images.length === 1 ? "" : "s"}.`)
        : t("已向协调者发送请求，未附带附件。", "Sent the request to the coordinator without attachments."));
    if (sent && live.current) {
      delivery.current[kind] = noRetry;
      if (kind === "work") { setText(""); setEditorExpanded(false); photoDraft.clear(); }
    }
  }

  if (!settings && !configured && !coordinator) return null;
  const model = data && resolveRoute("M", data.routing, data.catalog, false, data.usageRouting ? data.usage : undefined);
  const mode = data?.coordinatorMode;
  const modeText = mode ? t(`工具权限 · ${mode.label}`, `Tool permissions · ${mode.label}`)
    : t("无法获取权限模式。请刷新提供商和模型。", "Permission mode unavailable. Refresh providers and models.");
  // The coordinator home is the default. Before the board first registers it, it shows as an entry with no id.
  const listed = data?.workspaces ?? [];
  const workspaces = data && !listed.some(w => w.home) ? [{ id: "", projectId: "", title: t("协调者主页", "Coordinator home"), home: true }, ...listed] : listed;
  const startIn = workspaces.find(w => w.id === chosenWorkspace) ?? workspaces.find(w => w.home) ?? workspaces[0];
  const projectTitle = (id: string) => projects.find(project => project.id === id)?.title;

  function connect() {
    if (!model || !mode || !configured) return;
    void act(() => call(startCoordinator, {
      expectedCoordinator: coordinator, replace: !!coordinator, expectedRoute: model, expectedModeId: mode.id, ...(startIn && !startIn.home && { workspaceId: startIn.id }),
    }), t("已连接协调者会话。", "Coordinator session connected.")).then(result => {
      if (result && live.current) setConfirm(false);
    });
  }

  const feedbackNode = feedback && <p role="status" className={feedback.tone} style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{feedback.text}</p>;
  const feedbackIn = (area: Area) => feedback?.area === area && feedbackNode;
  async function saveThen(run: () => Promise<unknown>, done: string, area: Area) {
    const result = await act(run, done, area);
    if (live.current) await refresh(false, !!result);
    return !!result;
  }
  const startPicker = startIn && <label style={{ ...row, flexWrap: "nowrap", gap: space[2], minWidth: 0 }}>
    <span className="muted" style={{ whiteSpace: "nowrap" }}>{t("启动工作区", "Start in")}</span>
    <select className="select" value={startIn.id} disabled={busy || loading} onChange={event => setChosenWorkspace(event.target.value)}>
      {workspaces.map(w => <option key={w.id} value={w.id}>
        {[projectTitle(w.projectId), w.title].filter(Boolean).join(" · ") + (w.focused ? t(" (当前查看)", " (focused)") : "")}
      </option>)}
    </select>
  </label>;
  const routeLine = loading ? t("正在检查可用模型…", "Checking available models…")
    : model ? null
    : data ? explainEmptyRoute(data, "M", t) : t("刷新提供商和模型。", "Refresh providers and models.");

  if (settings) return <div style={{ ...column, gap: 14 }}>
    <Section title={t("事实性问题自动回复", "Automatic replies to factual questions")}><FactReplyControls /></Section>
    <Section title={t("侧边栏固定", "Sidebar pinning")}>
      <p className="muted">{t("Orca 不允许插件将工作区固定到侧边栏，因此此设置不可用。", "Orca does not let plugins pin workspaces in the sidebar, so this setting is unavailable.")}</p>
    </Section>
    <Section title={t("提供商", "Providers")} aside={<span style={{ marginLeft: "auto" }}>
      <Button size="sm" label={loading ? t("正在加载提供商…", "Loading providers…") : t("刷新提供商和模型", "Refresh providers and models")} disabled={loading || busy} onPress={() => void refresh(false)} />
    </span>}>
      <p className="muted">{t("新提供商默认包含在内。拥有可用模型的提供商可接收任务分配。", "New providers are included by default. Providers with available models can receive assignments.")}</p>
      <p className="muted sm">{t("模型列表仅供参考。Orca 不会向插件提供提供商的模型列表，因此提供商实际接受的模型可能不同。", "Model lists are suggestions. Orca does not give plugins a provider's model list, so a provider may accept different models.")}</p>
      {data && <ProviderSettings providers={data.providers} catalog={data.catalog} busy={busy || loading} overrides={data.workerModeOverrides}
        setMode={(provider, modeId) => void saveThen(() => call(setWorkerMode, { provider, modeId, expectedRevision: data.revision }),
          t("已保存新 Worker 会话的权限。", "Saved permissions for new worker sessions."), "provider")}
        change={(provider, included) => void saveThen(() => call(setProviderInclusion, { provider, included, expectedRevision: data.revision }),
          included ? t("已将该提供商纳入新的任务分配。", "Provider included in new assignments.") : t("已将该提供商从新的任务分配中排除。", "Provider excluded from new assignments."), "provider")} />}
      {feedbackIn("provider")}
    </Section>
    {data && <Section title={t("账户剩余用量", "Remaining account usage")}>
      <UsageRouting providers={data.providers} reports={data.usage ?? []} supplemental={data.displayUsage} enabled={data.usageRouting ?? false} busy={busy || loading || !data.usage}
        onToggle={() => void saveThen(() => call(setUsageRouting, { enabled: !data.usageRouting, expectedRevision: data.revision }),
          t("已保存用量路由偏好。", "Saved the usage routing preference."), "usage")} />
      {feedbackIn("usage")}
    </Section>}
    <Section title={t("模型路由", "Model routing")}>
      <p className="muted">{t("推荐设置使用已连接提供商中的可用模型。如需自定义档位，请按偏好顺序保存其模型。", "Recommended settings use available models from connected providers. To customize a grade, save its models in order of preference.")}</p>
      {data && <RouteEditor data={data} busy={busy || loading} save={(grade, candidates, expectedRevision) => saveThen(() => call(updateRouting, { grade, candidates, expectedRevision }),
        grade === "M" ? t("已保存协调者模型，将在下次创建或更换时生效。", "Coordinator model saved for the next creation or replacement.") : t("已保存路由，将在下次分配时生效。", "Routing saved for the next assignment."), "routing")} />}
      {feedbackIn("routing")}
    </Section>
    {configured && coordinator && <Section title={t("更换协调者", "Replace coordinator")}>
      <p className="muted">{t("下一个协调者使用的模型", "Model for the next coordinator")} · {loading ? t("正在刷新…", "Loading…") : routeName(model, t)}</p>
      {!loading && model && <p className="muted">{modeText}</p>}
      {!loading && data && !model && <p className="muted" style={{ whiteSpace: "pre-wrap" }}>{explainEmptyRoute(data, "M", t)}</p>}
      {confirm && <p>{t("新会话准备就绪后即接替，当前工作和决策保留在看板上。", "The new session takes over when ready. Current work and decisions stay on the board.")}</p>}
      {confirm && startPicker}
      <div style={wrap}>
        <Button label={confirm ? t("取消更换", "Cancel replacement") : t("更换协调者…", "Replace coordinator…")} expanded={confirm}
          disabled={busy || (!confirm && (loading || !model || !mode))} onPress={() => setConfirm(!confirm)} />
        {confirm && <Button label={t("切换到新会话", "Switch to new session")} disabled={busy || loading || !model || !mode} onPress={connect} />}
      </div>
      {feedbackIn("coordinator")}
    </Section>}
  </div>;

  const sendRequest = { disabled: busy || !configured || !(text.trim() || photoDraft.photos.length) || photoDraft.blocked, onPress: () => void post("work") };
  const requestLabel = t("给协调者的请求", "Request for the coordinator");
  return <Section title={t("协调者", "Coordinator")} aside={coordinator && openCoordinator &&
    <SessionChip label={t("协调者会话", "Coordinator session")} accessibilityLabel={t("打开协调者会话", "Open coordinator session")} onPress={() => openCoordinator(coordinator)} />}>
    {coordinator ? <>
      <div style={{ ...row, gap: space[2], justifyContent: "space-between" }}>
        <span style={{ fontWeight: 600 }}>{requestLabel}</span>
        <Button size="sm" expanded={editorExpanded} label={editorExpanded ? t("收起编辑器", "Collapse editor") : t("展开编辑器", "Expand editor")}
          onPress={() => setEditorExpanded(expanded => !expanded)} />
      </div>
      <PhotoComposer draft={photoDraft} disabled={busy} showHint>
        <SendTextInput send={sendRequest} className="textarea-strong" aria-label={requestLabel} value={text} disabled={busy} maxLength={24000}
          placeholder={t("示例：将初稿撰写和资料核查分开分配。", "Example: Assign the first draft and source checks separately.")}
          onChange={event => setText(event.target.value)}
          style={{ height: editorExpanded ? Math.min(480, Math.max(160, Math.round(window.innerHeight * 0.48))) : undefined }} />
      </PhotoComposer>
      <div style={wrap}>
        <SendButton label={t("发送给协调者", "Send to coordinator")} send={sendRequest} selected={!sendRequest.disabled} />
        <Button label={t("请求摘要", "Request digest")} disabled={busy || !configured || photoDraft.reading} onPress={() => void post("digest")} />
      </div>
      <p className="muted">{!configured ? t("在设置中选择要管理的项目。", "Choose a project to manage in Settings.")
        : t("请求会发送给协调者。摘要会汇总你的决策和建议回复。", "Requests go to the coordinator. A digest gathers decisions and suggested replies.")}</p>
    </> : <>
      <p className="muted" style={{ whiteSpace: "pre-wrap" }}>{routeLine ?? t(`使用已连接的模型创建运营会话 · ${routeName(model, t)}`, `Create a coordinator session with ${routeName(model, t)}`)}</p>
      {!loading && model && <p className="muted">{modeText}</p>}
      {startPicker}
      <div style={wrap}>
        <Button label={data?.routing.M ? t("使用已保存的模型启动", "Start with saved model") : t("使用推荐设置启动", "Start with recommended settings")}
          disabled={busy || loading || !model || !mode} onPress={connect} />
      </div>
    </>}
    {feedbackNode}
  </Section>;
}
