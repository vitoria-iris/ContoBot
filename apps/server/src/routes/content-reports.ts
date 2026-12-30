import type { Config } from "@contobot/config";
import type { OpenAPIHono } from "@hono/zod-openapi";
import {
  CONTENT_REPORTS_PATH,
  CONTENT_REPORTS_PER_IP,
  CONTENT_REPORTS_TOTAL,
  type createContentReports,
  readContentReport,
} from "../content-reports";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import type { AppDeps } from "./app/context";

/**
 * `POST /api/content-reports`: a browser's report of what the reported policy would stop. Public, since the sign-in page
 * sends them too, and out of the OpenAPI document: only browsers call it. Its size is capped by `apiBodyLimit`.
 * With the reports off it still answers, for the pages browsers kept with the header, and counts nothing.
 */
export function registerContentReports(
  api: OpenAPIHono,
  deps: {
    config: Pick<Config, "CONTENT_POLICY_REPORTS" | "TRUSTED_PROXIES">;
    adapters: Pick<AppDeps["adapters"], "rateLimiter">;
  },
  reports: ReturnType<typeof createContentReports>,
) {
  const { config, adapters } = deps;
  api.post(CONTENT_REPORTS_PATH.replace(/^\/api/, ""), async (c) => {
    if (config.CONTENT_POLICY_REPORTS === "off") return c.body(null, 204);
    // The total first: past it no new address is remembered either.
    const total = await adapters.rateLimiter.consume("content-reports", CONTENT_REPORTS_TOTAL);
    const ip = requestLimitIp(c.req.raw.headers, config.TRUSTED_PROXIES);
    if (
      !total.allowed ||
      !(await adapters.rateLimiter.consume(`content-reports:${ip}`, CONTENT_REPORTS_PER_IP)).allowed
    )
      return apiError(c, 429, "rate_limited", "Too many reports");
    const report = readContentReport(await c.req.json().catch(() => null));
    if (report === "invalid") return apiError(c, 400, "invalid_request", "Not a content policy report");
    if (report) reports.add(report);
    return c.body(null, 204);
  });
}
