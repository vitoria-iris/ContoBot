import { useAiAccounts, useCatalog, useConnections, useCustomServers } from "@contobot/client";
import { connectedItems } from "@contobot/client/lib/connected";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "./useDirectory";

/**
 * The counts beside the workspace's rows (the narrow window's account sheet, the phone's Mais): who is in it, the apps
 * connected, how much of the AI's plan is used (its fullest window), each only once it is known (`on`: read them).
 */
export function useAccountCounts(on: boolean): { people: number; apps: number | null; fullest: number } {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  // What Apps conectados lists: the catalog's connections and the servers connected by address (a preset like
  // Instagram or Canva is one of those), the same `connectedItems` its page and an agent's "Pode usar" read.
  const connections = useConnections(org.id, on).data;
  const servers = useCustomServers(org.id, on).data;
  const catalog = useCatalog().data?.connectors;
  const apps = connections && servers ? connectedItems(connections, servers, catalog ?? []).length : null;
  const accounts = useAiAccounts(org.id, on).data?.accounts;
  const fullest = Math.max(-1, ...(accounts ?? []).flatMap((a) => (a.usage?.windows ?? []).map((w) => w.usedPercent)));
  return { people: dir.members.length + dir.agents.length, apps, fullest };
}
