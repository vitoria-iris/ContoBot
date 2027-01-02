import { createPublicKey, verify } from "node:crypto";
import type { BotFrameworkActivity } from "./types";

const BOT_FRAMEWORK_OPENID_URL = "https://login.botframework.com/v1/.well-known/openidconfiguration";
const JWKS_TTL_MS = 5 * 60_000;
const CLOCK_SKEW_SEC = 120;

/** A forged token naming an unknown key asks Microsoft for its keys again at most this often. */
const JWKS_REFETCH_MS = 30_000;

/** The Bot Connector's own issuer, the only one that calls a bot. */
const ISSUER = "https://api.botframework.com";

/**
 * Where a bot's answers may go (blocks SSRF via a spoofed serviceUrl). Teams' own host by its full name: anyone can
 * register another name under trafficmanager.net.
 */
const TEAMS_SERVICE_HOST = "smba.trafficmanager.net";
const ALLOWED_SERVICE_HOSTS = [".botframework.com", ".botframework.azure.us"];

type JwkKey = Record<string, unknown> & { kid?: string; endorsements?: unknown };
let cachedJwks: { fetchedAt: number; keys: JwkKey[] } | null = null;
let refetchedAt = 0;

/** Clears cached Bot Framework JWKS keys (for tests). */
export function resetTeamsJwksCache() {
  cachedJwks = null;
  refetchedAt = 0;
}

/** Validates that `serviceUrl` is an HTTPS Microsoft Bot Framework / Teams service URL. */
export function isAllowedTeamsServiceUrl(serviceUrl: string | undefined): boolean {
  if (!serviceUrl) return false;
  let parsed: URL;
  try {
    parsed = new URL(serviceUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === TEAMS_SERVICE_HOST) return true;
  return ALLOWED_SERVICE_HOSTS.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

/** Normalizes a serviceUrl by stripping trailing slashes for exact comparison. */
export function normalizeServiceUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

async function fetchBotFrameworkJwks(http: typeof fetch, force = false): Promise<JwkKey[]> {
  if (!force && cachedJwks && Date.now() - cachedJwks.fetchedAt < JWKS_TTL_MS) {
    return cachedJwks.keys;
  }
  const openIdRes = await http(BOT_FRAMEWORK_OPENID_URL, { signal: AbortSignal.timeout(10_000) });
  if (!openIdRes.ok) throw new Error(`Bot Framework OpenID metadata HTTP ${openIdRes.status}`);
  const metadata = (await openIdRes.json()) as { jwks_uri?: string };
  if (!metadata.jwks_uri?.startsWith("https://")) {
    throw new Error("Bot Framework OpenID metadata missing valid jwks_uri");
  }
  const jwksRes = await http(metadata.jwks_uri, { signal: AbortSignal.timeout(10_000) });
  if (!jwksRes.ok) throw new Error(`Bot Framework JWKS HTTP ${jwksRes.status}`);
  const data = (await jwksRes.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  cachedJwks = { fetchedAt: Date.now(), keys };
  return keys;
}

export interface VerifyTeamsJwtOptions {
  http?: typeof fetch;
  now?: () => Date;
  /** Optional custom JWKS list for deterministic tests without network calls. */
  jwks?: JwkKey[];
}

/**
 * Verifies a Microsoft Bot Framework RS256 Bearer JWT (`Authorization: Bearer <jwt>`).
 * Checks:
 * - RS256 algorithm and presence of `kid`
 * - Issuer is Microsoft Bot Framework
 * - Audience (`aud`) matches this specific bot's Entra App ID
 * - Expiration (`exp`) and not-before (`nbf`) within clock skew
 * - `serviceUrl` is an allowed HTTPS Microsoft Bot Framework host and is the one the token was signed for
 * - The signing key is endorsed for Teams, when Microsoft lists what it endorses
 * - Cryptographic RS256 signature against Microsoft Bot Framework JWKS (with forced refresh on key rotation)
 */
export async function verifyTeamsBotJwt(
  authHeader: string | undefined,
  expectedAudience: string,
  serviceUrl: string | undefined,
  options: VerifyTeamsJwtOptions = {},
): Promise<{ valid: boolean; reason?: string }> {
  if (!expectedAudience) return { valid: false, reason: "missing_expected_audience" };
  if (!isAllowedTeamsServiceUrl(serviceUrl)) return { valid: false, reason: "invalid_service_url" };

  const match = authHeader?.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) return { valid: false, reason: "missing_bearer_token" };

  const parts = token.split(".");
  if (parts.length !== 3) return { valid: false, reason: "malformed_jwt" };
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string;
    exp?: number;
    nbf?: number;
    serviceurl?: string;
  };
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "invalid_jwt_json" };
  }

  if (header.alg !== "RS256" || !header.kid) {
    return { valid: false, reason: "unsupported_alg_or_kid" };
  }
  if (payload.iss !== ISSUER) {
    return { valid: false, reason: "untrusted_issuer" };
  }
  if (payload.aud !== expectedAudience) {
    return { valid: false, reason: "audience_mismatch" };
  }

  const nowSec = Math.floor((options.now?.() ?? new Date()).getTime() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < nowSec - CLOCK_SKEW_SEC) {
    return { valid: false, reason: "token_expired" };
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + CLOCK_SKEW_SEC) {
    return { valid: false, reason: "token_not_yet_valid" };
  }
  if (
    typeof payload.serviceurl !== "string" ||
    normalizeServiceUrl(payload.serviceurl) !== normalizeServiceUrl(serviceUrl ?? "")
  ) {
    return { valid: false, reason: "service_url_mismatch" };
  }

  const http = options.http ?? fetch;
  let jwk: JwkKey | undefined;
  if (options.jwks) {
    jwk = options.jwks.find((k) => k.kid === header.kid);
  } else {
    let keys = await fetchBotFrameworkJwks(http).catch(() => [] as JwkKey[]);
    jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk && Date.now() - refetchedAt > JWKS_REFETCH_MS) {
      refetchedAt = Date.now();
      keys = await fetchBotFrameworkJwks(http, true).catch(() => [] as JwkKey[]);
      jwk = keys.find((k) => k.kid === header.kid);
    }
  }
  if (!jwk) return { valid: false, reason: "unknown_signing_key" };
  if (Array.isArray(jwk.endorsements) && !jwk.endorsements.includes("msteams")) {
    return { valid: false, reason: "key_not_endorsed" };
  }

  try {
    const publicKey = createPublicKey({ key: jwk as never, format: "jwk" });
    const ok = verify(
      "RSA-SHA256",
      Buffer.from(`${headerB64}.${payloadB64}`),
      publicKey,
      Buffer.from(sigB64, "base64url"),
    );
    return ok ? { valid: true } : { valid: false, reason: "invalid_signature" };
  } catch {
    return { valid: false, reason: "signature_verification_error" };
  }
}

/**
 * Extracts and validates the Microsoft 365 tenant ID from a Teams Bot Framework activity.
 * Rejects activities that lack a tenant ID, carry conflicting tenant IDs in `channelData` and `conversation`,
 * or belong to any tenant other than the workspace's connected `expectedTenantId`.
 */
export function validateTeamsTenant(
  activity: BotFrameworkActivity,
  expectedTenantId: string,
): { ok: boolean; tenantId: string | null; reason?: string } {
  const fromChannelData = activity.channelData?.tenant?.id?.trim() || null;
  const fromConversation = activity.conversation?.tenantId?.trim() || null;

  if (fromChannelData && fromConversation && fromChannelData.toLowerCase() !== fromConversation.toLowerCase()) {
    return { ok: false, tenantId: null, reason: "conflicting_tenant_ids" };
  }

  const tenantId = fromChannelData ?? fromConversation;
  if (!tenantId) {
    return { ok: false, tenantId: null, reason: "missing_tenant_id" };
  }
  if (tenantId.toLowerCase() !== expectedTenantId.trim().toLowerCase()) {
    return { ok: false, tenantId, reason: "tenant_mismatch" };
  }
  return { ok: true, tenantId };
}
