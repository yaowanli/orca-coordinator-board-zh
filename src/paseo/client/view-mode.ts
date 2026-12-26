import { defineSettings } from "../plugin-shim";
import { z } from "zod";
import type { Translate } from "../view-types";

export const boardViewModes = ["inbox", "focus", "matrix", "classic"] as const;
export type BoardViewMode = (typeof boardViewModes)[number];
export const defaultBoardViewMode: BoardViewMode = "inbox";

export const boardViewSetting = defineSettings({
  id: "board-view", scope: "device", version: 1,
  schema: z.object({ mode: z.enum(boardViewModes).default(defaultBoardViewMode) }),
});

export function boardViewLabel(mode: BoardViewMode, t: Translate) {
  if (mode === "inbox") return t("收件箱", "Inbox");
  if (mode === "focus") return t("专注视图", "Focus");
  if (mode === "matrix") return t("矩阵", "Matrix");
  return t("经典", "Classic");
}

export function boardViewDescription(mode: BoardViewMode, t: Translate) {
  if (mode === "inbox") return t("从列表中选择决策，并在详情面板中答复。", "Pick a decision from the list and answer it in the detail pane.");
  if (mode === "focus") return t("单独显示最紧急的决策，处理完成后自动切换到下一个。", "Shows the most urgent decision on its own and moves to the next one when you finish.");
  if (mode === "matrix") return t("以一张表按状态显示项目，上方条带按紧急程度排列决策。", "Shows projects by state in one table, with decisions ranked in a strip above.");
  return t("在同一页面依次堆叠决策、记录和会话进度。", "Stacks decisions, history and session progress on one page.");
}
