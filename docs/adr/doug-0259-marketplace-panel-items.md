# doug-0259: The operator's own Marketplace items, for every server or for the cloud alone

Status: accepted, 2027-01-02. This instance's own. Extends docs/adr/doug-0151-marketplace-feed.md and
docs/adr/doug-0114-marketplace-bots-skills.md. Extended by docs/adr/doug-0263-marketplace-mini-apps.md (mini-apps).

## Context

The people who run ContoBot make bots and skills outside the repository, in a panel of their own that speaks to the
operator API. Some are for everyone, the free self-hosted servers included. Others are only for the customers of
ContoBot Cloud. The feed (doug-0151) took only what a workspace sent and a person reviewed, had no notion of who an item
is for, and the default address still named the original project's site, whose feed isn't ours to fill.

## Decision

**One catalog, two more columns.** The operator's items live in `marketplace_feed_items` beside the submitted ones
(`origin: "panel"`), with the same id, key (`feed-<id>`), versions and sync. `audience` says who an item is for: `all`
(in the feed) or `cloud` (this server's own workspaces alone). `state` gains `draft`, which nobody but the operator sees.
The built-in catalog stays in the code and is listed read only.

**An item for the cloud never leaves the server that holds it.**

- The feed, the links and the reports read through one condition (`isPublic`: live and `all`). The serving server's own
  workspaces read a list of their own (`buildLocalFeed`), never signed or sent.
- Public pages check the items themselves (`hiddenFeedIds`), not only this server's hourly copy, so a change counts at
  once. The signed feed is kept for a minute only while nothing changed (`feedStamp`), and is sent `no-store`.
- Such an item is stored `unlisted` with no link id. A version of this server from before `audience` therefore keeps it
  out of the feed too, if the image is ever rolled back.
- A copy can't leave either. A listing and every install keep the feed items they came from (`feed_origins`), through a
  listing inside the workspace and the next install. Publishing as public, a link, a new version of something public and
  sending to the feed all refuse with `marketplace.cloud_only` (`assertNotCloudOnly`). Text is compared as well, for
  words pasted by hand or sent from another server. Publishing inside the workspace stays allowed.
- A public listing whose item becomes the cloud's leaves the public pages and its link stops. What another server or
  person already took while it was public can't be called back.

The code is public under the AGPL. What a `cloud` item says is data: it is only in the database, never in the repository,
its tests or its logs.

**Saves.** `revision` goes up on every save and each save may name the one it read (409 `marketplace_item.stale`).
`version` is 0 until the item is first published and goes up only when what is published changed, so a change of audience
updates nobody's install. Withdrawing keeps installs. Only a draft never published can be deleted.

**The suggested AI is words.** `suggestedModel` shows in an item's details, before it is added and on its public page.
It never sets a model: the workspace may not have that AI connected, so the new agent starts on the same default as
before. It is a new optional field of the feed's format 1. Older servers ignore it, and it is outside the release hash,
so it makes no update.

**"ContoBot" signs the operator's items** and is reserved with "DougBot", however it is typed (`isReservedAuthor`), for a
person, a workspace and a server.

**Our own feed.** `MARKETPLACE_FEED_URL` is `https://app.contobot.com.br` by default, checked with ContoBot's own built-in
key. A server that still names `https://dougbot.app` keeps being checked with that project's key. `off` reads nothing. A
listing remembers which site it was sent to (`feed_submission.site`), so a link made on the former site is still asked
about, and ended, there.

## What people publish for everyone

Anyone may offer a bot or a skill they made to everyone. It reaches others only once the operator approved it.

**A person reviews by default.** `MARKETPLACE_FEED_REVIEW` is `people` unless someone writes `auto`, and the engine reads
a missing value as `people` too (`reviewsPublic`): nobody publishes past the review by forgetting a variable.

**No way around it on the serving server.** Before this, a listing made `public` there was in every workspace at once. Now
it stays in its own workspace and goes to the review by itself (`publish.ts`, which every route, screen and chat tool
publishes through). Approved, it reaches the other workspaces as the feed's item, the same one every server gets, never as
the listing. So the catalog, the public pages, an import by id and the automatic updates show the approved words, and the
listing's newer ones wait. A server that serves no feed keeps its "public on this server" as it was.

**Listings public from before stay.** Nothing takes them down. `marketplace_listings.public_release` is null for them
(others see the listing as it is). Their next version is held like any other, and the version before it is kept there for
the other workspaces until the new one is approved. `GET /marketplace/unreviewed` counts and names them.

**A submission never changes.** New content is a new submission, and the one waiting becomes `superseded`. The same content
sent again keeps its place. Approving publishes what that id holds, and a submission already decided or superseded answers
409 `marketplace_feed.reviewed`. Deleting a listing takes its waiting submission back.

**Its publisher is told** before sending that it is reviewed, that approved it is public on every ContoBot server, under
which name and with what in it, and afterwards how the review stands, with the reason when it was declined, to send again.

**Its words are corrected where its review is read.** "Editar textos", in a listing's details, opens the publish form on
its own name, summary, description, category and tags, whatever the review said of it. What is saved is its next version,
which goes to the review like any other, the approved one staying out meanwhile. Only what changed is sent, so the rest
stays as its author wrote it, and a text left empty is its bot's or skill's again. The name written there holds for that
version: a bot's next one without the form takes the bot's name, as before. Who signs it is not corrected there.

**Links are as they were**: made public by whoever shares them, with no review, and never in the catalog. Asking for the
catalog later is a submission like any other.

What a submission says is someone else's text. It is shown to a person and read by no model. `fromUrl` is what the other
server said of itself, never proof.

## The operator API

Outside `/review/`, but content all the same: a submission is a customer's text nobody let out yet. So the read-only token
(docs/adr/0056-operator-api-and-external-provisioning.md) gets 403 on every path under `/marketplace/`, as under
`/review/`, and the panel uses the full one. It answers 404 `marketplace_feed.off` unless `MARKETPLACE_FEED_SERVE` is on.

- `GET /marketplace/options`, `GET /marketplace/items`, `GET /marketplace/items/{key}`
- `POST /marketplace/items`, `PUT /marketplace/items/{key}`, `PUT /marketplace/items/{key}/state`
- `DELETE /marketplace/items/{key}`
- `GET /marketplace/submissions?state=`, `GET /marketplace/submissions/{id}`, and `POST` its `/approve` and `/reject`
- `GET /marketplace/unreviewed`

409 codes: `marketplace_item.builtin`, `.stale`, `.taken` (a handle or slug another item has), `.published` (never a draft
again), `.not_draft` and `.community` (someone else's item: only its state changes), and `marketplace_feed.reviewed`. Limits are the feed's (`FEED_LIMITS`), since servers already installed check with them.

## Consequences

- Every submission needs the operator's time, and the queue holds 500. The operator's own items wait for nobody.
- The review begins with `MARKETPLACE_FEED_SERVE`. What a workspace made public on that server before is the operator's to
  decide, and so is what it makes public while the variable is still off.
- A link's item reported and withdrawn is handled in `/review/marketplace-feed/items`, not in the panel's lists.
- The signing key is the operator's to keep. Lost, every server needs a new public key, by an update or by
  `MARKETPLACE_FEED_PUBLIC_KEY`.
- A customer can still read, and copy by hand, what they installed. The rules stop its publication through ContoBot.
- The install count is this server's. Other servers never report theirs.
