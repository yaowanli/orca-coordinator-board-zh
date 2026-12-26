/** @jsxImportSource react */
// Chinese fork: Simplified Chinese is the default board language, chosen per device; English stays available.
import { createContext, useContext, type ReactNode } from "react";
import { z } from "zod";
import { defineSettings } from "../../paseo/plugin-shim";
import type { Translate } from "../../paseo/view-types";
import { useDeviceSetting } from "../device-setting";
import { Button, column, row, space } from "./controls";

export type Language = "zh" | "en";
export const languageSetting = defineSettings({
  id: "board-language", scope: "device", version: 1,
  schema: z.object({ language: z.enum(["zh", "en"]).default("zh") }),
});

const translators: Record<Language, Translate> = {
  zh: (chinese) => chinese, en: (_chinese, english) => english,
};

function usePreference() {
  const state = useDeviceSetting(languageSetting);
  const language = state.values.language;
  return { state, language, t: translators[language] };
}
const Context = createContext<ReturnType<typeof usePreference> | null>(null);

export function BoardLanguageProvider({ children }: { children: ReactNode }) {
  const preference = usePreference();
  return <Context.Provider value={preference}>{children}</Context.Provider>;
}

export function useBoardLanguage(): { language: Language; t: Translate } {
  const pref = useContext(Context);
  return pref ?? { language: "zh", t: translators.zh };
}

export function BoardLanguageSetting() {
  const pref = useContext(Context);
  if (!pref) return null;
  const { state, t, language } = pref;
  const save = async (value: Language) => {
    if (!state.ready || state.saving || value === language) return;
    await state.save({ language: value });
  };
  return <div style={{ ...column, gap: space[2] }}>
    <span role="heading" aria-level={3} className="section-label">{t("界面语言", "Interface language")}</span>
    <div style={{ ...row, gap: space[1.5] }}>
      {(["zh", "en"] as const).map(id => <Button key={id} label={id === "zh" ? "中文" : "English"} selected={language === id}
        disabled={!state.ready || state.saving} onPress={() => void save(id)} />)}
    </div>
    {(state.saveFailed || state.loadFailed) && <div style={{ ...column, gap: space[1.5], alignItems: "flex-start" }}>
      <p role="status" className="danger">{t("请重新加载语言设置后重试。", "Reload the language setting and try again.")}</p>
      <Button label={t("重新读取", "Reload setting")} onPress={() => void state.reload()} />
    </div>}
  </div>;
}
