# doug-0099: Native Google Workspace connector (Gmail, Calendar and Drive)

Status: accepted (2026-11-29) · This instance's own

## Context

Google Workspace services (Gmail, Google Calendar, Google Drive, Docs and Sheets) previously ran exclusively through Composio (or the DougBot connector relay). Self-hosted deployments and workspaces wanting direct Google OAuth without third-party middleware, incremental API scope control, or direct Cloud Pub/Sub push notifications needed a first-party connector that still coexists cleanly with existing Composio connections and DougBot's unified mailbox model.

## Decision

1. **Direct Google OAuth 2.0 (`google-workspace`)**:
   - Implemented as a native catalog connector in `packages/engine/src/connectors/catalog.ts` (`toolPrefix: "google"`, `native: true`) and configured via `CONNECTOR_GOOGLE_CLIENT_ID`, `CONNECTOR_GOOGLE_CLIENT_SECRET`, `CONNECTOR_GOOGLE_BUNDLES`, `CONNECTOR_GOOGLE_PUBSUB_TOPIC`, and `CONNECTOR_GOOGLE_WEBHOOK_AUDIENCE` in `packages/config`.
   - Never uses `GOOGLE_RELAY` (login identity stays strictly separated from workspace API integrations). Uses `access_type=offline`, `prompt=consent select_account`, and `include_granted_scopes=true`, preserving existing encrypted refresh tokens on re-consent for the same Google account when Google omits `refresh_token`.
   - Supports operator-configured and user-selectable scope bundles (`calendar`, `drive`, `drive_file`, `gmail`), recording granted Google OAuth scopes in `oauth_states.oauth_scopes` and `connector_connections.oauth_scopes` (`packages/db/src/client.ts` `EXTRA_COLUMNS`).
   - Reuses `connector_sign_ins` (`carry.ts`) and `KeyWrapper` encryption, guarding `revoke` behind `signInShared` so disconnecting from one workspace never revokes a shared Google sign-in across other workspaces.

2. **Gmail Privacy Isolation**:
   - `isPrivateConnectorScope` in `packages/engine/src/tools/scopes.ts` marks `google-workspace:gmail.*` scopes as private.
   - Wildcard grants (`*` / `ALL_TOOLS`), whole-connector grants (`connector:*` / `CONNECTOR_ALL`), initial auto-granting (`grantToEveryAgent`), and whole-connector access level updates (`packages/client/src/lib/access-levels.ts`) never grant or overwrite Gmail scopes.
   - Calendar and Drive tools (`google_calendar_*`, `google_drive_*`) follow standard connector access levels, while `google_gmail_*` scopes require explicit per-agent grants via either `AccessTab`'s separate Gmail toggle or DougBot's mailbox policy UI (`MailAccessCard`).

3. **Unified Gmail Mailbox (`via = "google"`) & Push Notifications**:
   - When a `google-workspace` connection includes the `gmail` bundle, `syncGoogleWorkspaceMailbox` (`packages/engine/src/mail/google-sync.ts`) links or creates a `mail_accounts` row (`via = "google"`, `connector_connection_id`) while leaving active Composio Gmail accounts on the same address untouched until the administrator or owner triggers explicit migration (`migrateComposioGmailToGoogle`).
   - `createGoogleMailAdapter` (`packages/adapters/src/google-mail.ts`) implements `MailConnector`, `MailPoller` (using `users.history.list` with persistent `mail_watches.cursor` and `404` expired-`historyId` baseline recovery), and `watch` renewal.
   - All 13 `google_gmail_*` tools honor `mail_agent_policies` (allowed senders/recipients, subject/domain filters, daily send caps) and wrap untrusted email bodies with `wrapUntrusted`.
   - When `CONNECTOR_GOOGLE_PUBSUB_TOPIC` is configured, `POST /api/webhooks/google/gmail` verifies Google Cloud Pub/Sub OIDC RS256 JWTs against Google's JWKS endpoint (checking issuer, expiry, and the audience, always: `CONNECTOR_GOOGLE_WEBHOOK_AUDIENCE`, else the endpoint's own address) and triggers immediate delta polling, while workers renew active Gmail watches every 6 hours ahead of Google's 7-day expiry.

4. **Calendar & Drive Semantics**:
   - `calendar_create_event` and `calendar_update_event` evaluate `asksNobody` dynamically: events without attendees or with same-domain attendees only run without approval cards and do not count as external `team_actions`, whereas external attendees require approval and record `team_actions`.
   - `packages/engine/src/sector-cards/google-calendar.ts` reads native `google-workspace` REST events first and falls back to Composio MCP when no native Calendar connection is present.
   - `drive_read_file` exports Google Workspace MIME types (Docs to Markdown, Sheets to CSV, Slides/Drawings to plain text/PDF) and downloads binary files directly into DougBot Drive via `NativeCall.saveFile`; `drive_create_file` and `drive_update_file` support chunked resumable uploads from DougBot Drive artifacts; `drive_share_file` enforces `askAlways: true`.

## Consequences

- Workspaces gain zero-middleware access to Gmail, Google Calendar, and Google Drive with granular per-app OAuth consent and private-by-default email isolation.
- Internal Google Workspace OAuth apps avoid Google's external verification flow for workspace members, while self-hosted instances without `CONNECTOR_GOOGLE_*` configured continue using Composio seamlessly with zero behavioral changes.
- Additional schema columns (`oauth_scopes`, `connector_connection_id`, `cursor`, `push_expires_at`) are managed through `EXTRA_COLUMNS` alongside Drizzle schema definitions so upgrades apply cleanly on boot.

## Addendum, 30 December 2026: Gmail is the one a person picked

1. **A proposed agent's read level is the agent page's**: approving a card that reads or writes the app gives Calendar and Drive. Gmail (`isPrivateConnectorScope`) comes only when a person turns it on in the agent's page, or gives the mailbox.
2. **Agents that already exist** follow the same rule. `settlePickedAccess` (`packages/engine/src/connectors/picked-access.ts`) runs with the server's workers, right after boot and every 6 hours, so an update brings it to every server, the self-hosted ones included. It ends `google-workspace:gmail.read` on a team's connection where the agent's own history (the audit trail and its card) says the access came with the card and nobody picked it since. No other scope, no row of any other kind.
3. **In doubt, it stays**: Gmail writing on, one of its tools or its mail rules set, access taken and given again, a card that is gone, a save the trail doesn't tell. Those are counted in the server's log (`picked`, `card_gone`, `unproven`), not changed.
4. **Copies of one agent** (doug-0013) are settled together or kept together, and never while their sync has them. The sync's base forgets the access too, so it neither comes back nor is lost when a person picks it later.
5. **Safe to run again and at once**: each agent, or group of copies, has a transaction of its own that locks it and reads its history again. Its audit row (`agent.access_changed`, `via: "picked_access"`) holds the connection, the scope, who gave it and when, which is what it takes to give it back. It is also why one given later is never looked at again. A failure is logged and leaves the others, and the boot, alone.
6. **People are told once** (`app_access_ended`, from the outbox): who connected the account, who approved the agent and its owner, unless they can't see the agent. A routine that read the mailbox still runs: the agent is told the tool is off and that an admin turns it on in the agent's page, and says so in its report.
