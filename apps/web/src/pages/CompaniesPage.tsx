import { Button, Spinner } from "@contobot/ui";
import { Link, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthShell } from "@/components/AuthLayout";
import { useDocumentTitle } from "@/lib/desktop";
import "./companies.css";

type State =
  | { step: "confirmed" }
  | { step: "confirm" }
  | { step: "lista" }
  | { step: "delete" }
  | { step: "deleted" }
  | { step: "deleteFailed" };

/**
 * `/empresas`, only for the links already sent by email (the public form and its page are gone). `?lista=<token>`
 * confirms an address of the waiting list here (POST from this page, so a scanner that only fetches the link never
 * does). `?confirm=<token>` confirms a company request, `?delete=<token>` is the person's own erasure, which this page
 * asks about and erases on a POST, never on the open.
 */
export function CompaniesPage() {
  const { t } = useTranslation();
  const {
    confirm,
    lista,
    delete: deleteToken,
  } = useSearch({ strict: false }) as { confirm?: string; lista?: string; delete?: string };
  useDocumentTitle(t("companies.page.privacy"));
  const [state, setState] = useState<State>(
    lista ? { step: "lista" } : confirm ? { step: "confirm" } : { step: "delete" },
  );

  return (
    <AuthShell languages={false}>
      <div className="companies">
        {state.step === "lista" && lista ? (
          <ConfirmRequest token={lista} path="/api/waitlist/confirm" onDone={() => setState({ step: "confirmed" })} />
        ) : state.step === "confirm" && confirm ? (
          <ConfirmRequest
            token={confirm}
            path="/api/companies/confirm"
            onDone={() => setState({ step: "confirmed" })}
          />
        ) : state.step === "delete" && deleteToken ? (
          <DeleteRequest
            token={deleteToken}
            onDeleted={() => setState({ step: "deleted" })}
            onFailed={() => setState({ step: "deleteFailed" })}
          />
        ) : state.step === "confirmed" ? (
          <header className="companies__head">
            <h1 className="auth__title">{t("companies.landing.join.confirmedTitle")}</h1>
            <p className="auth__lead">{t("companies.landing.join.confirmedLead")}</p>
          </header>
        ) : (
          <DeleteOutcome failed={state.step === "deleteFailed"} />
        )}
      </div>
    </AuthShell>
  );
}

/** The way out once a link's answer is on screen. */
function SignIn() {
  const { t } = useTranslation();
  return (
    <div className="companies__done">
      <Button asChild variant="primary">
        <Link to="/login">{t("companies.landing.nav.signIn")}</Link>
      </Button>
    </div>
  );
}

/**
 * The delete link's page: it asks first, then erases on a POST to `/api/companies/delete` (a scanner that only fetches
 * the link deletes nothing). An unknown or expired link says so.
 */
function DeleteRequest({ token, onDeleted, onFailed }: { token: string; onDeleted: () => void; onFailed: () => void }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);

  const erase = async () => {
    if (pending) return;
    setPending(true);
    try {
      const res = await fetch("/api/companies/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (res.ok) onDeleted();
      else onFailed();
    } catch {
      onFailed();
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <header className="companies__head">
        <h1 className="auth__title">{t("companies.page.deleteTitle")}</h1>
        <p className="auth__lead">{t("companies.page.deleteLead")}</p>
      </header>
      <div className="companies__done">
        <Button variant="danger" onClick={erase} loading={pending} disabled={pending}>
          {t("companies.page.deleteConfirm")}
        </Button>
      </div>
    </>
  );
}

/** What the delete link answered: erased, or a link that no longer works. */
function DeleteOutcome({ failed }: { failed: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <header className="companies__head">
        <h1 className="auth__title">
          {failed ? t("companies.page.deleteFailedTitle") : t("companies.page.deletedTitle")}
        </h1>
        <p className="auth__lead">{failed ? t("companies.page.deleteFailedLead") : t("companies.page.deletedLead")}</p>
      </header>
      <SignIn />
    </>
  );
}

/**
 * The confirmation link's page: it confirms the address on open (POST, so a scanner that only fetches the URL sends
 * nothing), then says it is with the team. An unknown or expired link says so.
 */
function ConfirmRequest({
  token,
  path,
  onDone,
}: {
  token: string;
  path: "/api/waitlist/confirm" | "/api/companies/confirm";
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(true);
  // The confirm runs once per token, whatever renders the parent does (its `onDone` is a new function each time).
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
        if (!live) return;
        if (res.ok) done.current();
        else setFailed(true);
      } catch {
        if (live) setFailed(true);
      } finally {
        if (live) setPending(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [token, path]);

  return (
    <>
      <header className="companies__head">
        <h1 className="auth__title">
          {failed ? t("companies.page.confirmFailedTitle") : t("companies.page.confirmTitle")}
        </h1>
        {!failed && <p className="auth__lead">{t("companies.page.confirmLead")}</p>}
      </header>
      {failed ? <SignIn /> : pending && <Spinner />}
    </>
  );
}
