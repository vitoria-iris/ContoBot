/**
 * A server that answers everything with HTTP 200 and asks for its sign-in inside MCP (the OpenAI Apps SDK's way,
 * docs/adr/doug-0240-mcp-sign-in-inside-the-tool.md): its tools declare `securitySchemes` in `tools/list`, and a
 * call it won't run answers with a challenge in `_meta["mcp/www_authenticate"]` instead of a 401.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One way a tool says it may be called (`noauth`, `oauth2`). */
export interface McpSecurityScheme {
  type: string;
  scopes?: string[];
}

/** A listed tool's `securitySchemes`, on the tool itself or mirrored in its `_meta`; nothing when it declares none. */
export function securitySchemesOf(tool: Record<string, unknown>): { securitySchemes?: McpSecurityScheme[] } {
  const meta = isRecord(tool._meta) ? tool._meta : {};
  const listed = [tool.securitySchemes, meta.securitySchemes].find((v) => Array.isArray(v)) as unknown[] | undefined;
  const securitySchemes = (listed ?? []).flatMap((scheme) => {
    if (!isRecord(scheme) || typeof scheme.type !== "string") return [];
    const scopes = Array.isArray(scheme.scopes)
      ? scheme.scopes.filter((s): s is string => typeof s === "string")
      : undefined;
    return [{ type: scheme.type, ...(scopes ? { scopes } : {}) }];
  });
  return securitySchemes.length > 0 ? { securitySchemes } : {};
}

type Declaring = { securitySchemes?: McpSecurityScheme[] };

/** Every tool says it runs signed in and no other way. A tool that declares nothing may run without. */
export const onlySignedIn = (tools: readonly Declaring[]) =>
  tools.length > 0 && tools.every((t) => t.securitySchemes?.every((s) => s.type === "oauth2") === true);

/** Some tool says it can run signed in. */
export const offersSignIn = (tools: readonly Declaring[]) =>
  tools.some((t) => t.securitySchemes?.some((s) => s.type === "oauth2") === true);

/** The challenge in a tool's result (`_meta["mcp/www_authenticate"]`, a string or a list); null when it has none. */
export function signInChallengeOf(result: unknown): string | null {
  const meta = isRecord(result) && isRecord(result._meta) ? result._meta : {};
  const said = [meta["mcp/www_authenticate"]]
    .flat()
    .filter((v): v is string => typeof v === "string" && v.trim() !== "");
  return said.length > 0 ? said.join(", ") : null;
}

/** Why a connection dialed with no credential, to a server whose tools all need one, waits for a sign-in. */
export const SIGN_IN_DECLARED = "the server's tools need a sign-in, and this connection has none";
