# doug-0247: The phone opens on one list, and an iPad shows two panes

Status: accepted. This instance's own. 2026-12-30. Replaces doug-0070's item 1 (the system's tab bar) and the parts of
doug-0014, doug-0016 and doug-0045 about where Início and Conversas stand on the phone. The rest of them stays.

## Context

The phone had five tabs (Início, Conversas, Gestão, Revisão, Ferramentas) and two of them, Início and Conversas, listed
the same conversations in two different shapes. The owner redrew the app on a phone with one idea taken from Grok Bot's:
the app is its list of conversations, and everything else is one press away. She approved the drawing with more room at
the sides, and asked for an iPad version of it.

## Decision

1. **The app opens on the conversations, with no tab bar.** One list, the latest message first, under the
   pinned and the folders (item 3 and the addendum). On top, three round buttons: the person's face, the search, and "+", which starts a
   conversation, an agent, a folder or a group and holds the list's order.
2. **What waits on the person is the page's first line** (`DecisionsBand`): how many decisions, and what the first ones
   are. It opens the same page the bell opened. With nothing waiting it isn't drawn.
3. **Chips over the list**: Todas, Não lidas, then the sectors and the person's own categories. (The workspace's folders
   were chips too, for a day: see the addendum.)
4. **The face opens a menu** with everything else: the workspace, Resumo, Gestão, Revisão, Ferramentas, Notificações,
   the tools asked for most, the plan's limits and the settings. Resumo is the old Início, whole. Nothing was removed.
   Each of these is a pushed screen with its way back, and the routes links already open (`/portal`, `/reviews`,
   `/tools`, `/you`, `/chats`) keep working.
5. **24 at the sides** on the conversations and the menu (`PLACE_X`), and rows that stand apart by air, not by lines.
6. **My message is petrol with white words** on the light page (`ownMessage`). In dark it stays as it was.
7. **From 744 points of width, two panes** (`src/ui/pane.tsx`): the list stays on the left and every screen is pushed on
   the right. It goes by the window, never by the device, so an iPad's Slide Over is a phone, and an Android tablet or
   an unfolded phone gets the two panes. Opening another conversation from the list takes the open one's place.

## Consequences

- A screen that lays itself out by the window's width reads `usePaneDimensions`, never `useWindowDimensions`, or it
  draws itself as wide as both panes. Full-screen modals and sheets still read the window.
- `supportsTablet` is on. The App Store doesn't let an app that shipped for the iPad drop it later, and asks for iPad
  screenshots.
- It changes the native build (the device family), so it needs a new build and not only an update over the air.
- iOS 26's own tab bar behaviors (minimize on scroll, the round search) are gone with the bar.
- Not checked on a device here: the screens were photographed on the web harness at 390, 820 and 1180 points.

## Addendum, 2026-12-31: the pinned and the folder tree are back on the first page

The owner missed both at once: a folder as a chip hides what is in it, and a pinned bot among the rows isn't at hand.
The order on the page is now:

1. what waits on the person (`DecisionsBand`);
2. **the pinned as large faces** (`FavoritesStrip`): the ContoBot, then the person's pins in their own order, with what is
   unread. They stay whatever chip is on. A long press opens the row's menu, where they are moved and unpinned;
3. the chips: Todas, Não lidas, the sectors and the categories;
4. on Todas, **the workspace's folders as a tree**: each opens and closes, holds the folders inside it, and while closed
   shows its unread count. Whether one is open is remembered on the device;
5. on Todas, every other conversation by its last message. What is in the strip or in a folder isn't listed again; a
   pinned conversation that is in a folder is in both, as in the web's sidebar.

The other chips list their conversations as before, the pinned and the foldered too.
