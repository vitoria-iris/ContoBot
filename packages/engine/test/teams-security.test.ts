import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { isAllowedTeamsServiceUrl, resetTeamsJwksCache, validateTeamsTenant, verifyTeamsBotJwt } from "../src";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "teams-key-1" };

function signTestJwt(
  payload: Record<string, unknown>,
  headerOverrides: Record<string, unknown> = {},
  key = privateKey,
): string {
  const header = { alg: "RS256", typ: "JWT", kid: "teams-key-1", ...headerOverrides };
  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = sign("RSA-SHA256", Buffer.from(`${h}.${p}`), key).toString("base64url");
  return `${h}.${p}.${sig}`;
}

const VALID_SERVICE_URL = "https://smba.trafficmanager.net/amer/";
const APP_ID = "11111111-2222-3333-4444-555555555555";
const TENANT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

describe("Microsoft Teams Bot Framework JWT signature & tenant validation", () => {
  test("accepts a validly signed RS256 Bot Framework JWT with matching audience and serviceUrl", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signTestJwt({
      iss: "https://api.botframework.com",
      aud: APP_ID,
      exp: now + 600,
      nbf: now - 30,
      serviceurl: VALID_SERVICE_URL,
    });
    const res = await verifyTeamsBotJwt(`Bearer ${token}`, APP_ID, VALID_SERVICE_URL, { jwks: [jwk] });
    expect(res).toEqual({ valid: true });
  });

  test("rejects tampered signature, wrong audience, expired token, untrusted issuer, and non-RS256 alg", async () => {
    const now = Math.floor(Date.now() / 1000);
    const valid = signTestJwt({
      iss: "https://api.botframework.com",
      aud: APP_ID,
      exp: now + 600,
      serviceurl: VALID_SERVICE_URL,
    });

    // Tampered payload
    const [h, , s] = valid.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        iss: "https://api.botframework.com",
        aud: "other-app",
        exp: now + 600,
        serviceurl: VALID_SERVICE_URL,
      }),
    ).toString("base64url");
    expect(
      await verifyTeamsBotJwt(`Bearer ${h}.${tamperedPayload}.${s}`, "other-app", VALID_SERVICE_URL, { jwks: [jwk] }),
    ).toEqual({ valid: false, reason: "invalid_signature" });

    // Wrong audience
    expect(
      await verifyTeamsBotJwt(`Bearer ${valid}`, "99999999-9999-9999-9999-999999999999", VALID_SERVICE_URL, {
        jwks: [jwk],
      }),
    ).toEqual({ valid: false, reason: "audience_mismatch" });

    // Expired token
    const expired = signTestJwt({
      iss: "https://api.botframework.com",
      aud: APP_ID,
      exp: now - 300,
    });
    expect(await verifyTeamsBotJwt(`Bearer ${expired}`, APP_ID, VALID_SERVICE_URL, { jwks: [jwk] })).toEqual({
      valid: false,
      reason: "token_expired",
    });

    // Untrusted issuer
    const badIss = signTestJwt({
      iss: "https://evil.example.com",
      aud: APP_ID,
      exp: now + 600,
    });
    expect(await verifyTeamsBotJwt(`Bearer ${badIss}`, APP_ID, VALID_SERVICE_URL, { jwks: [jwk] })).toEqual({
      valid: false,
      reason: "untrusted_issuer",
    });

    // HS256 / alg downgrade attempt
    const hsAlg = signTestJwt({ iss: "https://api.botframework.com", aud: APP_ID, exp: now + 600 }, { alg: "HS256" });
    expect(await verifyTeamsBotJwt(`Bearer ${hsAlg}`, APP_ID, VALID_SERVICE_URL, { jwks: [jwk] })).toEqual({
      valid: false,
      reason: "unsupported_alg_or_kid",
    });
  });

  test("blocks spoofed or non-HTTPS serviceUrl (SSRF protection) and serviceurl claim mismatch", async () => {
    expect(isAllowedTeamsServiceUrl("https://smba.trafficmanager.net/amer/")).toBe(true);
    expect(isAllowedTeamsServiceUrl("https://directline.botframework.com/")).toBe(true);
    expect(isAllowedTeamsServiceUrl("http://smba.trafficmanager.net/amer/")).toBe(false);
    expect(isAllowedTeamsServiceUrl("https://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedTeamsServiceUrl("https://evil.example.com/botframework.com")).toBe(false);
    // Anyone can register a name there.
    expect(isAllowedTeamsServiceUrl("https://evil.trafficmanager.net/amer/")).toBe(false);

    const now = Math.floor(Date.now() / 1000);
    const token = signTestJwt({
      iss: "https://api.botframework.com",
      aud: APP_ID,
      exp: now + 600,
      serviceurl: "https://smba.trafficmanager.net/emea/",
    });
    expect(await verifyTeamsBotJwt(`Bearer ${token}`, APP_ID, VALID_SERVICE_URL, { jwks: [jwk] })).toEqual({
      valid: false,
      reason: "service_url_mismatch",
    });
    expect(
      await verifyTeamsBotJwt(`Bearer ${token}`, APP_ID, "https://attacker.example.com/", { jwks: [jwk] }),
    ).toEqual({ valid: false, reason: "invalid_service_url" });
  });

  test("refuses a token that names no serviceUrl, and a key Microsoft doesn't endorse for Teams", async () => {
    const exp = Math.floor(Date.now() / 1000) + 600;
    const bare = signTestJwt({ iss: "https://api.botframework.com", aud: APP_ID, exp });
    expect(await verifyTeamsBotJwt(`Bearer ${bare}`, APP_ID, VALID_SERVICE_URL, { jwks: [jwk] })).toEqual({
      valid: false,
      reason: "service_url_mismatch",
    });
    const token = signTestJwt({ iss: "https://api.botframework.com", aud: APP_ID, exp, serviceurl: VALID_SERVICE_URL });
    const check = (endorsements: string[]) =>
      verifyTeamsBotJwt(`Bearer ${token}`, APP_ID, VALID_SERVICE_URL, { jwks: [{ ...jwk, endorsements }] });
    expect(await check(["webchat"])).toEqual({ valid: false, reason: "key_not_endorsed" });
    expect(await check(["webchat", "msteams"])).toEqual({ valid: true });
  });

  test("fetches and refreshes JWKS via OpenID discovery when kid rotates", async () => {
    resetTeamsJwksCache();
    let jwksCalls = 0;
    const fakeFetch = (async (url: string | URL) => {
      const target = String(url);
      if (target.includes("openidconfiguration")) {
        return new Response(JSON.stringify({ jwks_uri: "https://login.botframework.com/v1/.well-known/keys" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      jwksCalls++;
      return new Response(JSON.stringify({ keys: jwksCalls === 1 ? [] : [jwk] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const now = Math.floor(Date.now() / 1000);
    const token = signTestJwt({
      iss: "https://api.botframework.com",
      aud: APP_ID,
      exp: now + 600,
      serviceurl: VALID_SERVICE_URL,
    });
    const res = await verifyTeamsBotJwt(`Bearer ${token}`, APP_ID, VALID_SERVICE_URL, { http: fakeFetch });
    expect(res).toEqual({ valid: true });
    expect(jwksCalls).toBe(2);
    resetTeamsJwksCache();
  });

  test("validates Microsoft 365 organization tenant strictly and rejects cross-tenant, missing, or conflicting IDs", () => {
    expect(validateTeamsTenant({ type: "message", channelData: { tenant: { id: TENANT_ID } } }, TENANT_ID)).toEqual({
      ok: true,
      tenantId: TENANT_ID,
    });

    expect(
      validateTeamsTenant({ type: "message", conversation: { tenantId: TENANT_ID.toUpperCase() } }, TENANT_ID),
    ).toEqual({ ok: true, tenantId: TENANT_ID.toUpperCase() });

    // Cross-tenant attempt
    expect(
      validateTeamsTenant({ type: "message", channelData: { tenant: { id: "other-tenant-id" } } }, TENANT_ID),
    ).toEqual({ ok: false, tenantId: "other-tenant-id", reason: "tenant_mismatch" });

    // Missing tenant
    expect(validateTeamsTenant({ type: "message" }, TENANT_ID)).toEqual({
      ok: false,
      tenantId: null,
      reason: "missing_tenant_id",
    });

    // Conflicting tenant between channelData and conversation
    expect(
      validateTeamsTenant(
        {
          type: "message",
          channelData: { tenant: { id: TENANT_ID } },
          conversation: { tenantId: "different-tenant" },
        },
        TENANT_ID,
      ),
    ).toEqual({ ok: false, tenantId: null, reason: "conflicting_tenant_ids" });
  });
});
