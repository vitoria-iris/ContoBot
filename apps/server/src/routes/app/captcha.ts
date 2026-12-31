import { getCaptchaSettings, setCaptchaAgent, setCaptchaEnabled } from "@contobot/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Agents"];

const View = z
  .object({
    enabled: z.boolean().openapi({ description: "Whether chosen agents may answer captchas (off by default)." }),
    agents: z
      .array(z.object({ id: z.uuid(), name: z.string(), allowed: z.boolean() }))
      .openapi({ description: "The agents you may choose, and whether each is chosen." }),
    history: z
      .array(
        z.object({
          id: z.uuid(),
          agentId: z.uuid(),
          agentName: z.string(),
          site: z.string().openapi({ description: "The site's host name alone." }),
          result: z.enum(["open", "passed", "person", "refused", "stopped"]),
          at: z.string(),
        }),
      )
      .openapi({ description: "The latest first. Never a picture, an answer or a whole address." }),
  })
  .openapi("CaptchaSettings");

/** Agents that may answer captchas (docs/adr/doug-0252-agents-answer-captchas.md): owners and administrators only. */
export function captchaRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/captcha",
      tags,
      security,
      summary: "Which agents may answer captchas, and what happened",
      description: "Owners and administrators (`administrator`).",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => c.json(await getCaptchaSettings(deps.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/captcha",
      tags,
      security,
      summary: "Turn answering captchas on or off",
      description:
        "Owners and administrators (`administrator`). On, no agent answers any until it is chosen. Off takes effect at once, on what is under way too. Recorded in the audit log.",
      request: { params: OrgParams, body: body(z.object({ enabled: z.boolean() })) },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await setCaptchaEnabled(deps.db, c.get("user").id, orgId, c.req.valid("json").enabled), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/captcha/agents/{agentId}",
      tags,
      security,
      summary: "Let an agent answer captchas, or take it back",
      description:
        "Owners and administrators (`administrator`), on an agent they manage. The first captcha on each site still asks a person. Taken back, the sites approved for it are forgotten. Recorded in the audit log.",
      request: {
        params: OrgParams.extend({ agentId: z.uuid() }),
        body: body(z.object({ allowed: z.boolean() })),
      },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await setCaptchaAgent(deps.db, c.get("user").id, orgId, agentId, c.req.valid("json").allowed), 200);
    },
  );

  return app;
}
