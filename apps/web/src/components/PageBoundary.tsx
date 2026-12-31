import { ErrorBoundary } from "@contobot/client/lib/error-boundary";
import { type ErrorComponentProps, isNotFound, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ErrorScreen } from "@/components/ErrorScreen";

/**
 * Round the workspace's pages: one that breaks shows the crash screen in its own place, the sidebar and a call going on
 * beside it. Going to another page draws again. The key is the page the router shows, never the address it is heading
 * to: that one changes while the broken page is still the one drawn, which would only break again and stay. A page that
 * isn't there is no crash: it goes on up to the root's own screen.
 */
export function PageBoundary({ children }: { children: ReactNode }) {
  const page = useRouterState({
    select: (s) => {
      const match = s.matches.at(-1);
      return match ? `${match.id} ${JSON.stringify(match.search)}` : "";
    },
  });
  return (
    <ErrorBoundary
      resetKey={page}
      fallback={(error, reset) => {
        if (isNotFound(error)) throw error;
        return <ErrorScreen key={page} inShell error={error as ErrorComponentProps["error"]} reset={reset} />;
      }}
    >
      {children}
    </ErrorBoundary>
  );
}
