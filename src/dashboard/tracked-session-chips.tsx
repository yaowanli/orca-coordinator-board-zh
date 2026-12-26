/** @jsxImportSource react */
// Paseo's TrackedSessionChips and VerifiedSessionChip (client/tracked-session-chips.tsx,
// client/verified-session-chip.tsx). Orca checks a session by asking the worker to open it, so verify
// both checks and opens, and the chip shows the result of that one call.
import { useEffect, useRef, useState } from "react";
import { column, SessionChip } from "./ui/controls";
import { useBoardLanguage } from "./ui/language";

export type TrackedSessionLinks = {
  owner?: { id: string; open: () => void; verify?: () => Promise<boolean> };
  source?: () => void;
};

type ChipProps = { label: string; accessibilityLabel: string; onPress: () => void; verify?: () => Promise<boolean> };

export function VerifiedSessionChip({ verify, ...props }: ChipProps) {
  const { t } = useBoardLanguage();
  const [state, setState] = useState<"ready" | "checking" | "failed">("ready");
  const active = useRef(true);
  const pending = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  if (!verify) return <SessionChip {...props} />;
  async function visit() {
    if (!verify || pending.current) return;
    pending.current = true;
    setState("checking");
    try {
      const opened = await verify();
      if (active.current) setState(opened ? "ready" : "failed");
    } catch {
      if (active.current) setState("failed");
    } finally { pending.current = false; }
  }
  return <span style={{ ...column, maxWidth: "100%", gap: 2 }}>
    <SessionChip {...props} onPress={() => void visit()} />
    {state !== "ready" && <span role="status" className="muted sm">{state === "checking"
      ? t("正在检查会话…", "Checking session…") : t("无法在其主机上验证此会话。", "Could not verify this session on its host.")}</span>}
  </span>;
}

export function TrackedSessionChips({ links, title }: { links: TrackedSessionLinks; title: string }) {
  const { t } = useBoardLanguage();
  const { owner, source } = links;
  return <>
    {owner && <VerifiedSessionChip key={owner.id} label={t("记录所有者", "Operating coordinator")}
      accessibilityLabel={title + " · " + t("打开运营协调者会话", "Open operating coordinator session")}
      onPress={owner.open} verify={owner.verify} />}
    {source && <SessionChip label={owner ? t("源工作会话", "Source work session") : t("关联会话", "Linked session")}
      accessibilityLabel={title + " · " + (owner ? t("打开源工作会话", "Open source work session") : t("打开关联会话", "Open linked session"))} onPress={source} />}
  </>;
}
