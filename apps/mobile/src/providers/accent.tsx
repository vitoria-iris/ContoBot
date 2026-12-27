import { accentOf } from "@contobot/client/lib/accent";
import { useLayoutEffect } from "react";
import { useTheme } from "@/ui/theme";
import { useOrgMaybe } from "./org";

/**
 * The open workspace's highlight color, chosen by this person (`chatPrefs.accent`), given to the theme: on this phone,
 * on the web or on another phone. While no workspace is open yet the last one shown stays.
 */
export function AccentSync() {
  const { setAccent } = useTheme();
  const org = useOrgMaybe()?.org;
  const chosen = org ? accentOf(org.chatPrefs) : null;
  useLayoutEffect(() => {
    if (chosen) setAccent(chosen);
  }, [chosen, setAccent]);
  return null;
}
