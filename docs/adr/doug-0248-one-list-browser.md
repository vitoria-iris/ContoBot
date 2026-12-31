# doug-0248: The browser on a phone and on a tablet opens on one list

Status: accepted. This instance's own. 2026-12-30. Brings doug-0247 to the web app. Replaces the phone browser's tab bar
(doug-0045's addenda and doug-0055's phone screens); the sidebar, the rail and every page stay as they are on a computer.

## Context

The phone app opens on its list of conversations with a menu behind the person's face, and shows two panes on an iPad
(doug-0247). The web app in a phone's browser copied the app's old five tabs, name for name, and on an iPad it showed the
computer's layout with its small rail. The owner asked for the same layout in both browsers.

## Decision

1. **A phone's browser (up to 760 px) opens on the conversations.** `/home` and `/conversations` are the same list
   (`apps/web/src/components/inbox`): the band with what waits; the ContoBot and the pinned as faces; a chip per
   sector and category; the workspace's folders as a tree; then the other conversations, the latest message first
   (doug-0247's addendum of 2026-12-31). `/home?widget=<id>` still opens the widget.
2. **The menu is a page, `/menu`**, with what the tabs had, the notifications, the tools asked for most, the plan's
   limits and the settings. What was Início is Resumo, at `/today`; both addresses work at any width.
3. **Every other page has a way back and the bell on top**, as the app's pushed screens.
4. **A tablet's browser shows the list beside the page**, in the sidebar's and the rail's place.
   It is `(min-width: 761px) and (max-width: 1400px) and (pointer: coarse)`: a window worked with a finger. A computer's
   window of the same width keeps its sidebar, and so does the desktop app.
5. **The rows are the sidebar's own** (`components/lab/conversation-rows.tsx`), so both lists say the same of a
   conversation.

## Consequences

- The menu and the list follow the web app's look: my message keeps the web's mint bubble, not the app's petrol.
- An iPad mini held upright (744 px) gets the phone's layout, not two panes.
- An iPad keeps the list when a trackpad is attached only if its browser still reports a coarse pointer.
- The browser extension's side panel is a phone's width: it opens on the same list.
- Not checked on a device: photographed in Chromium at 390, 820 and 1180 px with a phone's touch.
