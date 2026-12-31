import { usePathname } from "expo-router";
import { useSplit } from "@/ui/pane";

/** The conversation open beside the list, in two panes; null in one column, where nothing stands beside it. */
export function useOpenChannel(): string | null {
  const split = useSplit();
  const path = usePathname();
  if (!split || !path.startsWith("/chat/")) return null;
  return path.slice("/chat/".length).split("/")[0] ?? null;
}
