import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { notificationHref } from "../../src/features/links/logic";
import { memoryNotes } from "../../src/features/memory/notes";
import { LAB_OUT, toolTiles } from "../../src/features/shell/tools";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");
const ID = "0f3c2a4e-1111-4222-8333-944455556666";
const ID2 = "0f3c2a4e-1111-4222-8333-944455556667";

describe("the lab's shape on the phone: decisions in the conversation, fewer pages", () => {
  test("an approval's or a proposal's notice opens its conversation at the card", () => {
    const approval = { kind: "approval" as const, source: { approvalId: ID, dmId: ID2, messageId: ID } };
    expect(notificationHref(approval as never, undefined, { inConversation: true })).toBe(
      notificationHref({ kind: "mention", source: { channelId: ID2, messageId: ID } } as never),
    );
    expect(notificationHref(approval as never)).toBe(`/approval/${ID}`);
    const proposal = { kind: "proposal_waiting" as const, source: { channelId: ID2 } };
    expect(notificationHref(proposal as never, undefined, { inConversation: true })).not.toBe("/proposals");
    expect(notificationHref(proposal as never)).toBe("/proposals");
  });

  test("Mais leaves Quadros out in the lab, and adds the team's notes", () => {
    const tools = (["issues", "proposals", "kanban", "wiki", "drive"] as const).map((key) => ({
      key,
      href: `/${key}`,
      icon: "doc" as const,
    }));
    expect(toolTiles(tools, true).map((t) => t.key)).toEqual(["issues", "drive", "proposals", "wiki"]);
    expect(toolTiles(tools).map((t) => t.key)).toEqual(["issues", "drive", "proposals", "kanban", "wiki"]);
    expect([...LAB_OUT]).toEqual(["kanban"]);
    expect(src("features/shell/usePlaceTools.ts")).toContain('href: "/notes"');
    // Each thing that waits opens its conversation.
    const activity = src("features/activity/ActivityScreen.tsx");
    expect(activity).toContain("notificationHref(n, ai, { inConversation: labShape(useOrg().org) })");
  });

  test("Memória's notes: the wiki's pages and one note per agent, one search over both", () => {
    const pages = [
      { id: "1", slug: "processos", title: "Processos", folder: "", tags: [] },
      { id: "2", slug: "clientes/aurora", title: "Café Aurora", folder: "Clientes", tags: [] },
    ];
    const memories = [
      { agentId: "a1", archived: false, text: "O cliente prefere vídeos curtos" },
      { agentId: "a1", archived: true, text: "velho" },
      { agentId: "a2", archived: false, text: "Relatório toda segunda" },
    ];
    const names: Record<string, string> = { a1: "Rosa", a2: "Sony" };
    const all = memoryNotes(pages as never, memories, (id) => names[id] ?? "", "");
    expect(all.pages.map((p) => p.title)).toEqual(["Café Aurora", "Processos"]);
    expect(all.agents.map((a) => [a.name, a.count])).toEqual([
      ["Rosa", 1],
      ["Sony", 1],
    ]);
    const found = memoryNotes(pages as never, memories, (id) => names[id] ?? "", "clientes");
    expect(found.pages.map((p) => p.title)).toEqual(["Café Aurora"]);
    expect(found.agents).toEqual([]);
    expect(memoryNotes(pages as never, memories, (id) => names[id] ?? "", "segunda").agents[0]?.name).toBe("Sony");
  });
});
