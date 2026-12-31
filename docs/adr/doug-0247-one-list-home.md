# doug-0247: The phone opens on one list, and an iPad shows two panes

Status: accepted. This instance's own. 2026-12-30. Replaces doug-0070's item 1 (the system's tab bar) and the parts of
doug-0014, doug-0016 and doug-0045 about where Início and Conversas stand on the phone. The rest of them stays.

## Context

The phone had five tabs (Início, Conversas, Gestão, Revisão, Ferramentas) and two of them, Início and Conversas, listed
the same conversations in two different shapes. The owner redrew the app on a phone with one idea taken from Grok Bot's:
the app is its list of conversations, and everything else is one press away. She approved the drawing with more room at
the sides, and asked for an iPad version of it.

## Decision

1. **The app opens on the conversations, with no tab bar.** One list: the ContoBot, what the person pinned, then the
   latest message first. On top, three round buttons: the person's face, the search, and "+", which starts a
   conversation, an agent, a folder or a group and holds the list's order.
2. **What waits on the person is the page's first line** (`DecisionsBand`): how many decisions, and what the first ones
   are. It opens the same page the bell opened. With nothing waiting it isn't drawn.
3. **The workspace's folders (QGs) are chips over the list**, after Todas and Não lidas and before the sectors and the
   person's own categories. A chip shows what is in its folder and in the folders inside it.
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
