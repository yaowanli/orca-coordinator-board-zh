/** @jsxImportSource react */
// Paseo's FactReplyControls (client/fact-reply-controls.tsx): the coordinator may answer a session's
// factual question about its project or status from what the board verified.
import { useEffect, useRef, useState } from "react";
import { factReplySettings, setFactAutoReply } from "../paseo/shared/board-facts";
import { call } from "./rpc";
import { Button, row } from "./ui/controls";
import { useBoardLanguage } from "./ui/language";

export function FactReplyControls() {
  const { t } = useBoardLanguage();
  const mounted = useRef(false);
  const pending = useRef(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  async function refresh(next?: boolean) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (next !== undefined) await call(setFactAutoReply, { enabled: next });
      const settings = await call(factReplySettings, {});
      if (mounted.current) { setEnabled(settings.enabled); setFailed(false); }
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  useEffect(() => { mounted.current = true; void refresh(); return () => { mounted.current = false; }; }, []);
  return <>
    <p className="muted">{t("请求摘要时，协调者会告知所分配会话其已验证的项目或状态。", "When you request a digest, the coordinator can tell the assigned session its verified project or status.")}</p>
    <div style={row}>
      {failed ? <Button label={t("重新加载设置", "Reload setting")} disabled={busy} onPress={() => void refresh()} />
        : <Button label={enabled === null ? t("正在加载设置…", "Loading setting…") : enabled ? t("自动回复已开启 · 关闭", "Automatic replies on · Turn off") : t("自动回复已关闭 · 开启", "Automatic replies off · Turn on")}
          selected={enabled === true} disabled={busy || enabled === null} onPress={() => void refresh(!enabled)} />}
    </div>
  </>;
}
