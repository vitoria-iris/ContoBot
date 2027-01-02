/**
 * Installable Mini-Apps (docs/adr/doug-0133-mini-apps.md).
 * Adapted from OpenMausBot (`shared/local-apps.ts`, Copyright 2026 Milind Soni and OpenMausBot contributors,
 * Apache-2.0).
 */

export const LOCAL_APP_ID = /^la_[A-Za-z0-9_-]{16}$/;
export const LOCAL_APP_NAME_MAX = 80;
export const LOCAL_APP_VERSIONS = 20;
export const LOCAL_APPS_MAX = 200;
export const LOCAL_APP_HTML_MAX_BYTES = 512 * 1024;
export const LOCAL_APP_USES_MAX = 32;
export const LOCAL_APP_STATE_BYTES = 64 * 1024;
export const LOCAL_APP_STATE_KEYS_MAX = 100;

const CONNECTOR_REF = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,128}$/;

function stripControlChars(raw: string): string {
  return Array.from(raw, (ch) => {
    const code = ch.charCodeAt(0);
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : ch;
  }).join("");
}

export function normalizeLocalAppName(raw: string): string {
  const cleaned = stripControlChars(raw).replace(/\s+/g, " ").trim();
  return Array.from(cleaned).slice(0, LOCAL_APP_NAME_MAX).join("");
}

/**
 * Validates declared mini-app capabilities (`uses`): `"state"` or `"<connector>:<tool>"`.
 * Wildcards are refused so a mini-app can only invoke tools explicitly declared in its manifest.
 */
export function validateUses(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const entry = item.trim();
    if (!entry) continue;
    if (entry === "state") {
      if (!seen.has("state")) {
        seen.add("state");
        out.push("state");
      }
      continue;
    }
    const colon = entry.indexOf(":");
    if (colon <= 0) continue;
    const connector = entry.slice(0, colon).toLowerCase();
    const tool = entry.slice(colon + 1);
    if (!CONNECTOR_REF.test(connector) || !TOOL_NAME.test(tool) || tool.includes("*")) continue;
    const normalized = `${connector}:${tool}`;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
    if (out.length >= LOCAL_APP_USES_MAX) break;
  }
  return out;
}

export interface DeclaredConnectorUse {
  connectorRef: string;
  toolName: string;
}

/** Extracts declared `<connector>:<tool>` capabilities from `uses`. */
export function parseDeclaredConnectorUses(uses: readonly string[]): DeclaredConnectorUse[] {
  const parsed: DeclaredConnectorUse[] = [];
  const seen = new Set<string>();
  for (const entry of uses) {
    if (entry === "state") continue;
    const colon = entry.indexOf(":");
    if (colon <= 0) continue;
    const connectorRef = entry.slice(0, colon).toLowerCase();
    const toolName = entry.slice(colon + 1);
    if (!CONNECTOR_REF.test(connectorRef) || !TOOL_NAME.test(toolName)) continue;
    const key = `${connectorRef}:${toolName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    parsed.push({ connectorRef, toolName });
  }
  return parsed;
}

/** The connected tools (`<connector>:<tool>`) in `uses` that `declared` doesn't have. */
export function addedConnectorUses(uses: readonly string[], declared: readonly string[]): string[] {
  const keys = (list: readonly string[]) =>
    parseDeclaredConnectorUses(list).map((u) => `${u.connectorRef}:${u.toolName}`);
  const known = new Set(keys(declared));
  return keys(uses).filter((use) => !known.has(use));
}

export interface LocalAppVersionSummary {
  rev: number;
  sourceVersion: number | null;
  uses: string[];
  createdAt: string;
}

/** Where an app installed from the Marketplace came from, and what it has there now (doug-0263). */
export interface LocalAppMarketplaceView {
  itemKey: string;
  authorName: string;
  /** Everyone in the workspace sees it; else only who installed it. */
  shared: boolean;
  version: number;
  /** The version there now; null when it was taken out. */
  latestVersion: number | null;
  updateAvailable: boolean;
}

/** Where an app sent to the Marketplace stands, for who may change it. */
export interface LocalAppSubmissionView {
  state: "pending" | "approved" | "rejected" | "superseded";
  note: string | null;
  sentAt: string;
}

export interface LocalAppView {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  sample: boolean;
  artifactId: string | null;
  channelId: string | null;
  threadId: string | null;
  agentId: string | null;
  agentName: string | null;
  ownerUserId: string | null;
  latestRev: number;
  activeRev: number;
  pinnedRev: number | null;
  versions: LocalAppVersionSummary[];
  uses: string[];
  chatExists: boolean;
  sourceExists: boolean;
  canChange: boolean;
  marketplace: LocalAppMarketplaceView | null;
  submission: LocalAppSubmissionView | null;
  createdAt: string;
  updatedAt: string;
}

export interface LocalAppDocument {
  app: LocalAppView;
  rev: number;
  html: string;
  uses: string[];
  can: {
    state: boolean;
    connectors: boolean;
  };
}

export interface LocalAppRpcRequest {
  method: string;
  params?: Record<string, unknown>;
}

export type LocalAppRpcErrorCode =
  | "forbidden"
  | "not_found"
  | "invalid_request"
  | "rate_limited"
  | "tool_not_declared"
  | "tool_unavailable"
  | "not_connected"
  | "agent_denied"
  /** The tool changes something in the service, or may: mini-apps only read. */
  | "local_app.read_only"
  | "sensitive_tool_refused"
  | "secret_refused"
  | "unknown_method"
  | "upstream_error";

export type LocalAppRpcResult =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: LocalAppRpcErrorCode; message: string } };
