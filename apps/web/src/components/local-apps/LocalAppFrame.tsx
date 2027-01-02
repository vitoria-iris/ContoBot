import type { LocalAppDocument, LocalAppRpcRequest, LocalAppRpcResponse } from "@contobot/client";
import { ApiError, useApi } from "@contobot/client";
import { errorText, knownErrorText } from "@contobot/client/lib/errors";
import { LOCAL_APP_FRAME_SANDBOX, localAppPage, parseLocalAppMessage } from "@contobot/client/lib/local-app-page";
import { Spinner } from "@contobot/ui";
import type { TFunction } from "i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePageUrl } from "@/components/artifacts/HtmlFrame";
import { useDarkTheme } from "@/lib/grow";
import { useLocalAppsWords } from "./words";

function randomToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tok_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

/** A refusal as the app's page may show it: in the person's words where we have them. */
const inWords = (t: TFunction, error: { code: string; message: string }) => ({
  ...error,
  message: knownErrorText(t, new ApiError(403, error.code, error.message)) ?? error.message,
});

/**
 * Sandboxed opaque-origin iframe host + authenticated `postMessage` RPC bridge for a Mini-App document.
 * Adapted from OpenMausBot (`src/components/published-apps/LocalAppView.tsx`, Apache-2.0).
 */
export function LocalAppFrame({
  orgId,
  appId,
  title,
  doc,
  className,
  answer,
}: {
  orgId: string;
  appId: string;
  title: string;
  doc: Pick<LocalAppDocument, "html" | "can">;
  className?: string;
  /** Answers the page in the server's place: one only looked at never reaches it. */
  answer?: (request: LocalAppRpcRequest) => LocalAppRpcResponse;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const dark = useDarkTheme();
  const w = useLocalAppsWords();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const initialThemeRef = useRef<"light" | "dark">(dark ? "dark" : "light");

  const token = useMemo(() => randomToken(), []);
  const page = useMemo(
    () =>
      localAppPage(doc.html, {
        appId,
        theme: initialThemeRef.current,
        locale: i18n.language,
        token,
        can: doc.can,
      }),
    [doc.html, doc.can, appId, i18n.language, token],
  );

  const { url, failed } = usePageUrl(page, ready);

  // Reset ready flag when the rendered HTML changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset readiness on every new document page
  useEffect(() => {
    setReady(false);
  }, [page]);

  // Forward live theme updates without reloading the iframe state.
  useEffect(() => {
    if (!ready) return;
    try {
      frameRef.current?.contentWindow?.postMessage(
        {
          contobotAppHost: 1,
          token,
          type: "theme",
          theme: dark ? "dark" : "light",
        },
        "*",
      );
    } catch {
      // Ignore postMessage failure if the frame is unmounting.
    }
  }, [dark, ready, token]);

  useEffect(() => {
    let alive = true;
    const onMessage = (ev: MessageEvent) => {
      const targetWin = frameRef.current?.contentWindow;
      if (!targetWin || ev.source !== targetWin) return;
      const msg = parseLocalAppMessage(ev.data, token);
      if (!msg) return;

      if (msg.type === "ready") {
        setReady(true);
        return;
      }
      if (msg.type === "rpc") {
        const request = { method: msg.method, params: msg.params };
        void (answer ? Promise.resolve(answer(request)) : api.localApps.rpc(orgId, appId, request)).then(
          (res) => {
            if (!alive) return;
            const payload = res.ok
              ? { contobotAppHost: 1, token, type: "rpc:res", id: msg.id, ok: true, result: res.result }
              : { contobotAppHost: 1, token, type: "rpc:res", id: msg.id, ok: false, error: inWords(t, res.error) };
            try {
              frameRef.current?.contentWindow?.postMessage(payload, "*");
            } catch {
              // Frame torn down before reply arrived.
            }
          },
          (err) => {
            if (!alive) return;
            // The app's page may show it: the request's failure in the person's words.
            const message = errorText(t, err);
            try {
              frameRef.current?.contentWindow?.postMessage(
                {
                  contobotAppHost: 1,
                  token,
                  type: "rpc:res",
                  id: msg.id,
                  ok: false,
                  error: { code: "rpc_error", message },
                },
                "*",
              );
            } catch {
              // Frame torn down before error reply arrived.
            }
          },
        );
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      alive = false;
      window.removeEventListener("message", onMessage);
    };
  }, [api, orgId, appId, token, t, answer]);

  if (failed) {
    return (
      <div className="la-frame__state">
        <p>{w.frame.failed}</p>
      </div>
    );
  }

  if (!url) {
    return (
      <div className="la-frame__state" aria-busy="true">
        <Spinner />
        <span>{w.frame.loading}</span>
      </div>
    );
  }

  return (
    <iframe
      ref={frameRef}
      className={className ?? "la-frame"}
      src={url}
      title={title}
      sandbox={LOCAL_APP_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
    />
  );
}
