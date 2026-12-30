import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PLACES, searchTabShown } from "../../src/features/shell/places";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");
const app = join(import.meta.dir, "../../app");

/**
 * Conversas from the owner's passes of 4 December 2026 (a reference, then the kit's glass): the names read first, each
 * face alone (no square behind it), a thin line between rows, and at a row's right only what the app knows.
 */
describe("a light Conversas", () => {
  test("a conversation's row: a 56 face, the name at 18, one quiet line at 15, a thin line between rows", () => {
    const row = src("ui/ListRow.tsx");
    expect(row).toContain("export const COMPACT_AVATAR = 56;");
    expect(row).toContain("const CONVO_NAME = { fontSize: 18, lineHeight: 23 } as const;");
    expect(row).toContain("export const CONVO_PREVIEW: TextStyle = { fontSize: 15, lineHeight: 20 };");
    // The line starts at the words' edge, never under the face.
    expect(row).toContain("compactDivider: { left: COMPACT_SIDE + COMPACT_AVATAR + COMPACT_GAP }");
    // The preview one line, the same tone read or unread; the name wraps rather than ending in "…".
    expect(row).toContain("numberOfLines={compact ? 1 : subLines}");
    expect(row).toContain("numberOfLines={compact ? 2 : titleLines}");
    // At the largest text size the row's words grow at most twice ("Café…" before).
    expect(row).toContain("export const CONVO_MAX_SCALE = 2;");
    // Every row of a list but its first has the line, the first after the pinned ones too.
    const chats = src("features/chats/ChatsScreen.tsx");
    expect(chats).toContain("rowOf(r, true, pinned, i > 0)");
    expect(src("features/chats/ConversationRowView.tsx")).toContain("divider={divider}");
  });

  test("a conversation's face stands alone, no square behind it; the bar of its work takes the agent's own color", () => {
    const face = src("features/chats/RowFace.tsx");
    expect(face).toMatch(/size=\{COMPACT_AVATAR\}\s+framed=\{false\}/);
    expect(face).not.toMatch(/glassLook|backgroundColor|#0E0F0D/);
    // Its presence badge on its corner (rule 40), none while the unread count sits there; a group's two faces have none.
    expect(face).toMatch(/live=\{live\}\s+presence=\{presence\}\s+\/>/);
    expect(src("features/chats/ConversationRowView.tsx")).toContain("presence={!badgeOnAvatar}");
    // As `#RRGGBB`: an agent's `color` names a sky.
    expect(src("features/chats/ConversationRowView.tsx")).toContain("color={botColor(agentLook(");
  });

  test('the title never ends in "…" nor breaks inside a word', () => {
    const tab = src("features/shell/TabScreen.tsx");
    expect(tab).toContain("const TITLE_MAX_SCALE = 2;");
    expect(tab).toContain("maxFontSizeMultiplier={TITLE_MAX_SCALE}");
    // Beside the search while it fits, else the search takes a row of its own under the title.
    expect(tab).toContain("const stacked = actions !== null && rowWidth > 0 && titleWidth > 0 && titleWidth > room;");
    // Where the tab bar has no round search, Conversas' field has a row of its own under the large title.
    expect(tab).toContain("{underSearch ? <SearchUnderTitle find={underSearch.find} /> : null}");
  });

  test("the top: one line, the workspace's own logo and name, nothing else beside it", () => {
    const tab = src("features/shell/TabScreen.tsx");
    expect(tab).toContain("{org?.logo ? <OrgAvatar logo={org.logo} size={LOGO} /> : <ContoLogo size={LOGO} />}");
    // What waits, the plans and the person each have one place: Pendências and Mais.
    for (const gone of ["NoticesButton", "HeaderUsageRing", "roundFace"]) expect(tab).not.toContain(gone);
    // The same top on every phone: no search button up there to squeeze the workspace's name.
    expect(tab).not.toContain('icon="search" label={t("mobile.vidro.search")} onPress={onSearch}');
    // The launch's walk lands on the same logo.
    expect(src("features/launch/LaunchSplash.tsx")).toContain("const HEADER_LOGO = TAB_LOGO;");
    // A large page searches from the tab bar's round search, else from its own field under the title.
    expect(tab).toContain("const underSearch = large && search && !noSearch ? search : null;");
    expect(src("features/chats/ChatsScreen.tsx")).toMatch(/\n {6}large\n/);
  });

  test("what waits is a tab of its own, and four places keep the round search", () => {
    expect(PLACES.map((p) => p.place)).toEqual(["chats", "agents", "pending", "more"]);
    expect(existsSync(join(app, "(app)/(tabs)/activity/index.tsx"))).toBe(true);
    // One route for one address: never the pushed page and the tab both.
    expect(existsSync(join(app, "(app)/activity.tsx"))).toBe(false);
    expect(searchTabShown(true, PLACES.length)).toBe(true);
    expect(searchTabShown(false, PLACES.length)).toBe(false);
  });

  test('categories: the kit\'s chips from the first day, so the "+" that makes one is in sight', () => {
    const chats = src("features/chats/ChatsScreen.tsx");
    expect(chats).toContain("const ready = !org?.deletion && !failed && !empty && !list.loading;");
    expect(chats).toContain("const chips = ready ? (");
    expect(chats).not.toContain("labMenus.folders.length > 0 &&");
    // No "Nova categoria" left at the list's end, where nobody found it.
    expect(chats).not.toContain('label={t("lab.folders.new")} onPress={labMenus.newFolder}');
    const menus = src("features/chats/lab-menus.tsx");
    expect(menus).toContain("router.push(categoryHref({ key }))");
    expect(menus).toContain("router.push(categoryHref({ id: folder.id }))");
    // The category's screen offers exactly the list's conversations (one source for both).
    expect(src("features/chats/CategoryEditScreen.tsx")).toContain("useLabSource()");
    expect(chats).toContain("useLabSource()");
  });

  test("the daily strip and mini widgets let the top-left green glow read subtly without BlurView or boxShadow", () => {
    const strip = src("features/chats/TodayStrip.tsx");
    expect(strip).toContain("headerCarbonLook(scheme)");
    expect(strip).toContain("carbon.dailyCardFill");
    expect(strip).not.toContain("BlurView");
    expect(strip).not.toContain("boxShadow");

    const widgets = src("features/home/WidgetBodies.tsx");
    expect(widgets).toContain("headerCarbonLook(scheme).miniCardFill");
    expect(widgets).not.toContain("BlurView");
    expect(widgets).not.toContain("boxShadow");
  });
});
