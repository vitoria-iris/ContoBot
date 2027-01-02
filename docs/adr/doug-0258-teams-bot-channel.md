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
- Disabling an agent marks the row `removing` immediately (blocking inbound webhooks), deletes all remote resources, and removes the row. If a remote deletion fails transiently, the row remains `removing` and the daily maintenance job finishes cleanup automatically.

### 4. Security, filtering, standby wake, Adaptive Cards, and tools
- Every webhook `POST /api/webhooks/teams/messages/:botId` verifies:
  1. Microsoft Bot Framework RS256 JWT signature against Bot Framework OpenID/JWKS (`verifyTeamsBotJwt`), exact `aud === bot.entraAppId`, issuer, expiration, and HTTPS allowlisted `serviceUrl` (SSRF protection).
  2. Strict Microsoft 365 tenant match (`validateTeamsTenant`) against the workspace's connected `tenantId`.
- Messages not addressed to the bot (unmentioned channel/group chatter or echoes) return `200 { ok: true, ignored: true }` with **zero database writes**.
- Addressed DMs and `@mentions` wake a sleeping managed workspace computer (`wantMachine`), map the Teams chat/thread to the agent's ContoBot DM/thread (`teams_conversations`), and execute through ContoBot's full `postPersonMessage` + `executor.ts` pipeline. Replies mirror back to the exact Teams chat/thread.
- `ask_user` questions and `approvals` posted during a Teams-originated run are mirrored as Adaptive Cards v1.4 (`teams_cards`) with action buttons (`Action.Submit` and `Action.Execute`). Clicking a button validates signature + tenant + actor permissions, resolves the question or approval (which enqueues `agent_run.execute` to resume the run), and updates the card in place.
- Built-in Teams tools (`teams_list_channels`, `teams_read_channel`, `teams_read_chat` wrapped in `untrustedBlock`, and `teams_send_message` marked `sensitive: true`) follow the agent's existing permissions and approval rules.

### 5. Profile sync, daily maintenance, and mobile add-ons
- Updating an agent's name or photo enqueues `teams.sync_bot_profile` to update the Entra display name/logo and publish a bumped manifest version to the Teams catalog.
- Daily maintenance (`teamsMaintenanceTick` in `apps/server/src/workers.ts`) refreshes expiring M365 OAuth tokens, rotates expiring bot client secrets with zero downtime, finishes interrupted removals, and purges expired connect links.
- On mobile, Microsoft Teams appears in Tools/Add-ons (`all-tools.ts`, `ToolsScreen.tsx`, `/settings/teams`) and agent settings only when `authConfig.teams === true`.

## Self-hosted assumptions
- A self-hosted operator registers one multi-tenant or org-scoped Entra ID operator app (`TEAMS_APP_ID`, `TEAMS_APP_SECRET`) with Graph permissions (`Organization.Read.All`, `Application.ReadWrite.All`, `AppCatalog.ReadWrite.All`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All`, `ChannelMessage.Send`, `Chat.Read`, `User.Read.All`) and configures the OAuth redirect URI `<PUBLIC_URL>/api/webhooks/teams/oauth/callback`.
- Setting `TEAMS_AZURE_SUBSCRIPTION_ID` and `TEAMS_AZURE_RESOURCE_GROUP` enables automatic per-agent Azure Bot Service ARM provisioning; leaving them unset operates with Entra ID apps + Org Teams App Catalog packages so operators who manage Bot Service registration outside ARM can still run ContoBot self-hosted.
