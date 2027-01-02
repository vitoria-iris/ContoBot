export interface LocalAppVersionSummary {
  rev: number;
  sourceVersion: number | null;
  uses: string[];
  createdAt: string;
}

/** Where an app added from the Marketplace came from (docs/adr/doug-0263-marketplace-mini-apps.md). */
export interface LocalAppMarketplace {
  itemKey: string;
  authorName: string;
  /** Everyone in the workspace sees it; else only who added it. */
  shared: boolean;
  version: number;
  latestVersion: number | null;
  updateAvailable: boolean;
}

/** Where an app sent to the Marketplace's review stands, for who may change it. */
export interface LocalAppSubmission {
  state: "pending" | "approved" | "rejected" | "superseded";
  note: string | null;
  sentAt: string;
}

export interface LocalApp {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  sample: boolean;
  artifactId: string | null;
  channelId: string | null;
  threadId: string | null;
  agentId: string | null;
  agentName: string | null;
  ownerUserId: string | null;
  latestRev: number;
  activeRev: number;
  pinnedRev: number | null;
  versions: LocalAppVersionSummary[];
  uses: string[];
  chatExists: boolean;
  sourceExists: boolean;
  canChange: boolean;
  /** Both absent from an older server. */
  marketplace?: LocalAppMarketplace | null;
  submission?: LocalAppSubmission | null;
  createdAt: string;
  updatedAt: string;
}

export interface LocalAppDocument {
  app: LocalApp;
  rev: number;
  html: string;
  uses: string[];
  can: {
    state: boolean;
    connectors: boolean;
  };
}

export interface SaveLocalAppInput {
  artifactId: string;
  name?: string;
}

export interface UpdateLocalAppInput {
  name?: string;
  pinnedRev?: number | null;
}

export interface LocalAppRpcRequest {
  method: string;
  params?: Record<string, unknown>;
}

export type LocalAppRpcResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } };
