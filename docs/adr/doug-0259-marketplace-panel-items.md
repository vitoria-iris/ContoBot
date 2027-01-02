# doug-0259: The operator's own Marketplace items, for every server or for the cloud alone

Status: accepted, 2027-01-02. This instance's own. Extends docs/adr/doug-0151-marketplace-feed.md and
docs/adr/doug-0114-marketplace-bots-skills.md.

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

## The operator API

Outside `/review/`, so the read-only token reads it: nothing here is a customer's. It answers 404 `marketplace_feed.off`
unless `MARKETPLACE_FEED_SERVE` is on.

- `GET /marketplace/options`, `GET /marketplace/items`, `GET /marketplace/items/{key}`
- `POST /marketplace/items`, `PUT /marketplace/items/{key}`, `PUT /marketplace/items/{key}/state`
- `DELETE /marketplace/items/{key}`

409 codes: `marketplace_item.builtin`, `.stale`, `.taken` (a handle or slug another item has), `.published` (never a draft
again) and `.not_draft`. Limits are the feed's (`FEED_LIMITS`), since servers already installed check with them.

## Consequences

- `MARKETPLACE_FEED_REVIEW` keeps its default, `auto`. The cloud should set `people`: with `auto`, anyone could publish to
  its customers. The operator's own items wait for nobody.
- The signing key is the operator's to keep. Lost, every server needs a new public key, by an update or by
  `MARKETPLACE_FEED_PUBLIC_KEY`.
- A customer can still read, and copy by hand, what they installed. The rules stop its publication through ContoBot.
- The install count is this server's. Other servers never report theirs.
