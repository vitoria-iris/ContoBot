# doug-0258: A self-hosted server stands alone

Status: proposed, 31 December 2026. This instance's own. Changes the defaults of docs/adr/doug-0061-google-relay.md,
docs/adr/doug-0072-connectors-via-dougbot.md, docs/adr/doug-0105-jev-courtesy-relay.md,
docs/adr/doug-0135-doug-wallet.md, docs/adr/doug-0151-marketplace-feed.md and the push relay of
docs/adr/doug-0044-dougbot-official-repo.md. The relays themselves stay as they are.

## Context

With nothing set, a ContoBot server reached the original project's site for sign-in with Google, apps through Composio,
the wallet, Jev's courtesy week, the Marketplace feed and phone pushes. The tokens of an accounting office's mailboxes
were then held by a third party that office never chose. Serving the same relays from ContoBot's own site would only
move that: ContoBot would hold those tokens and pay for the use of installations it doesn't run.

## Decision

1. `GOOGLE_RELAY_URL`, `COMPOSIO_RELAY_URL`, `WALLET_RELAY_URL`, `JEV_RELAY_URL`, `MARKETPLACE_FEED_URL` and
   `PUSH_RELAY_URL` default to `off`. Whoever runs the server brings keys of their own, or names a relay.
2. With `PUSH_RELAY_URL=off`, `PUSH_SENDER=auto` sends only on the platforms with credentials of their own.
3. The addresses that must point somewhere point at ContoBot: the installer, the compose file, the issues, the update
   check, the feedback inbox and the desktop releases (`vitoria-iris/ContoBot`, with no mirror).

## Consequences

- An existing server that relied on a default loses that service when it updates, until a key is set. Apps connected
  through the old relay are connected again once. Setting the old address in `.env` keeps it as it was.
- Without the wallet relay the sealed texts of the ContoBot team have no key: the team isn't offered, and the server
  says why. A server that wants it brings its own texts (`CONTOBOT_TEAM_TEXTS`).
- Phone notifications of a self-hosted server need Firebase and Apple credentials of its own.
- ContoBot Cloud is under the same defaults: what it uses is set in its environment before it takes this version.
