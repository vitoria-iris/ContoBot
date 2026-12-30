import {
  DEFAULT_HOME_WIDGETS,
  DEFAULT_HOME_WIDGETS_NO_PORTAL,
  HOME_WIDGETS,
  type HomeWidget,
  homeWidgetsOf as sharedHomeWidgetsOf,
  weekBars,
  widgetChoices,
} from "@contobot/client/lib/home-widgets";
import { adjustmentsHref } from "../chats/glance";

/**
 * The home's widgets (docs/adr/doug-0057-redesign-vidro-celular.md, rule 11): a small row inside "Hoje", each person's own
 * choice and order. Pure, so it is unit-tested. The ids, the defaults and what a workspace without the
 * approval portal can show are the web's (`@contobot/client/lib/home-widgets`: `homeWidgetsOf`, `widgetChoices`), so
 * both apps agree; until a server keeps the choice (`chatPrefs.homeWidgets`), the phone keeps it on itself per
 * workspace (`STORED.homeWidgets`).
 */
export { DEFAULT_HOME_WIDGETS, DEFAULT_HOME_WIDGETS_NO_PORTAL, HOME_WIDGETS, type HomeWidget, weekBars, widgetChoices };

/** What closes a default row that lost a widget it can't show here, so no page of the row is half empty. */
const DEFAULT_FILL: readonly HomeWidget[] = [
  "deliveries",
  "aiUsage",
  "tasks",
  "review",
  "portal",
  "routines",
  "whatsapp",
];

const known = (w: unknown): w is HomeWidget => typeof w === "string" && (HOME_WIDGETS as readonly string[]).includes(w);

/** A stored list read back: only known ids, once each, in order; anything else is no choice (null). */
export function readWidgets(value: unknown): HomeWidget[] | null {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter(known))];
}

/**
 * The person's widgets: the server's choice, else the phone's, else the defaults, through the web's own
 * `homeWidgetsOf` (`portal`: whether the workspace has the approval portal, `portalHere`; without it the defaults are
 * the ones without the portal and no portal widget shows). An empty list is a choice.
 */
export function homeWidgetsOf(server: unknown, local: unknown, portal = true): HomeWidget[] {
  const chosen = readWidgets(server) ?? readWidgets(local);
  return sharedHomeWidgetsOf(chosen ? { homeWidgets: chosen } : null, portal);
}

/** Whether the person chose their widgets (here or on another device); never chose: the defaults show. */
export const widgetsChosen = (server: unknown, local: unknown) =>
  readWidgets(server) !== null || readWidgets(local) !== null;

/**
 * What can show here: a widget whose source this workspace has (without the approval portal, neither Alterações nor
 * Portal). The defaults (`defaults`: the person never chose) keep their pages full: one that can't show gives way, the
 * ones after it move up and the next that can show and isn't on the row closes it, so in a workspace without the
 * portal "Time agora" takes Alterações' place beside Decisões (the owner's decision) and the row never ends on half a
 * page. A person's own choice shows as it is.
 */
export function widgetsShown(
  list: readonly HomeWidget[],
  available: ReadonlySet<HomeWidget>,
  defaults = false,
): HomeWidget[] {
  const kept = list.filter((w) => available.has(w));
  if (!defaults) return kept;
  const fill = DEFAULT_FILL.filter((w) => available.has(w) && !list.includes(w));
  return [...kept, ...fill.slice(0, list.length - kept.length)];
}

/** One widget put in or taken out (the "+ Widget" sheet's tap): a new one goes at the end. */
export function toggleWidget(list: readonly HomeWidget[], id: HomeWidget): HomeWidget[] {
  return list.includes(id) ? list.filter((w) => w !== id) : [...list, id];
}

/** One widget moved to `to` among the others (dragging while editing). */
export function moveWidget(list: readonly HomeWidget[], id: HomeWidget, to: number): HomeWidget[] {
  const rest = list.filter((w) => w !== id);
  const at = Math.max(0, Math.min(rest.length, to));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/**
 * One widget a place earlier (-1) or later (1) among the ones that show, those that can't show here keeping theirs.
 * Null at either end.
 */
export function stepWidget(
  list: readonly HomeWidget[],
  shown: readonly HomeWidget[],
  id: HomeWidget,
  by: -1 | 1,
): HomeWidget[] | null {
  const target = shown[shown.indexOf(id) + by];
  if (!shown.includes(id) || !target) return null;
  return moveWidget(list, id, list.filter((w) => w !== id).indexOf(target) + (by > 0 ? 1 : 0));
}

/** Where a widget's tap goes: the place that holds what it shows. */
export function widgetHref(
  id: HomeWidget,
  portalClients: readonly { client: string; counts: { adjusting?: number } }[],
): string {
  switch (id) {
    case "decisions":
      return "/activity";
    case "changes":
      return adjustmentsHref(portalClients);
    case "working":
      return "/task-manager";
    case "portal":
      return "/portal";
    case "review":
      return "/reviews";
    case "deliveries":
      return "/drive";
    case "aiUsage":
      return "/usage";
    case "whatsapp":
      return "/whatsapp";
    case "tasks":
      return "/issues";
    case "routines":
      return "/routines";
    case "agenda":
      return "/calendar";
  }
}

/** The phone's own copy of every workspace's choice: JSON by workspace id. */
export function localWidgetsOf(stored: string | null, orgId: string): HomeWidget[] | null {
  if (!stored) return null;
  try {
    const all = JSON.parse(stored) as Record<string, unknown>;
    return all && typeof all === "object" ? readWidgets(all[orgId]) : null;
  } catch {
    return null;
  }
}

export function withLocalWidgets(stored: string | null, orgId: string, list: readonly HomeWidget[]): string {
  let all: Record<string, unknown> = {};
  try {
    const parsed = stored ? (JSON.parse(stored) as unknown) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) all = parsed as Record<string, unknown>;
  } catch {
    // An unreadable value is replaced.
  }
  return JSON.stringify({ ...all, [orgId]: list });
}
