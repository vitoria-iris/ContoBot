import {
  answerQuestion,
  dismissQuestion,
  explainQuestion,
  getQuestion,
  MAX_MESSAGE_LENGTH,
  syncTeamsCardResolved,
} from "@contobot/engine";
import { createRoute, z } from "@hono/zod-openapi";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  OrgParams,
  requireSession,
  security,
  teamsDeps,
} from "./context";
import { ChoiceNote } from "./schemas";

const tags = ["Chat"];

const AgentQuestion = z
  .object({
    id: z.uuid(),
    agentId: z.uuid(),
    channelId: z.uuid(),
    threadId: z.uuid().nullable(),
    messageId: z.uuid().nullable(),
    text: z.string(),
    choices: z.array(z.string()).nullable(),
    choiceNotes: z.array(ChoiceNote).optional().openapi({
      description: "What some of the choices lead to, and the one recommended. The answer stays the choice's own text.",
    }),
    requestedForUserId: z
      .string()
      .nullable()
      .openapi({ description: "The one person who may answer it; null: anyone in the conversation." }),
    status: z.enum(["open", "answered"]),
    answer: z.string().nullable(),
    answeredByUserId: z.string().nullable(),
    answeredAt: z.string().nullable().openapi({ description: "When a person answered or skipped it." }),
    dismissed: z.literal(true).optional(),
    unclear: z
      .literal(true)
      .optional()
      .openapi({ description: "A person didn't understand it: the agent explains it and asks again." }),
    explainable: z.literal(true).optional().openapi({ description: "Open, and `explain` may be called on it." }),
    why: z.string().optional().openapi({ description: "Why the agent asks; only where one question is read." }),
  })
  .openapi("AgentQuestion");

const QuestionParams = OrgParams.extend({ questionId: z.uuid() });

/**
 * Questions agents ask people (`ask_user`). The run waits until someone
 * answers here or replies in the thread; after 24 hours it goes on without
 * an answer.
 */
export function questionRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/questions/{questionId}",
      tags,
      security,
      summary: "A question an agent asked",
      request: { params: QuestionParams },
      responses: { 200: json(AgentQuestion), ...errors },
    }),
    async (c) => {
      const { orgId, questionId } = c.req.valid("param");
      return c.json(await getQuestion(db, c.get("user").id, orgId, questionId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/questions/{questionId}/answer",
      tags,
      security,
      summary: "Answer an agent's question (a choice, text, or both); the agent continues",
      request: {
        params: QuestionParams,
        body: body(
          z.object({ choice: z.string().max(200).optional(), text: z.string().max(MAX_MESSAGE_LENGTH).optional() }),
        ),
      },
      responses: { 200: json(AgentQuestion), ...errors },
    }),
    async (c) => {
      const { orgId, questionId } = c.req.valid("param");
      const answered = await answerQuestion(
        { db, pubsub: adapters.pubsub },
        c.get("user").id,
        orgId,
        questionId,
        c.req.valid("json"),
      );
      await syncTeamsCardResolved(teamsDeps(deps), orgId, "question", questionId, {
        title: answered.text,
        outcome: "answered",
        words: answered.answer,
        byUserId: c.get("user").id,
      }).catch(() => {});
      return c.json(answered, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/questions/{questionId}/dismiss",
      tags,
      security,
      summary: "Skip an agent's question; the agent continues without an answer",
      request: { params: QuestionParams },
      responses: { 200: json(AgentQuestion), ...errors },
    }),
    async (c) => {
      const { orgId, questionId } = c.req.valid("param");
      const dismissed = await dismissQuestion({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, questionId);
      await syncTeamsCardResolved(teamsDeps(deps), orgId, "question", questionId, {
        title: dismissed.text,
        outcome: "skipped",
        byUserId: c.get("user").id,
      }).catch(() => {});
      return c.json(dismissed, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/questions/{questionId}/explain",
      tags,
      security,
      summary: "Say you don't understand an agent's question; it explains in simple words and asks again",
      description:
        "Closes the question with no answer: nothing is chosen, approved or skipped. Calling it again returns the same closed question.",
      request: { params: QuestionParams },
      responses: { 200: json(AgentQuestion), ...errors },
    }),
    async (c) => {
      const { orgId, questionId } = c.req.valid("param");
      return c.json(await explainQuestion({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, questionId), 200);
    },
  );

  return app;
}
