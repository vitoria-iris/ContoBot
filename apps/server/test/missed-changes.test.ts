import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHttpApi } from "@contobot/client/api/http-client";
import { schema } from "@contobot/db";
import { insertMessage } from "@contobot/engine";
import type { Message, MessageChanges } from "../../../packages/client/src/api/types";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer();
});
afterEach(() => t.close());

test("the read of what is new says what an edit changed a moment ago: the new version, and the one that left", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const { user } = (await (await owner("/api/app/me")).json()) as { user: { id: string } };
  const from = Date.now() - 3_600_000;
  for (let i = 0; i < 30; i++) {
    const author = { type: "person" as const, userId: user.id };
    const createdAt = new Date(from + i * 100_000);
    await insertMessage(t.db, { orgId, channelId, author, body: `Linha ${i}`, createdAt });
  }

  const api = createHttpApi({
    fetch: (url, init) => {
      const { pathname, search } = new URL(String(url), "http://localhost");
      const { method, body, headers } = init ?? {};
      return owner(pathname + search, { method, body, headers: Object.fromEntries(new Headers(headers)) });
    },
  });
  const post = (body: string) => api.chat.post(orgId, channelId, { body });
  const edit = async (messageId: string, body: string) => {
    const res = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages/${messageId}/edit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as Message;
  };

  const old = await post("Antes");
  const now = await edit(old.id, "Depois");

  const changed: MessageChanges[] = [];
  await api.chat.messages(orgId, channelId, { limit: 1, onChanges: (c) => changed.push(c) });
  expect(changed.map((c) => [c.messages.map((m) => m.id), c.gone])).toEqual([[[now.id], [old.id]]]);
  // Older than any gap an app calls short: nothing is said of it.
  await t.db.update(schema.messageVersions).set({ createdAt: new Date(Date.now() - 180_000) });
  await api.chat.messages(orgId, channelId, { limit: 1, onChanges: (c) => changed.push(c) });
  expect(changed[1]).toEqual({ messages: [], gone: [] });
}, 30_000);
