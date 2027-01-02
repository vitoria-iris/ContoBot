# ADR doug-0258: Microsoft Teams as a per-agent bot channel

Status: Accepted (2027-01-02)

## Context

ContoBot already ships a Composio Microsoft Teams connector (`packages/engine/src/connectors/presets.ts`) for tool calls and a Teams meeting listener (`packages/engine/src/meetings.ts`), while WhatsApp is the only conversational channel where agents live directly outside the app. Teams organizations want each ContoBot agent to live in Microsoft Teams as its own bot: private messages and channel `@mentions` wake the agent, questions and approvals show up as interactive Adaptive Cards with buttons, and enabling or removing an agent keeps the organization's Teams App Catalog clean.

Because ContoBot is self-hosted and multi-tenant, the design must:
1. Stay completely hidden and refuse requests (`404 teams.off`) whenever `TEAMS_APP_ID` / `TEAMS_APP_SECRET` are unset.
2. Preserve the existing Composio connector and Teams meeting listener untouched.
3. Work cleanly on both self-hosted installations and hosted deployments without requiring proprietary cloud services.

## Decision

### 1. Server configuration and gating
- Env vars live in `packages/config/src/schema.ts`: `TEAMS_APP_ID` and `TEAMS_APP_SECRET` enable the feature (`teamsConfigured(config)`). Optional `TEAMS_AZURE_SUBSCRIPTION_ID`, `TEAMS_AZURE_RESOURCE_GROUP`, `TEAMS_AZURE_TENANT_ID`, `TEAMS_AZURE_CLIENT_ID`, `TEAMS_AZURE_CLIENT_SECRET`, and `TEAMS_BOT_ENDPOINT_BASE` enable Azure Bot Service ARM provisioning alongside Microsoft Entra ID + Teams Org App Catalog publishing.
- `GET /api/app/auth/config` exposes `teams: boolean`. When `false`, web, mobile, and agent tools never offer Microsoft Teams bots, and all Teams HTTP routes answer `404 teams.off`.

### 2. One-time Microsoft 365 organization connection & workspace-named admin link
- An admin connects Microsoft 365 once (`teams_connections`, one per `org_id`). Tokens are sealed at rest via envelope encryption (`sealSecret`) bound to `teams-connection|<orgId>`.
- Admins can also generate a shareable handoff link (`teams_connect_links`, `/connect/teams/:token`) for a Microsoft 365 / Teams administrator who does not have a ContoBot session open. Opening the link shows the target ContoBot workspace's name and permission summary **before** redirecting to Microsoft's OAuth consent screen.

### 3. Per-agent bot lifecycle, propagation wait, and atomic rollback
- Each agent gets its own toggle (`teams_bots`, unique per `(org_id, agent_id)`), backed by a swappable `TeamsProvisioner` interface (`packages/engine/src/teams/provisioner.ts`).
- Enabling an agent:
  1. Creates an Entra ID application, service principal, and sealed client secret (`botSecretAad`).
  2. Provisions an Azure Bot Service resource + `MsTeamsChannel` when ARM env vars are configured (self-hosted instances without ARM env vars run in Entra + Org App Catalog mode).
  3. Builds a Teams App Manifest v1.17 ZIP (`manifest.json` + `color.png` + `outline.png` reflecting the agent's platform name and photo) and publishes it to the organization's Teams App Catalog.
  4. Waits for catalog propagation before marking the bot `active`.
- If any step fails, `cleanupRemoteBotResources` rolls back every created remote resource in reverse order (catalog app → Azure Bot → Entra app) and removes the row so no partial resources remain.
- Disabling an agent marks the row `removing` immediately (blocking inbound webhooks), deletes all remote resources, and removes the row. If a remote deletion fails transiently, the row remains `removing` and the hourly maintenance finishes the cleanup. The Azure resource's name is saved before it is asked for, so a server that stops half way still knows what to delete; an add that stays `provisioning` for more than 30 minutes is taken down the same way.
- Removing works with the Microsoft 365 connection in any state. Deleting an agent or a workspace takes its bots down first; resetting a workspace keeps them, because the agents stay.
- A workspace with bots can't connect a different Microsoft 365 organization (`teams.other_tenant`): its bots live in the first one and could no longer be removed.

### 4. Security, filtering, standby wake, Adaptive Cards, and tools
- Every webhook `POST /api/webhooks/teams/messages/:botId` verifies:
  1. Microsoft Bot Framework RS256 JWT signature against Bot Framework OpenID/JWKS (`verifyTeamsBotJwt`), exact `aud === bot.entraAppId`, issuer (`https://api.botframework.com`), expiration, a signing key endorsed for `msteams`, and the token's required `serviceurl` claim equal to the activity's, which is HTTPS on a Teams host (SSRF protection).
  2. Strict Microsoft 365 tenant match (`validateTeamsTenant`) against the workspace's connected `tenantId`.
- Messages not addressed to the bot (unmentioned channel/group chatter or echoes) return `200 { ok: true, ignored: true }` with **zero database writes**.
- **Who is speaking**: the sender's Microsoft account (read with the connection, never taken from the message) is matched by email to an active member of the workspace. Nobody else speaks: a person with no account here, or one who may not talk to this agent, is told so in Teams, nothing is stored and no run starts. There is no fallback to the agent's responsible person, which would lend their access to anyone in the organization. The same match decides who pressed a card's button.
- **Each person in their own conversation**: what someone writes in Teams goes to that person's own DM with the agent, also when several mention it in one group, so nobody reads another's conversation. A channel thread or a group gets its own thread in that DM; in the main conversation the mention would join whatever the agent is doing there.
- **Only the answer goes back**: a reply or a card goes to Teams only from the run the Teams message started. A run asked in a channel or group goes silent there once something from elsewhere joined it.
- An activity Microsoft sends again is posted once (`clientId`). A suspended workspace, or one being deleted, takes nothing.
- Addressed DMs and `@mentions` wake a sleeping managed workspace computer (`wantMachine`), map the Teams chat/thread to the agent's ContoBot DM/thread (`teams_conversations`), and execute through ContoBot's full `postPersonMessage` + `executor.ts` pipeline. Replies go back to the exact Teams chat or thread.
- `ask_user` questions and `approvals` posted during a Teams-originated run are mirrored as Adaptive Cards v1.4 (`teams_cards`) with action buttons (`Action.Submit` and `Action.Execute`). Clicking a button validates signature + tenant + actor permissions, resolves the question or approval (which enqueues `agent_run.execute` to resume the run), and updates the card in place.
- Built-in Teams tools (`teams_list_channels`, `teams_read_channel`, `teams_read_chat` wrapped in `untrustedBlock`, and `teams_send_message` marked `sensitive: true`) follow the agent's existing permissions and approval rules. They use the bot's own access, never the connecting admin's: reading goes through the resource-specific consent in the app's manifest (`ChannelSettings.Read.Group`, `ChannelMessage.Read.Group`, `ChatMessage.Read.Chat`), so an agent reads only teams and chats where its app was added, and channel posts are signed by the bot. A group chat is read only for a person who mentioned the agent there.

### 5. Profile sync, hourly maintenance, and mobile add-ons
- Updating an agent's name or photo enqueues `teams.sync_bot_profile` to update the Entra display name/logo and publish a bumped manifest version to the Teams catalog. The photo goes as a 192 px PNG; an agent without one gets a color tile.
- Maintenance (`teamsMaintenanceTick` in `apps/server/src/workers.ts`, every hour) renews each Microsoft 365 connection once a day, rotates bot secrets near their end (the old one keeps working until its own expiry), finishes interrupted adds and removals, and purges expired connect links. Only a refusal of the grant itself marks a connection as needing a new sign-in; a network failure is tried again.
- On mobile, Microsoft Teams appears in Tools/Add-ons (`all-tools.ts`, `ToolsScreen.tsx`, `/settings/teams`) and agent settings only when `authConfig.teams === true`.

## Self-hosted assumptions
- A self-hosted operator registers one multi-tenant or org-scoped Entra ID operator app (`TEAMS_APP_ID`, `TEAMS_APP_SECRET`) with delegated Graph permissions (`Organization.Read.All`, `Application.ReadWrite.All`, `AppCatalog.ReadWrite.All`, `Team.ReadBasic.All`, `User.Read.All`) and configures the OAuth redirect URI `<PUBLIC_URL>/api/webhooks/teams/oauth/callback`.
- Setting `TEAMS_AZURE_SUBSCRIPTION_ID` and `TEAMS_AZURE_RESOURCE_GROUP` enables automatic per-agent Azure Bot Service ARM provisioning; without them the bot's app and package are created, and the operator registers the Azure Bot for it outside ContoBot, or Microsoft delivers it no messages.
- People use the same email in Microsoft 365 and in ContoBot. Someone whose addresses differ is told they have no account here.
- The Microsoft 365 organization lets custom apps be installed, and a team's owner can consent to the app's resource-specific permissions.
- `PUBLIC_URL` is reachable from the internet over HTTPS: Microsoft calls the webhook.

## Not verified
The flow is covered by tests with fakes of Microsoft's services. It has not run against a real Microsoft 365 organization or Azure subscription: consent, catalog propagation times, channel reads through resource-specific consent and the look of the cards in the Teams apps need a first try there.
