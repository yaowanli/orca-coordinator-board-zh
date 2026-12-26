// Adapted from paseo-coordinator-board server/operations.ts, server/digest.ts and
// server/recommendation.ts @ 2e9d128. The provider directory and usage come from the orca CLI
// (./catalog.ts), the coordinator starts through ./lifecycle.ts in the board's coordinator home unless the
// person picks another workspace, and
// requests reach it through fleet.deliver. Paseo steers a running coordinator; Orca cannot, so a
// request waits until the coordinator is idle. Orca has no pin, photos are named by path in the message
// (./photo-files.ts), and tool names in the prompts are coordinator-board commands.
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Fleet, SessionId, World, WorkspaceRecord, WorktreeId } from "../orca";
import { homeNames, workspaceKey } from "../orca";
import type { T } from "../i18n";
import { setUsageRouting } from "../paseo/shared/usage-routing";
import { askDigest, coordinatorPinSettings, operationState, pinCurrentCoordinator, requestWork, setCoordinatorAutoPin,
  setProviderInclusion, setupCoordinator, setWorkerMode, updateRouting } from "../paseo/shared/operations";
import { requestRecommendation } from "../paseo/shared/recommendation";
import { includedCatalog, resolveRoute, sameRoute, validateCandidates } from "../paseo/shared/dispatch";
import type { PluginServerContext } from "../orca";
import type { PreferenceStore } from "../paseo/server/preferences";
import { readAccountUsage, readDirectory } from "./catalog";
import { readDisplayUsage } from "./display-usage";
import type { DecisionSender } from "./decisions";
import { CoordinatorLifecycle } from "./lifecycle";
import type { BoardFacts } from "./board-facts";
import { boardPhotoMessageId, readSessionPhoto } from "../paseo/shared/session-photos";
import type { WorkImage } from "../paseo/shared/work-images";
import { SessionPhotoStore } from "../paseo/server/session-photos";
import { photoDigest } from "../paseo/server/reply-photos";
import { photoFiles } from "./photo-files";

export { coordinatorWorkspace, operations, startCoordinator } from "../contract";
import { operations, startCoordinator } from "../contract";

export type OperationDeps = {
  t: () => T;
  /** The plugin's bin folder, named in the coordinator's charter. */
  bin: string;
  /** The id Orca gives the workspace the person is looking at, in any of its forms. */
  focusedWorkspace: () => Promise<string | null>;
};

const local = (w: WorkspaceRecord) => !w.archived && (!w.hostId || w.hostId === "local");

/** Local workspaces a coordinator can start in: the coordinator home first, then the managed projects'. */
export function coordinatorWorkspaces(world: World, focusedId: string | null, selected: readonly string[], home: { project: string | null; title: string }) {
  const focusKey = focusedId ? workspaceKey({ id: focusedId }) : null;
  return [...world.workspaces.values()].filter(local)
    .map(w => ({ id: w.id as string, projectId: w.projectId as string,
      title: w.projectId === home.project ? home.title : w.projectName && w.projectName !== w.title ? `${w.projectName} · ${w.title}` : w.title,
      ...(w.projectId === home.project ? { home: true } : {}),
      ...(focusedId && (w.listId === focusedId || w.id === focusedId || (focusKey && workspaceKey(w) === focusKey)) ? { focused: true } : {}) }))
    .sort((a, b) => Number(!!b.home) - Number(!!a.home) || Number(selected.includes(b.projectId)) - Number(selected.includes(a.projectId)) || a.title.localeCompare(b.title));
}


/** The coordinator home's workspace, registering the folder with Orca the first time. */
async function homeWorkspace(fleet: Fleet, t: T): Promise<WorkspaceRecord> {
  const fail = (detail: string) => new Error(t("无法将协调者主目录作为 Orca 项目打开。 ", "Could not open the coordinator home as an Orca project. ") + detail);
  if (!fleet.home) throw fail("");
  await fleet.home.ensure(t).catch((error: unknown) => { throw fail(error instanceof Error ? error.message : String(error)); });
  fleet.invalidate();
  const workspace = fleet.home.workspace(await fleet.view({ maxAgeMs: 0 }));
  if (!workspace) throw fail(t("Orca 尚未列出该文件夹的工作区。请稍后重试。", "Orca does not list the folder's workspace yet. Try again in a moment."));
  return workspace;
}

const prompts = {
  zh: "请用中文更新管理项目的摘要。通过 coordinator-board review 整理已完成的独立合并记录。其他确认记录只有在原会话中确认完成依据后，才用此命令关闭。通过 coordinator-board read 查看最近依据，并通过 coordinator-board classify 记录。每个问题都要在 content.question 中写入一句由当事人决定的话。把根据依据或现有标准可以提出的最合理的一条答复写入 content.recommendation，并在 content.recommendationReason 中写明简要理由。即使证据中没有实际的答复句子，也可以写出有依据的建议。如果判断所需信息不足，不要编造决策，请在 content.needsInput 中写明所需信息。此前已判断过的问题如果显示 needsRecommendation，也请更新。把进度报告和已确定的事项从我的决策中移除，并优先报告需要直接决策的事项。",
  en: "Refresh the digest for managed projects in English. Use coordinator-board review for verified standalone merges and coordinator checks with completion evidence from the originating session. Inspect recent evidence with coordinator-board read and use coordinator-board classify to record your findings. For every genuine human decision, write one short question in content.question. When evidence or an established preference supports it, propose one editable, ready-to-send reply in content.recommendation and give a brief reason in content.recommendationReason. The proposed wording may be new. If essential input is missing, name it in content.needsInput without inventing the person's choice. Revisit earlier decisions marked needsRecommendation. Keep progress reports and resolved matters out of My decisions, and report the remaining decisions first.",
};
export const digestPrompt = prompts.zh + " 本次请求只负责查询和分类。";
export const englishDigestPrompt = prompts.en + " Limit this request to reading and classification.";

/** Paseo's digestWithFactReplies, naming the fact command and its flags instead of the tool. */
export function digestWithFactReplies(language: "zh" | "en", cycleId: string) {
  const command = "coordinator-board fact --cycle " + cycleId + " --session <sessionId> --evidence <evidenceId>";
  const instructions = language === "zh"
    ? "本次摘要中看板识别为独立事实问题的会话(coordinator-board read 列表中的 factCandidate)中 `" + command + "` 来答复。只有针对该命令允许的对象与依据，才能以协调者名义发送已确认的事实。未要求通过其他方式发送消息。请区分处理结果与需要人工决定的事项。"
    : "For this digest, run `" + command + "` for standalone factual questions identified by the board (factCandidate in the coordinator-board read listing). Only that command may send its verified facts as the coordinator. Do not send a message by any other route. Report handled items separately from human decisions.";
  return prompts[language] + " " + instructions + " " + JSON.stringify({ cycleId });
}

export function recommendationPrompt(sessionId: string, language: "zh" | "en") {
  const target = JSON.stringify({ sessionId });
  return language === "en"
    ? `Review only this decision card: ${target}. Use coordinator-board read to check the latest source. If a person must decide, use coordinator-board classify to save content.question as one concrete question. Propose one ready-to-send reply in content.recommendation with a brief recommendationReason grounded in the evidence or an established preference. Label it as a proposal, never as the person's decision. If essential information is missing, record exactly what is needed in content.needsInput. Don't invent a title, preference, approval or a fact. If the question has already been resolved, classify the evidence accordingly. This request only updates the card. Do not message the worker or carry out the proposed action.`
    : `请只审查一张决策卡片。对象是 ${target}。请通过 coordinator-board read 读取最新摘录；如果需要人工决策，请在 coordinator-board classify 的 content.question 中记录一句需要决定的问题。如果可以根据对话依据或已有标准给出建议，请在 content.recommendation 中写入一条可直接发送的完整答复，并在 recommendationReason 中简要写明理由。不要表述为用户已经做出决定。如果缺少必要信息，请在 content.needsInput 中写明需要告知什么，不要编造标题、偏好、审批或事实。如果已经解决，请根据依据进行分类。本次只更新这张卡片，不要向工作者发送消息，也不要执行建议的动作。`;
}

/** A message the board wrote itself carries this first line after the delivery marker (AGENTS.md). */
export const BOARD_PREFIX = "[coordinator-board]";

function requestUuid(content: unknown[]) {
  const id = createHash("sha256").update(JSON.stringify(content)).digest("hex");
  return [id.slice(0, 8), id.slice(8, 12), "4" + id.slice(13, 16), "8" + id.slice(17, 20), id.slice(20, 32)].join("-");
}

export async function sendCoordinatorRequest(fleet: Pick<Fleet, "view" | "deliver">, store: PreferenceStore, t: T,
  expected: string, key: string, text: string, options: { reserveMessage?: (originalId: string) => string; beforeSend?: (messageId: string) => void; boardMade: boolean;
    images?: WorkImage[]; photos?: (messageId: string) => string[] }) {
  if (store.read().coordinator !== expected) throw new Error(t("请重新检查当前协调者。", "Check the current coordinator again."));
  if (!store.read().projects.length) throw new Error(t("请至少选择一个要管理的项目。", "Choose at least one project to manage."));
  const session = (await fleet.view({ maxAgeMs: 0 })).sessions.get(expected as SessionId);
  if (!session) throw new Error(t("协调者会话已不存在。请检查或重新选择。", "The coordinator session is gone. Check it or choose another."));
  if (store.read().coordinator !== expected) throw new Error(t("协调者已变更。请刷新看板。", "The coordinator changed. Refresh the board."));
  const images = options.images;
  const originalId = requestUuid(images?.length ? [expected, key, text, images.map(photoDigest)] : [expected, key, text]);
  const messageId = options.reserveMessage?.(originalId) ?? originalId;
  options.beforeSend?.(messageId);
  const outcome = await fleet.deliver({
    messageId, to: expected as SessionId, text: options.boardMade ? BOARD_PREFIX + "\n" + text : text,
    subject: "Coordinator Board", from: { kind: "person" }, whenWorking: "refuse", photos: options.photos?.(messageId) ?? [],
  });
  if (outcome.status === "refused") {
    if (outcome.reason === "working" || outcome.reason === "waiting" || outcome.reason === "blocked") {
      throw new Error(t("协调者仅在空闲时接收请求。请在其当前回合结束后重新发送。", "The coordinator takes requests when it is idle. Send this again after its current turn."));
    }
    if (outcome.reason === "content-changed") throw new Error(t("内容已变更。请作为新请求发送。", "The text changed. Send it as a new request."));
    if (outcome.reason === "asleep") throw new Error(t("协调者终端已关闭。请重新打开会话或选择其他协调者。", "The coordinator's terminal is closed. Reopen the session or choose another coordinator."));
    if (outcome.reason === "no-board-sender") throw new Error(t("无法为聊天协调者打开看板邮件终端。请打开工作区后重试。", "Could not open the board's mail terminal for a chat coordinator. Open a workspace and try again."));
    throw new Error(t("无法发送给协调者。请检查其会话。", "Could not send to the coordinator. Check its session.") + (outcome.detail ? " (" + outcome.detail + ")" : ""));
  }
  if (outcome.status === "unconfirmed") {
    throw new Error(t("无法确认发送结果。再次点击同一请求只会检查已发送的内容。", "Could not confirm the send. Pressing the same request again only checks what was sent."));
  }
  return { ok: true };
}

export function registerOperations(server: PluginServerContext, store: PreferenceStore, fleet: Fleet, decisions: DecisionSender, dataDir: string, deps: OperationDeps,
  facts?: Pick<BoardFacts, "prepareCycle" | "bindMessage">) {
  const lifecycle = new CoordinatorLifecycle(store, fleet, dataDir, { t: deps.t, bin: deps.bin });
  const photoDirectory = join(dataDir, "session-photos");
  const sessionPhotos = new SessionPhotoStore(photoDirectory);
  server.handle(readSessionPhoto, async ({ sessionId, messageId, index }) => sessionPhotos.read(sessionId, messageId, index));
  const unsupportedPin = () => new Error(deps.t()("在 Orca 中，插件无法固定工作区。", "Orca does not let a plugin pin a workspace."));

  server.handle(coordinatorPinSettings, async () => ({ enabled: false, workspace: null }));
  server.handle(setCoordinatorAutoPin, async () => { throw unsupportedPin(); });
  server.handle(pinCurrentCoordinator, async () => { throw unsupportedPin(); });
  server.handle(operations, async ({ view }) => {
    const settings = view !== "setup";
    const initial = settings ? null : store.read();
    const needUsage = !initial || (initial.usageRouting && !initial.routing.M);
    const [directory, usage, world, focused] = await Promise.all([
      readDirectory(fleet.cli), needUsage ? readAccountUsage(fleet.cli) : undefined,
      fleet.view(), deps.focusedWorkspace().catch(() => null),
    ]);
    const scope = initial ?? store.read();
    const catalog = includedCatalog(directory.catalog, scope.excludedProviders);
    const coordinator = resolveRoute("M", scope.routing, catalog, false, scope.usageRouting ? usage : []);
    return {
      usage, usageRouting: scope.usageRouting,
      ...(settings && { workerModeOverrides: scope.workerModeOverrides, displayUsage: await readDisplayUsage(dataDir, directory.providers, usage ?? []) }),
      providers: directory.providers.map(p => ({ ...p, included: !scope.excludedProviders.includes(p.id) })),
      catalog, coordinatorMode: catalog.find(m => m.provider === coordinator?.provider)?.coordinatorMode ?? null,
      routing: scope.routing, revision: scope.routingRevision,
      workspaces: coordinatorWorkspaces(world, focused, scope.projects, { project: fleet.home?.project(world) ?? null, title: homeNames(deps.t()).workspace }),
    };
  });
  server.handle(setUsageRouting, async input => {
    store.change(scope => {
      if (scope.routingRevision !== input.expectedRevision) throw new Error("分配设置已变更。请刷新。");
      if (scope.usageRouting !== input.enabled) {
        scope.usageRouting = input.enabled;
        scope.routingRevision++;
      }
    });
    return { ok: true };
  });
  server.handle(setWorkerMode, async input => {
    if (input.modeId) {
      const provider = (await readDirectory(fleet.cli)).providers.find(p => p.id === input.provider);
      if (!provider?.workerModes?.some(mode => mode.id === input.modeId))
        throw new Error(`${input.provider} 无法确认工作权限模式 '${input.modeId}'。请在设置中选择可用的工作权限。`);
    }
    store.change(scope => {
      if (scope.routingRevision !== input.expectedRevision) throw new Error("分配设置已变更。请刷新。");
      const current = Object.hasOwn(scope.workerModeOverrides, input.provider) ? scope.workerModeOverrides[input.provider] : null;
      if (current === input.modeId) return;
      if (input.modeId === null) delete scope.workerModeOverrides[input.provider];
      else scope.workerModeOverrides[input.provider] = input.modeId;
      scope.routingRevision++;
    });
    return { ok: true };
  });
  server.handle(setProviderInclusion, async input => {
    const { providers } = await readDirectory(fleet.cli);
    if (!providers.some(p => p.id === input.provider))
      throw new Error("在当前主机上未找到该提供商。请刷新列表。");
    store.change(scope => {
      if (scope.routingRevision !== input.expectedRevision)
        throw new Error("分配设置已在其他界面更改。请刷新后重新选择。");
      const wasIncluded = !scope.excludedProviders.includes(input.provider);
      if (wasIncluded === input.included) return;
      if (input.included) scope.excludedProviders = scope.excludedProviders.filter(p => p !== input.provider);
      else scope.excludedProviders.push(input.provider);
      scope.routingRevision++;
    });
    return { ok: true };
  });
  server.handle(updateRouting, async input => {
    const catalog = input.candidates.length ? (await readDirectory(fleet.cli)).catalog : [];
    store.change(scope => {
      if (scope.routingRevision !== input.expectedRevision)
        throw new Error("在其他界面中分配表已变更。请刷新后重新选择。");
      if (input.candidates.length) {
        validateCandidates(input.grade, input.candidates, includedCatalog(catalog, scope.excludedProviders), scope.routing[input.grade]);
        scope.routing[input.grade] = input.candidates;
      } else delete scope.routing[input.grade];
      scope.routingRevision++;
    });
    return { ok: true };
  });
  server.handle(startCoordinator, async input => {
    const t = deps.t();
    const initial = store.read();
    const checkUsage = initial.usageRouting && !initial.routing.M;
    const [directory, usage, world, focused] = await Promise.all([
      readDirectory(fleet.cli), checkUsage ? readAccountUsage(fleet.cli) : [], fleet.view({ maxAgeMs: 0 }), deps.focusedWorkspace().catch(() => null),
    ]);
    const catalog = directory.catalog;
    const verifyRoute = (scope: ReturnType<typeof store.read>) => {
      const route = resolveRoute("M", scope.routing, includedCatalog(catalog, scope.excludedProviders), false, scope.usageRouting ? usage : []);
      if (checkUsage !== (scope.usageRouting && !scope.routing.M) || !route || !sameRoute(route, input.expectedRoute))
        throw new Error("协调者模型或权限模式已变更。请刷新设置。");
    };
    verifyRoute(store.read());
    const mode = catalog.find(m => m.provider === input.expectedRoute.provider)?.coordinatorMode;
    if (!mode || (input.expectedModeId !== undefined && input.expectedModeId !== mode.id))
      throw new Error("无法确认协调者权限模式，或该模式已变更。请在设置中刷新提供商·模型。");
    const candidates = coordinatorWorkspaces(world, focused, initial.projects, { project: fleet.home?.project(world) ?? null, title: homeNames(t).workspace });
    const picked = input.workspaceId ? candidates.find(w => w.id === input.workspaceId) : undefined;
    if (input.workspaceId && !picked) throw new Error(t("所选工作区已不在此电脑上。请刷新列表。", "The chosen workspace is not on this computer any more. Refresh the list."));
    return lifecycle.ensure({
      expectedCoordinator: input.expectedCoordinator, replace: input.replace,
      config: { provider: input.expectedRoute.provider + "/" + input.expectedRoute.model,
        ...(input.expectedRoute.effort !== null ? { thinkingOptionId: input.expectedRoute.effort } : {}), modeId: mode.id },
      workspace: async () => picked ? world.workspaces.get(picked.id as WorktreeId) ?? null : homeWorkspace(fleet, t), verifyRoute,
    });
  });
  server.handle(askDigest, async input => {
    const language = input.language ?? "zh";
    const cycle = input.handleBoardFacts && facts ? await facts.prepareCycle(fleet.paseo, input.coordinator, input.requestKey) : null;
    if (cycle && facts) {
      return sendCoordinatorRequest(fleet, store, deps.t(), input.coordinator, input.requestKey, digestWithFactReplies(language, cycle),
        { boardMade: true, beforeSend: messageId => facts.bindMessage(input.coordinator, cycle, messageId) });
    }
    return sendCoordinatorRequest(fleet, store, deps.t(), input.coordinator, input.requestKey, language === "en" ? englishDigestPrompt : digestPrompt, { boardMade: true });
  });
  server.handle(requestWork, async input => {
    const t = deps.t();
    return sendCoordinatorRequest(fleet, store, t, input.coordinator, input.requestKey, input.text, {
      boardMade: false,
      images: input.images,
      photos: messageId => input.images?.length ? photoFiles(photoDirectory, input.coordinator, messageId, input.images) : [],
      reserveMessage(originalId) {
        let messageId = input.images?.length ? boardPhotoMessageId(originalId) : originalId;
        const key = createHash("sha256").update(JSON.stringify([input.coordinator, input.requestKey])).digest("hex");
        // Reserve the content before sending so an uncertain or simultaneous
        // delivery can only be retried with the same message. Retain IDs issued by older versions.
        store.change(scope => {
          const reserved = scope.workRequestIds[key];
          if (reserved === originalId) messageId = originalId;
          if (reserved && reserved !== messageId) throw new Error(t("文本或图片已发生变化。请作为新请求发送。", "The text or photos changed. Send it as a new request."));
          scope.workRequestIds[key] = messageId;
        });
        if (input.images?.length) sessionPhotos.save(input.coordinator, messageId, input.images);
        return messageId;
      },
    });
  });
  server.handle(requestRecommendation, input => decisions.send(fleet.paseo, {
    projectId: input.projectId, sessionId: input.sessionId, version: input.version, requestKey: input.requestKey,
    recipientId: input.coordinator, action: "coordinate", text: BOARD_PREFIX + "\n" + recommendationPrompt(input.sessionId, input.language),
  }));
  return lifecycle;
}
