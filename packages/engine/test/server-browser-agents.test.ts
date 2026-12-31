import { afterEach, expect, test } from "bun:test";
import type { BrowserBatchCommand } from "@contobot/adapters";
import {
  createBrowserToolSource,
  grantScopes,
  navigatorTurnOf,
  type ServerBrowser,
  setAgentBrowserDomains,
} from "../src";
import { actionCommands } from "../src/browser/surface";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

test("browser surface translates drag for both element refs and coordinates", () => {
  expect(actionCommands({ kind: "drag", from: { ref: "e1" }, to: { ref: "e2" } }, () => null)).toEqual([
    { command: "drag", args: ["@e1", "@e2"], timeoutSeconds: 30 },
  ]);
  expect(actionCommands({ kind: "drag", from: { x: 10.4, y: 20.6 }, to: { x: 100, y: 200 } }, () => null)).toEqual([
    { command: "mouse", args: ["move", "10", "21"], timeoutSeconds: 30 },
    { command: "mouse", args: ["down", "left"], timeoutSeconds: 30 },
    { command: "mouse", args: ["move", "100", "200"], timeoutSeconds: 30 },
    { command: "mouse", args: ["up", "left"], timeoutSeconds: 30 },
  ]);
  expect(() => actionCommands({ kind: "drag", from: { ref: "e1" }, to: { x: 50, y: 50 } }, () => null)).toThrow();
});

test("web_task navigator accepts drag steps", () => {
  const turn = navigatorTurnOf('{"steps":[{"do":"drag","target":"e1","to":"e2"}]}');
  expect(turn).toEqual({ steps: [{ do: "drag", target: "e1", to: "e2" }] });
});

test("SERVER_BROWSER_AGENTS is opt-in: off gives no browser tools without a computer; on offers safe server browser tools and enforces allowed domains", async () => {
  f = await setup();
  await grantScopes(f.db, f.org.id, f.agent.id, [{ scope: "browser:use", connectionId: null }], f.owner.id);
  const ctx = await runContext(f);

  const calls: { key: string; orgId?: string; cmd: BrowserBatchCommand }[] = [];
  const fakeServerBrowser: ServerBrowser = {
    link(key, orgId) {
      const act = async (cmd: BrowserBatchCommand) => {
        calls.push({ key, orgId, cmd });
        if (cmd.command === "snapshot") {
          return {
            ok: true as const,
            data: {
              url: "https://allowed.example/",
              title: "Allowed",
              snapshot: '- button "Card A" [ref=e1]\n- region "Done" [ref=e2]',
            },
          };
        }
        return { ok: true as const, data: { url: "https://allowed.example/" } };
      };
      return {
        act,
        async batch(commands) {
          const out = [];
          for (const c of commands) {
            const r = await act(c);
            out.push(r);
            if (!r.ok && !c.tolerate) break;
          }
          return out;
        },
        capture: async () => null,
      };
    },
  };

  // Off by default: an agent without a connected computer gets no browser tools.
  const offSource = createBrowserToolSource({ serverBrowser: fakeServerBrowser, serverBrowserForAgents: false });
  expect(await offSource.tools(ctx)).toEqual([]);

  // On: the agent gets server-compatible tools (not upload/tabs/secrets) and runs drag + open through ServerBrowser.
  const onSource = createBrowserToolSource({ serverBrowser: fakeServerBrowser, serverBrowserForAgents: true });
  const offered = await onSource.tools(ctx);
  const names = offered.map((t) => t.name);
  expect(names).toContain("browser_do");
  expect(names).toContain("browser_open");
  expect(names).toContain("browser_close");
  expect(names).not.toContain("browser_upload");
  expect(names).not.toContain("browser_tabs");
  expect(names).not.toContain("browser_type_secret");
  expect(names).not.toContain("browser_make_password");

  // Agent allowlist is still enforced on the server browser.
  await setAgentBrowserDomains(f.db, undefined, f.owner.id, f.org.id, f.agent.id, ["allowed.example"]);
  const browserDo = offered.find((t) => t.name === "browser_do");
  expect(browserDo).toBeDefined();
  if (!browserDo) return;

  const blocked = await browserDo.execute({ steps: [{ do: "open", url: "https://other.example/" }] }, ctx);
  expect(blocked.isError).toBe(true);
  expect(calls).toEqual([]);

  const ok = await browserDo.execute(
    {
      steps: [
        { do: "open", url: "https://allowed.example/" },
        { do: "drag", target: "e1", to: "e2" },
      ],
    },
    ctx,
  );
  expect(ok.isError).toBeUndefined();
  expect(calls.some((c) => c.orgId === f?.org.id && c.cmd.command === "open")).toBe(true);
  expect(calls.some((c) => c.cmd.command === "drag" && c.cmd.args[0] === "@e1" && c.cmd.args[1] === "@e2")).toBe(true);
});
