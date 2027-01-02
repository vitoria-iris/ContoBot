import type { KeyWrapper, PubSub } from "@contobot/adapters";
import type { Database, schema } from "@contobot/db";

export type TeamsConnectionRow = typeof schema.teamsConnections.$inferSelect;
export type TeamsBotRow = typeof schema.teamsBots.$inferSelect;
export type TeamsConversationRow = typeof schema.teamsConversations.$inferSelect;
export type TeamsCardRow = typeof schema.teamsCards.$inferSelect;

export interface TeamsRuntimeConfig {
  appId: string;
  appSecret: string;
  publicUrl: string;
  botEndpointBase: string;
  azureSubscriptionId?: string;
  azureResourceGroup?: string;
  azureTenantId?: string;
  azureClientId?: string;
  azureClientSecret?: string;
}

export interface TeamsOrgTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  scope?: string;
}

export interface TeamsTenantInfo {
  tenantId: string;
  tenantName: string;
  tenantDomain: string | null;
}

export interface CreatedEntraBotApp {
  appId: string;
  objectId: string;
  secret: string;
  secretKeyId: string;
  secretExpiresAt: Date;
}

export interface RotatedEntraSecret {
  secret: string;
  secretKeyId: string;
  secretExpiresAt: Date;
}

export interface TeamsChannelSummary {
  teamId: string;
  teamName: string;
  channelId: string;
  channelName: string;
  description?: string | null;
}

export interface TeamsGraphMessage {
  id: string;
  createdDateTime: string;
  fromName: string;
  fromAadId?: string | null;
  body: string;
  replyToId?: string | null;
}

export interface TeamsGraphUser {
  id: string;
  displayName: string;
  email: string | null;
}

export type TeamsConversationType = "personal" | "channel" | "groupChat";

/** Where a message that came from Teams was written (`meta.teams`): its answers go back there. */
export interface TeamsMessageMeta {
  botId: string;
  conversationId: string;
  serviceUrl: string;
  activityId: string | null;
  replyToId: string | null;
  conversationType: TeamsConversationType;
  senderName: string;
  senderAadId: string | null;
  /** The team's Teams id (`19:…`), and its Microsoft 365 group id, the one Graph takes, when Teams sent it. */
  teamId: string | null;
  teamGroupId: string | null;
  teamsChannelId: string | null;
}

/** Microsoft Bot Framework incoming activity payload (Teams subset). */
export interface BotFrameworkActivity {
  type: string;
  id?: string;
  timestamp?: string;
  locale?: string;
  serviceUrl?: string;
  channelId?: string;
  name?: string;
  from?: {
    id?: string;
    name?: string;
    aadObjectId?: string;
    role?: string;
  };
  recipient?: {
    id?: string;
    name?: string;
  };
  conversation?: {
    id?: string;
    conversationType?: "personal" | "channel" | "groupChat" | string;
    tenantId?: string;
    isGroup?: boolean;
    name?: string;
  };
  replyToId?: string;
  text?: string;
  value?: Record<string, unknown>;
  entities?: Array<{
    type?: string;
    mentioned?: { id?: string; name?: string };
    text?: string;
  }>;
  channelData?: {
    tenant?: { id?: string };
    team?: { id?: string; aadGroupId?: string; name?: string };
    channel?: { id?: string; name?: string };
  };
}

export interface AdaptiveCardAttachment {
  contentType: "application/vnd.microsoft.card.adaptive";
  content: Record<string, unknown>;
}

/**
 * External Microsoft Graph / Azure Bot Service / Bot Framework adapter.
 * Swappable so production calls Microsoft APIs directly and unit tests inject a deterministic in-memory fake.
 */
export interface TeamsProvisioner {
  exchangeAuthCode(input: { code: string; redirectUri: string }): Promise<{
    tokens: TeamsOrgTokens;
    tenantId: string;
  }>;
  refreshOrgTokens(input: { tenantId: string; refreshToken: string }): Promise<TeamsOrgTokens>;
  fetchTenantInfo(input: { accessToken: string; tenantId: string }): Promise<TeamsTenantInfo>;
  /** The bot's own token: to talk (`bot`, the default) or to read where its app is installed (`graph`). */
  getBotAccessToken(input: {
    tenantId: string;
    appId: string;
    appSecret: string;
    resource?: "bot" | "graph";
  }): Promise<string>;
  createEntraBotApp(input: {
    orgAccessToken: string;
    displayName: string;
    photoBytes?: Uint8Array | null;
  }): Promise<CreatedEntraBotApp>;
  updateEntraBotProfile(input: {
    orgAccessToken: string;
    objectId: string;
    displayName: string;
    photoBytes?: Uint8Array | null;
  }): Promise<void>;
  rotateEntraBotSecret(input: { orgAccessToken: string; objectId: string }): Promise<RotatedEntraSecret>;
  deleteEntraBotApp(input: { orgAccessToken: string; objectId: string }): Promise<void>;
  provisionAzureBot(input: {
    botName: string;
    displayName: string;
    appId: string;
    tenantId: string;
    endpointUrl: string;
  }): Promise<void>;
  deleteAzureBot(input: { botName: string }): Promise<void>;
  publishTeamsApp(input: { orgAccessToken: string; packageZip: Buffer }): Promise<{ catalogAppId: string }>;
  updateTeamsApp(input: { orgAccessToken: string; catalogAppId: string; packageZip: Buffer }): Promise<void>;
  waitForTeamsAppPropagation(input: {
    orgAccessToken: string;
    catalogAppId: string;
    externalId: string;
  }): Promise<void>;
  deleteTeamsApp(input: { orgAccessToken: string; catalogAppId: string }): Promise<void>;
  sendBotActivity(input: {
    botAccessToken: string;
    serviceUrl: string;
    conversationId: string;
    replyToActivityId?: string | null;
    activity: Record<string, unknown>;
  }): Promise<{ id: string }>;
  updateBotActivity(input: {
    botAccessToken: string;
    serviceUrl: string;
    conversationId: string;
    activityId: string;
    activity: Record<string, unknown>;
  }): Promise<void>;
  createPersonalConversation(input: {
    botAccessToken: string;
    serviceUrl: string;
    tenantId: string;
    botAppId: string;
    userAadId: string;
  }): Promise<{ conversationId: string }>;
  /** The Microsoft 365 group id of a team, the one Graph takes, from its Teams id. */
  teamGroupId(input: { botAccessToken: string; serviceUrl: string; teamId: string }): Promise<string | null>;
  /** The channels of the teams the bot's app is installed in. */
  listChannels(input: { orgAccessToken: string; botGraphToken: string }): Promise<TeamsChannelSummary[]>;
  listChannelMessages(input: {
    botGraphToken: string;
    teamId: string;
    channelId: string;
    replyToMessageId?: string;
    limit?: number;
  }): Promise<TeamsGraphMessage[]>;
  listChatMessages(input: { botGraphToken: string; chatId: string; limit?: number }): Promise<TeamsGraphMessage[]>;
  /** Writes in a channel as the bot: a new post, or an answer in the thread of `replyToMessageId`. */
  sendChannelMessage(input: {
    botAccessToken: string;
    serviceUrl: string;
    tenantId: string;
    botAppId: string;
    channelId: string;
    replyToMessageId?: string;
    text: string;
  }): Promise<{ id: string }>;
  lookupUser(input: { orgAccessToken: string; aadIdOrEmail: string }): Promise<TeamsGraphUser | null>;
}

/** Verifier for inbound Bot Framework JWTs (injectable in tests for deterministic RSA verification). */
export type TeamsJwtVerifier = (
  authHeader: string | undefined,
  expectedAudience: string,
  serviceUrl: string | undefined,
) => Promise<{ valid: boolean; reason?: string }>;

export interface TeamsDeps {
  db: Database;
  config: TeamsRuntimeConfig | null;
  masterSecret: string;
  keyWrapper: KeyWrapper;
  legacyKeyWrappers?: KeyWrapper[];
  pubsub?: PubSub;
  provisioner?: TeamsProvisioner;
  verifyJwt?: TeamsJwtVerifier;
  http?: typeof fetch;
  /** The agent's photo as the 192 px PNG Teams asks for (null: no photo, a tile in the agent's color instead). */
  loadAgentPhoto?: (orgId: string, photoPath: string) => Promise<Uint8Array | null>;
  /** `postPersonMessage` wired by server/tests to wake the agent through ContoBot's normal run pipeline. */
  postPersonMessage?: (
    userId: string,
    orgId: string,
    channelId: string,
    input: {
      body: string;
      threadId?: string;
      clientId?: string;
      meta: Record<string, unknown>;
      origin?: "app" | "mcp" | "surface" | "whatsapp" | "teams";
    },
  ) => Promise<{ id: string; threadId: string | null }>;
  wakeWorkers?: () => void;
  now?: () => Date;
  log?: { warn: (msg: string, data?: Record<string, unknown>) => void };
}

export interface TeamsConnectionView {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantDomain: string | null;
  status: "connected" | "needs_reconnect" | "disconnected";
  connectedAt: string;
  lastRefreshedAt: string | null;
  lastError: string | null;
}

export interface TeamsBotView {
  id: string;
  agentId: string;
  status: "provisioning" | "active" | "removing" | "failed";
  entraAppId: string | null;
  teamsCatalogAppId: string | null;
  manifestVersion: string;
  syncedName: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamsStatusView {
  available: boolean;
  connected: boolean;
  canManage: boolean;
  connection: TeamsConnectionView | null;
  bots: TeamsBotView[];
}

export interface TeamsConnectLinkPreview {
  valid: boolean;
  workspaceName: string;
  expiresAt: string;
  authorizeUrl: string | null;
}
