import { usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { router } from "@/ui/navigation";
import { usePhoneNews } from "./usePhoneNews";

/** After the opening settles on the conversations: they are seen first, then this. */
const OPENS_AFTER_MS = 1_200;

/**
 * Novidades by itself, once per person after an update that brought some (docs/adr/doug-0166-novidades.md). Only on the
 * home the app opened on: a notification, a link or a tap that led elsewhere comes first, and the menu keeps the count.
 */
export function NewsOnUpdate() {
  const { opens } = usePhoneNews();
  const home = usePathname() === "/";
  const tried = useRef(false);
  useEffect(() => {
    // Anywhere else before it opened: this visit is about that.
    if (!home) tried.current = true;
    if (!opens || tried.current) return;
    const timer = setTimeout(() => {
      if (AppState.currentState !== "active") return;
      tried.current = true;
      router.push("/news");
    }, OPENS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [opens, home]);
  return null;
}
