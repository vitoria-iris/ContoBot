import { useAgents, useCaptchaSettings, useSetCaptcha } from "@contobot/client";
import { clockAt } from "@contobot/client/lib/format";
import { can } from "@contobot/client/lib/permissions";
import { Button, Card, CardHeader, Dialog, DialogBody, SettingNote, Switch } from "@contobot/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentPickerDialog } from "@/components/agents/AgentPickerDialog";
import { PrefRow } from "@/components/NoticePrefs";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * Configurações › Geral: the agents that may answer a captcha in their own browser
 * (docs/adr/doug-0252-agents-answer-captchas.md), off until an owner or administrator turns it on and chooses each one.
 * Only they see it, and a server from before it shows nothing.
 */
export function CaptchaCard() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const view = useCaptchaSettings(org.id, can(org, "administrator")).data;
  const agents = useAgents(org.id).data ?? [];
  const set = useSetCaptcha(org.id);
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const [history, setHistory] = useState(false);
  if (!view) return null;
  const change = (input: Parameters<typeof set.mutate>[0]) =>
    set.mutate(input, { onError: () => toast.show(t("captcha.failed"), "error") });
  const title = t("captcha.title");
  const allowed = view.agents.filter((a) => a.allowed);
  const others = new Set(view.agents.filter((a) => !a.allowed).map((a) => a.id));
  const choices = agents.filter((a) => others.has(a.id));
  return (
    <Card aria-labelledby="sec-captcha">
      <CardHeader
        id="sec-captcha"
        icon="shield"
        title={title}
        hint={{ name: t("common.about", { label: title }), text: t("captcha.help") }}
        action={
          view.enabled &&
          choices.length > 0 && (
            <Button size="sm" icon="plus" onClick={() => setPicking(true)}>
              {t("captcha.choose")}
            </Button>
          )
        }
      />
      <div className="settings-rows">
        <PrefRow
          id="captcha-on"
          icon="globe"
          label={t("captcha.switch")}
          status={t("captcha.risk")}
          control={
            <Switch
              checked={view.enabled}
              onCheckedChange={(enabled) => change({ enabled })}
              disabled={set.isPending}
              aria-label={t("captcha.switch")}
            />
          }
        />
        {view.enabled &&
          allowed.map((a) => (
            <PrefRow
              key={a.id}
              id={`captcha-agent-${a.id}`}
              lead={<AgentAvatar agentId={a.id} name={a.name} size="sm" />}
              label={a.name}
              control={
                <Switch
                  checked
                  onCheckedChange={() => change({ agentId: a.id, allowed: false })}
                  disabled={set.isPending}
                  aria-label={a.name}
                />
              }
            />
          ))}
        {view.history.length > 0 && (
          <PrefRow id="captcha-history" icon="clock" label={t("captcha.history")} onOpen={() => setHistory(true)} />
        )}
      </div>
      {view.enabled && allowed.length === 0 && (
        <SettingNote icon="person" quiet>
          {t("captcha.none")}
        </SettingNote>
      )}
      <AgentPickerDialog
        open={picking}
        onClose={() => setPicking(false)}
        agents={choices}
        value={undefined}
        onPick={(agentId) => change({ agentId, allowed: true })}
        title={t("captcha.choose")}
        description={t("captcha.risk")}
      />
      <Dialog
        open={history}
        onOpenChange={setHistory}
        title={t("captcha.history")}
        closeLabel={t("common.close")}
        width={520}
      >
        <DialogBody>
          <Card>
            <div className="settings-rows">
              {view.history.map((h) => (
                <PrefRow
                  key={h.id}
                  id={`captcha-${h.id}`}
                  lead={<AgentAvatar agentId={h.agentId} name={h.agentName} size="sm" />}
                  label={h.site}
                  status={`${t(`captcha.result.${h.result}`)} · ${h.agentName} · ${clockAt(i18n.language, h.at)}`}
                />
              ))}
            </div>
          </Card>
        </DialogBody>
      </Dialog>
    </Card>
  );
}
