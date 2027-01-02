# doug-0263: Mini-apps in the Marketplace

Status: proposed, 2027-01-02. This instance's own. Extends docs/adr/doug-0259-marketplace-panel-items.md,
docs/adr/doug-0151-marketplace-feed.md and docs/adr/doug-0133-mini-apps.md.

## Context

The Marketplace shares bots and skills. People also make mini-apps (pages an agent wrote, saved as an app), and the
operator wants to share those the same way: made in the operator's panel for every server (`all`) or for the cloud alone
(`cloud`), or sent by a customer and seen by nobody else before the operator approves them.

A mini-app is not words, it is a page with code. Three things follow. It can hold a client's real data where nobody
looking at it sees it. It runs in the browser of whoever opens it. And it is large (up to 512 KB), while servers already
installed read the whole feed at once, up to 16 MB, and know two kinds.

## Decision

One more kind, `app`, in the same catalog, tables, submissions, versions and review. No second Marketplace.

### 1. Only pages that need nothing

The first version takes only an app that uses no connected service. `uses` may hold `state` (what each person saves) and
nothing else. `checkAppPage` refuses anything more with `marketplace_app.uses_services` when it is saved in the panel,
sent, received, approved, read from a server and added. Nothing new is allowed to the page: it keeps the box of
docs/adr/doug-0133-mini-apps.md (no network, no origin of its own), and a page being looked at before it is added gets no
saved values at all. A page that saves values without having said so is listed as one that does.

### 2. A list of its own beside the feed

`GET /api/marketplace-feed/v1/feed` never names a mini-app, so what a server already installed reads is the same with and
without them. There are two new addresses, signed with the same key:

- `GET /apps`: `{format: 1, kind: "apps", issuedAt, revision, apps}`, each entry with its size and hash, without its page.
- `GET /apps/{id}`: `{format: 1, kind: "app", issuedAt, item}`, with the page. It is read when a person opens the app,
  never by the hourly read.

The bodies have no `items`, so an older reader given one by mistake answers `invalid` and keeps the catalog it has. That
was run with the code of `4c4b408587`, the version before this one. The list obeys the feed's own limit of 16 MB, which
holds thousands of entries because no page is in it. A list or a page older than the one already read is refused. A site
that has no such address (404) changes nothing on the server that asked.

An app's row is stored `unlisted`, with no link id. A server image from before this decision, rolled back over the same
database, therefore serves it nowhere.

### 3. Added as a copy

Adding makes a mini-app of the workspace with its origin (`local_apps.marketplace`) and no agent, conversation or source
file. Who adds and who sees follow the rules there are:

- **For everyone**: whoever holds `manage_agents`, as a skill for the team. Everyone in the workspace sees it.
- **Only for oneself**: whoever may save an app (`post`). Nobody else sees it, an admin included.

What is added is the version the person looked at. If it changed meanwhile the answer is 409 `marketplace_app.changed`.

**An update is chosen, never automatic.** A page is code: a version nobody here looked at would run by itself in front of
everyone. The app says "Versão nova", the person who may change it looks at it and takes it. What people saved stays, the
version before can be opened and kept, and a name given here is kept. Withdrawing an item stops new copies and leaves the
ones already added.

### 4. What leaves a workspace

Only the card and the one page its author confirmed. Never saved values, other versions, the conversation or the source
file. Sending has two steps: the card, then the page as it becomes public, its code and a warning for what looks like a
CPF, a CNPJ, an email or a phone, hidden code and comments included. The request needs `confirmedPublic: true` and the
hash of the page that was shown (`pageHash`), so what is confirmed is what goes. Keys and passwords are refused
(`marketplace.contains_secret`). A CPF and a CNPJ count only when their check digits match. The warning blocks nothing,
because a made-up number looks the same as a real one, and the reviewer gets it too.

**A person always reviews one**, even where `MARKETPLACE_FEED_REVIEW` is `auto`. Its author can take it back, waiting or
published. Removing from the workspace an app that waits takes it back as well. One already published stays published.

**A copy isn't sent again** (`marketplace_app.copy`), nor is a sample (`marketplace_app.sample`).

### 5. An item for the cloud

The rules of doug-0259 hold for the new kind: a `cloud` app is not in the feed, in `/apps` or at `/apps/{id}`, and a copy
of it can't be published (`marketplace.cloud_only`). Its text is compared as well, with the whole page, the words people
read, each paragraph of 80 characters or more, and its own scripts. So a paragraph pasted into another page is refused.

No mini-app, an `all` one included, has a public link or is in the catalog read without signing in
(`marketplace_app.no_link`). Running someone's page in front of visitors needs a decision of its own.

### 6. The switch

With `LOCAL_APPS` off nothing of this shows: no tab, no `apps` in the catalog, 404 `local_apps.off` on its routes, 404 on
the feed's two addresses, and no reading of them from another site.

### 7. The phone

It opens no mini-app and lists none. The catalog brings them in a field of its own (`apps`), which an app already
installed doesn't read.

## The operator API

The same routes, `/api/operator/v1/marketplace/*`. A panel from before this knows two kinds and draws any other as a bot,
so **it gets `app` only when it asks**: `?kinds=bot,skill,app` on the lists and on reading one. Without it the lists, the
counts and a single read are as they were (an app answers 404). `GET /marketplace/options` says in `kinds` what this
server takes.

An app's item and submission bring `content.html` whole and `alerts`. The panel shows the page only inside an `iframe`
with `sandbox="allow-scripts"` and a policy with no network, never in its own page: it is somebody else's code, open in
front of whoever can approve it.

## Consequences

- The reviewer reads a page's code. A warning helps, but a name or an amount of a real client has no pattern to find.
- Data already approved and added can't be called back from the copies. Withdrawing stops new ones.
- A person's browser still does what a page's script asks of it inside the box: it can be slow or ask for data in its own
  form. It can send none of it anywhere.
- The hosted page is read from the Marketplace's site each time someone opens one to look at it.

Mini-apps come from OpenMausBot (Apache-2.0, `NOTICE`), and its credits stay where they are.
