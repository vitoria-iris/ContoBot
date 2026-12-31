import { useAuthConfig, useHostComputer, useHostComputerOn, useMachines, useMe } from "@contobot/client";
import { errorCode, errorText, REAUTH_PASSWORD } from "@contobot/client/lib/errors";
import { can } from "@contobot/client/lib/permissions";
import {
  Alert,
  Button,
  Card,
  ComputerPortrait,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  List,
  Locked,
  Switch,
} from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AddPasswordDialog } from "@/components/AddPassword";
import { HelpLink } from "@/components/HelpLink";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * This server's own computer (`HOST_COMPUTER_TOKEN`), on or off in this workspace
 * (docs/adr/doug-0247-server-computer-switch.md). Whoever installed the server turns it on, giving their password
 * again; an admin may turn it off. It installs nothing: a server with none says how to make it one.
 */
export function ServerComputerCard({ onTurnOff }: { onTurnOff: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const machine = (useMachines(org.id).data ?? []).find((m) => m.kind === "host");
  const host = useHostComputer(org.id);
  const auth = useAuthConfig();
  const [turningOn, setTurningOn] = useState(false);
  const label = t("machines.host.label");
  const state = host.data;
  if (!state) {
    // Only while sign-up is closed: with open sign-up the server refuses one.
    if (!host.isSuccess || !can(org, "configure") || auth.data?.signupOpen !== false) return null;
    return (
      <Card aria-label={label}>
        <p className="small" style={{ margin: 0 }}>
          <Trans
            i18nKey="computers.hostMissing"
            components={{ guide: <HelpLink slug="install-on-a-server" section="computers" /> }}
          />
        </p>
      </Card>
    );
  }
  const { on, canTurnOn } = state;
  const mayTurn = on ? machine?.canManage === true : canTurnOn;
  // On, the list already shows it to whoever can't change it.
  if (on && !mayTurn) return null;
  return (
    <Card aria-label={label}>
      <List className="machine-list" aria-label={label}>
        <div className="ac-list__row machine-row ac-mediarow">
          <span className="machine-row__pic ac-mediarow__face">
            <ComputerPortrait kind="linux" state={on && machine?.online ? "online" : "offline"} />
          </span>
          <span className="ac-mediarow__head">
            <b className="list-title machine-row__name">{label}</b>
          </span>
          <span className="ac-mediarow__body small muted">
            {on ? t("machines.host.onText") : t("machines.host.offText")}
            {!on && !canTurnOn && ` ${t("machines.host.onlyOwner")}`}
            {on && canTurnOn && (
              <>
                {" "}
                <Link
                  className="ac-link"
                  to="/org/$orgId/settings/devices/$deviceId"
                  params={{ orgId: org.id, deviceId: state.machineId }}
                >
                  {t("machines.host.who")}
                </Link>
              </>
            )}
          </span>
          <span className="ac-mediarow__end">
            <Switch
              checked={on}
              disabled={!mayTurn}
              aria-label={label}
              onCheckedChange={(next) => (next ? setTurningOn(true) : onTurnOff())}
            />
          </span>
        </div>
      </List>
      <TurnOnDialog open={turningOn} onClose={() => setTurningOn(false)} />
    </Card>
  );
}

/** Turning it on takes the password again: agents will run on the machine that holds the data. */
function TurnOnDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const none = useMe().data?.user.hasPassword === false;
  const turnOn = useHostComputerOn(org.id);
  const [password, setPassword] = useState("");
  const [adding, setAdding] = useState(false);
  const { reset } = turnOn;
  useEffect(() => {
    if (!open) return;
    setPassword("");
    reset();
  }, [open, reset]);
  const wrong = errorCode(turnOn.error) === REAUTH_PASSWORD;
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => !o && onClose()}
        title={t("machines.host.useTitle")}
        description={t("machines.host.useText")}
        closeLabel={t("common.close")}
        width={460}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (none || !password || turnOn.isPending) return;
            turnOn.mutate(password, {
              onSuccess: () => {
                toast.show(t("machines.host.used"));
                onClose();
              },
              onError: () => setPassword(""),
            });
          }}
        >
          <Locked when={turnOn.isPending}>
            <DialogBody>
              {none ? (
                <p className="small" style={{ margin: 0 }}>
                  {t("machines.host.addPassword")}
                </p>
              ) : (
                <Field label={t("proof.password")} error={wrong ? errorText(t, turnOn.error) : undefined}>
                  <Input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </Field>
              )}
              {turnOn.error && !wrong && <Alert>{errorText(t, turnOn.error)}</Alert>}
            </DialogBody>
          </Locked>
          <DialogFooter>
            <Button type="button" onClick={onClose} disabled={turnOn.isPending}>
              {t("common.cancel")}
            </Button>
            {none ? (
              <Button type="button" variant="primary" onClick={() => setAdding(true)}>
                {t("shell.addPassword")}
              </Button>
            ) : (
              <Button
                type="submit"
                variant="primary"
                loading={turnOn.isPending}
                disabled={!password || turnOn.isPending}
              >
                {t("machines.host.turnOn")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </Dialog>
      <AddPasswordDialog open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
