import type { LocalAppRpcRequest, LocalAppRpcResponse } from "@contobot/client";
import { useCallback, useMemo, useRef } from "react";
import { LocalAppFrame } from "@/components/local-apps/LocalAppFrame";
import "@/components/local-apps/local-apps.css";

/**
 * A Marketplace mini-app's page, to be tried before it is added or sent (docs/adr/doug-0263-marketplace-mini-apps.md): in
 * the same isolated frame as an installed one, and answered here. What is typed stays in this tab's memory, nothing of
 * it reaches the server, and no service answers.
 */
export function AppPage({ orgId, title, html }: { orgId: string; title: string; html: string }) {
  const kept = useRef(new Map<string, unknown>());
  const doc = useMemo(() => ({ html, can: { state: true, connectors: false } }), [html]);
  const answer = useCallback(({ method, params = {} }: LocalAppRpcRequest): LocalAppRpcResponse => {
    const key = String(params.key ?? "");
    const ok = (result: unknown): LocalAppRpcResponse => ({ ok: true, result });
    if (/^(contobot|dougbot)\/state\/get$/.test(method)) return ok({ value: kept.current.get(key) ?? null });
    if (/^(contobot|dougbot)\/state\/keys$/.test(method)) return ok({ keys: [...kept.current.keys()].sort() });
    if (/^(contobot|dougbot)\/state\/set$/.test(method)) {
      if (params.value === null || params.value === undefined) kept.current.delete(key);
      else kept.current.set(key, params.value);
      return ok({ key, saved: true });
    }
    return { ok: false, error: { code: "unknown_method", message: method } };
  }, []);
  return (
    <div className="mp-apppage">
      <LocalAppFrame orgId={orgId} appId="marketplace" title={title} doc={doc} answer={answer} />
    </div>
  );
}
