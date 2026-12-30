# doug-0249: A content policy browsers only report on

Status: accepted, 30 December 2026. This instance's own. Builds on ADR 0019 (isolated pages), doug-0078 (the browser extension) and doug-0150 (YouTube cards).

## Context

The app's pages leave with a `Content-Security-Policy` that says who may frame them, what they may frame and their base address. It says nothing of scripts, connections, pictures, fonts or media. Saying it all at once could break what nobody remembered: people install this server at other domains, over plain HTTP, with their own storage and with add-ons in their browsers.

## Decision

1. **Report first, block later.** The app's own pages also carry `Content-Security-Policy-Report-Only` (`apps/server/src/http/content-policy.ts`). It blocks nothing. The policy that blocks is unchanged. An answer of the API and a page that brings its own policy don't get it.
2. **The policy** is `'self'` for everything, and only what the code is known to need beyond it:
   - scripts: the hash of each inline script of the build's pages, read from the build when the server starts serving; the bot check; `blob:` for the microphone's worklet in a call;
   - styles: `'unsafe-inline'`, since the app sets styles on elements;
   - pictures: `data:`, `blob:` and `https:`, since a site's icon comes from the site;
   - fonts `data:`; media `data:` and `blob:`;
   - connections: the socket by name, and `BILLING_URL` when there is one;
   - frames: the list that already blocks; plug-ins: none.
3. **Nothing private in the header.** Anyone can read it on the sign-in page: no storage address, no other address of the server (`EXTRA_TRUSTED_ORIGINS`), nothing of a workspace.
4. **`object-src 'none'` is reported too, not blocking yet.** The app shows PDFs in a frame, and a browser may draw them as a plug-in. Current Chromium draws them with it on. Safari and Firefox were not tried.
5. **What is kept of a report** (`apps/server/src/content-reports.ts`): the directive, from a fixed list; the origin, cut down to its scheme, registered domain and port; and how many. An address with no domain is not named, nor is a browser's add-on. Page, path, query, code sample and sender are never kept. No table: counts live in memory and go to the log, one line an hour (`content policy reports`) and one when the server stops. More than 100 different lines count together.
6. **The address is public** (`POST /api/content-reports`), since the sign-in page reports too: 16 KB a report, 60 a minute from one address and 1200 a minute in all. Anyone can make reports up, so a count is a hint to look, never a fact.
7. **Isolated frames inherit the page's policy.** A page an agent wrote (`blob:`, `data:`, `srcdoc`) reports its own inline code under it. Those reports are not counted, except `object-src`: the frame's own policy already keeps it off the network, and they would hide the app's.
8. **`CONTENT_POLICY_REPORTS=off`** turns it all off at the next start: no header, and reports from pages still open are answered and ignored.

## Before it blocks

- Agents' pages, live blocks and mini-apps run inline code in frames that inherit `script-src`. Blocking as it is would stop them. They have to come from an address of this server with a policy of their own first.
- `human-check.html`, the phone app's bot check, has an `onerror` attribute, which a hash doesn't cover.
- A voice message kept in a bucket is played from the bucket's address. It has to pass through the server, as other files do, or that address would have to be in a public header.
- PDFs in Safari and Firefox.
- What a proxy in front adds to the page (Cloudflare can add scripts) shows only in production.

## Consequences

- `report-uri` alone is used. `report-to` replaces it in browsers that know it, and those only report over HTTPS, so installs without it would go silent.
- The log says what and how many, not on which screen. Finding the screen takes a browser's console.
