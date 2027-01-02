import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { ApiClient, TeamsStatus } from "@contobot/client";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

function withTeamsApi(options: {
  serverEnabled: boolean;
  status?: TeamsStatus;
  preview?: { valid: boolean; workspaceName: string; expiresAt: string; authorizeUrl: string | null };
  onEnable?: (agentId: string) => void;
}): ApiClient {
  const state = seedState();
  state.authConfig = { ...state.authConfig, teams: options.serverEnabled };
  const api = createFakeApi(state);
  return {
    ...api,
    teams: {
      status: async () =>
        options.status ?? {
          available: options.serverEnabled,
          connected: false,
          canManage: true,
          connection: null,
          bots: [],
        },
      connectUrl: async () => ({
        url: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?state=ok",
      }),
      createConnectLink: async () => ({
        id: "link-1",
        url: "https://chat.example.com/connect/teams/tok-123",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        workspaceName: "Acme",
      }),
      inspectConnectLink: async () =>
        options.preview ?? {
          valid: true,
          workspaceName: "Acme Studio",
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          authorizeUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?state=handoff",
        },
      disconnect: async () => ({ disconnected: true, pendingCleanups: 0 }),
      enableBot: async (_orgId, agentId) => {
        options.onEnable?.(agentId);
        return {
          id: "bot-1",
          agentId,
          status: "active",
          entraAppId: "app-1",
          teamsCatalogAppId: "cat-1",
          manifestVersion: "1.0.0",
          syncedName: "Ada",
          lastError: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      },
      disableBot: async () => ({ removed: true, pendingCleanup: false }),
      syncBot: async () => ({ synced: true, version: "1.0.1" }),
    },
  };
}

describe("Microsoft Teams web UI", () => {
  test("never offers Teams UI when server has teams: false", async () => {
    const api = withTeamsApi({ serverEnabled: false });
    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
    await settle();
    expect(screen.queryByRole("heading", { name: "Microsoft Teams" })).toBeNull();
  });

  test("renders connect actions and per-agent bot switch when server has teams: true", async () => {
    const enabledAgents: string[] = [];
    const api = withTeamsApi({
      serverEnabled: true,
      status: {
        available: true,
        connected: true,
        canManage: true,
        connection: {
          id: "conn-1",
          tenantId: "tenant-1",
          tenantName: "Acme Corp",
          tenantDomain: "acme.com",
          status: "connected",
          connectedAt: new Date().toISOString(),
          lastRefreshedAt: null,
          lastError: null,
        },
        bots: [],
      },
      onEnable: (agentId) => enabledAgents.push(agentId),
    });

    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
    await settle();

    expect(screen.getByText("Microsoft Teams")).toBeTruthy();
    expect(screen.getByText(/Acme Corp/)).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: /Ada Microsoft Teams/i });
    fireEvent.click(toggle);
    await settle();
    expect(enabledAgents).toEqual([ADA_ID]);
  });

  test("workspace-named admin connect page displays workspace name before Microsoft redirect", async () => {
    const api = withTeamsApi({
      serverEnabled: true,
      preview: {
        valid: true,
        workspaceName: "Acme Studio",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        authorizeUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?state=handoff",
      },
    });
    await renderApp("/connect/teams/tok-abc", { api });
    await settle();

    expect(screen.getByRole("heading", { name: /Acme Studio/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Continuar na Microsoft|Continue to Microsoft/i })).toBeTruthy();
  });
});
