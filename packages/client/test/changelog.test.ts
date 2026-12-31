import { describe, expect, test } from "bun:test";
import { STRINGS } from "@contobot/i18n";
import {
  HIGHLIGHTS,
  highlightsOf,
  laterSeen,
  type NewsRelease,
  newsFor,
  RELEASES,
  releaseDay,
  releasesFor,
} from "../src/lib/changelog";

// Novidades are written for people (docs/adr/doug-0166-novidades.md): never commit words, numbers, hashes or the names
// of the projects ContoBot comes from.
const MACHINE_WORDS =
  /#\d+|\b[0-9a-f]{7,40}\b|\b(feat|fix|chore|refactor|test)(\(|:)|\b(commit|PR|API|MCP|DougBot|Doug)\b|agentes\.chat|;|—/;

type Words = Record<string, { title: string; body: string }>;
const changes = RELEASES.flatMap((r) => [...r.changes]);

describe("the versions", () => {
  test("newest first, each named by its day", () => {
    const versions = RELEASES.map((r) => r.version as string);
    expect(versions).toEqual([...new Set(versions)].sort().reverse());
    for (const r of RELEASES) expect(r.version.replace(/-\d+$/, "")).toBe(r.date.replaceAll("-", "."));
    expect(new Set(changes.map((c) => c.id)).size).toBe(changes.length);
  });

  test("every change is told in every language, short and in people's words", () => {
    for (const [code, strings] of Object.entries(STRINGS)) {
      const words = (strings as unknown as { news: { changes: Words } }).news.changes;
      expect(Object.keys(words).sort()).toEqual(changes.map((c) => c.id as string).sort());
      for (const [id, { title, body }] of Object.entries(words)) {
        const at = `${code} ${id}`;
        expect({ at, title: title.length > 0 && title.length <= 48 }).toEqual({ at, title: true });
        expect({ at, body: body.length > 0 && body.length <= 90 }).toEqual({ at, body: true });
        expect({ at, machine: `${title}\n${body}`.match(MACHINE_WORDS)?.[0] }).toEqual({ at, machine: undefined });
      }
    }
  });

  test("each place is told only what it has", () => {
    const ids = (place: "web" | "phone") => releasesFor(place).flatMap((r) => r.changes.map((c) => c.id as string));
    expect(ids("web")).toContain("quickSearch");
    expect(ids("web")).not.toContain("oneList");
    expect(ids("phone")).toContain("oneList");
    expect(ids("phone")).not.toContain("macSidebar");
    const [first] = releasesFor("web");
    if (!first) throw new Error("no version");
    const only = { ...first, changes: first.changes.filter((c) => c.only === "web") } as NewsRelease;
    expect(releasesFor("phone", [only])).toEqual([]);
  });

  test("the window shows the first few, fixes only when there is nothing else", () => {
    for (const r of releasesFor("web")) {
      expect(highlightsOf(r).length).toBeLessThanOrEqual(HIGHLIGHTS);
      expect(highlightsOf(r).some((c) => c.kind === "fixed")).toBe(false);
    }
    const [first] = releasesFor("web");
    if (!first) throw new Error("no version");
    const fixes = { ...first, changes: first.changes.filter((c) => c.kind === "fixed") };
    expect(highlightsOf(fixes)).toEqual(fixes.changes);
  });
});

describe("what a person hasn't seen", () => {
  const releases = [
    { version: "2027.01.10-2", date: "2027-01-10" },
    { version: "2027.01.10", date: "2027-01-10" },
    { version: "2027.01.02", date: "2027-01-02" },
  ];

  test("counts the versions after the last one seen, then nothing", () => {
    const joinedAt = "2026-12-01T10:00:00.000Z";
    expect(newsFor(releases, { seen: null, joinedAt })).toEqual({ unseen: 3, opens: true });
    expect(newsFor(releases, { seen: "2027.01.02", joinedAt })).toEqual({ unseen: 2, opens: true });
    expect(newsFor(releases, { seen: "2027.01.10", joinedAt })).toEqual({ unseen: 1, opens: true });
    expect(newsFor(releases, { seen: "2027.01.10-2", joinedAt })).toEqual({ unseen: 0, opens: false });
    // Another device already runs a newer app than this one.
    expect(newsFor(releases, { seen: "2027.02.01", joinedAt })).toEqual({ unseen: 0, opens: false });
    // What a browser kept from when each change had its own mark: these versions came after it.
    expect(newsFor(releases, { seen: "2026-12-09-team-sectors", joinedAt }).unseen).toBe(3);
  });

  test("someone who just arrived is never met by it, only by what comes out after", () => {
    expect(newsFor(releases, { seen: null, joinedAt: "2027-01-10T09:00:00.000Z" })).toEqual({
      unseen: 0,
      opens: false,
    });
    expect(newsFor(releases, { seen: null, joinedAt: "2027-01-05T09:00:00.000Z" })).toEqual({ unseen: 2, opens: true });
  });

  test("a server that doesn't say when they joined: the count shows, nothing opens by itself", () => {
    expect(newsFor(releases, { seen: null })).toEqual({ unseen: 3, opens: false });
  });

  test("seen on any device or workspace counts", () => {
    expect(laterSeen(null, undefined)).toBeNull();
    expect(laterSeen("2027.01.02", null, "2027.01.10", undefined)).toBe("2027.01.10");
  });
});

test("a version's day in the reader's language", () => {
  expect(releaseDay("2026-12-30", "pt-BR")).toBe("30 de dezembro de 2026");
  expect(releaseDay("2026-12-30", "en")).toBe("December 30, 2026");
});
