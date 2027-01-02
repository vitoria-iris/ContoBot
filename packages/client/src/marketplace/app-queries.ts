import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { localAppKeys } from "../local-apps/queries";
import type { LocalApp } from "../local-apps/types";
import type { PublishMarketplaceAppInput } from "./types";

/**
 * Mini-apps of the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md). A page is read each time it is opened:
 * what a person looks at is the version they add, update to or send. Refusals are said by the screen that asked.
 */
export function useMarketplaceApp(orgId: string, itemId: string) {
  const api = useApi();
  return useQuery({
    queryKey: [...keys.marketplace(orgId), "app", itemId] as const,
    queryFn: () => api.marketplace.app(orgId, itemId),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

export function useAppPublishPreview(orgId: string, appId: string) {
  const api = useApi();
  return useQuery({
    queryKey: [...keys.marketplace(orgId), "app-preview", appId] as const,
    queryFn: () => api.marketplace.previewApp(orgId, appId),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** The app as it is now, and every list that says something of it. */
function useAppChanged(orgId: string) {
  const qc = useQueryClient();
  return ({ app }: { app: LocalApp }) => {
    qc.setQueryData(localAppKeys.one(orgId, app.id), app);
    void qc.invalidateQueries({ queryKey: localAppKeys.list(orgId) });
    void qc.invalidateQueries({ queryKey: ["org", orgId, "local-apps", "doc", app.id] });
    // The catalog alone: a page someone is looking at isn't read again under them.
    void qc.invalidateQueries({
      queryKey: keys.marketplace(orgId),
      predicate: (q) => typeof q.queryKey[3] !== "string" || !q.queryKey[3].startsWith("app"),
    });
  };
}

export function useInstallMarketplaceApp(orgId: string) {
  const api = useApi();
  const onSuccess = useAppChanged(orgId);
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ itemId, input }: { itemId: string; input: { shared: boolean; version: number } }) =>
      api.marketplace.installApp(orgId, itemId, input),
    onSuccess,
  });
}

export function useUpdateMarketplaceApp(orgId: string) {
  const api = useApi();
  const onSuccess = useAppChanged(orgId);
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ appId, version }: { appId: string; version: number }) =>
      api.marketplace.updateApp(orgId, appId, { version }),
    onSuccess,
  });
}

export function useSendMarketplaceApp(orgId: string) {
  const api = useApi();
  const onSuccess = useAppChanged(orgId);
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ appId, input }: { appId: string; input: PublishMarketplaceAppInput }) =>
      api.marketplace.sendApp(orgId, appId, input),
    onSuccess,
  });
}

export function useTakeMarketplaceAppBack(orgId: string) {
  const api = useApi();
  const onSuccess = useAppChanged(orgId);
  return useMutation({
    meta: { silent: true },
    mutationFn: (appId: string) => api.marketplace.takeAppBack(orgId, appId),
    onSuccess,
  });
}
