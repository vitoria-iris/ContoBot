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

## Addendum, 2026-12-31: the edges of the window and a clean conversation

The owner opened the site in Safari and from her iPhone's home screen. In Safari the page read as a white box between two
gray blocks (the clock and address above, the toolbar below). From the home screen, iOS 26 blurred the top 40 points,
over her face, the search and "+". And a conversation with an agent was too full.

1. **One ground.** On a phone `<html>`, `<body>`, `.shell` and the page are one colour (`--edge`), and the page has no
   frame. Safari 26 ignores `theme-color` and paints its bars from `<body>`.
2. **The conversations and the menu scroll the document**, not a box in it, so they go on under Safari's toolbar. A
   conversation keeps its own scroller, since its composer stands at the bottom.
3. **A fixed, solid strip at the top of the installed app** (`.edge-top` in `index.html`, only with
   `navigator.standalone`). iOS drops its blur where a fixed box at the edge is over 10 points tall, 90% wide and opaque
   with no `backdrop-filter`, and takes its colour instead. The status bar style stays `default`. The strip is drawn again
   when the theme changes, since iOS keeps the colour it read.
4. **A conversation on a phone** has in its header the way back, who it is with and one "···" (new session, earlier
   sessions, calls, search, details; the approvals shield stays where it is offered). No session tabs. A DM shows no face
   beside each message, the bubbles are flat, an approval is a line around white, scheduling is in the composer's "+",
   and the request docked over the composer waits until its card leaves the view.
5. **The phone app** follows: the new session goes into "···", and the pencil under the last message into the message's
   menu (it was there too), leaving only the arrows of a message with versions.

Not checked on a device: iOS's blur and Safari's bars don't exist in the browser used here. The rules in 1 and 3 come from
public reports of the WebKit code and of people who measured it.
