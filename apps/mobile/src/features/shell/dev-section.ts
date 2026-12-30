import type { OrgSummary } from "@contobot/client";
import { showsAdvanced } from "@contobot/client/lib/simple-mode";

/** "Desenvolvedor" shows while Modo Dev is on (`chatPrefs.advanced`), and always on a server that can't keep it. */
export const devSectionShown = (org: Pick<OrgSummary, "chatPrefs"> | null | undefined) => showsAdvanced(org);
