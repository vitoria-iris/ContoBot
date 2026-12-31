import { useCaptchaSettings, useSetCaptcha } from "@contobot/client";
import { clockAt } from "@contobot/client/lib/format";
import { can } from "@contobot/client/lib/permissions";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, useToast } from "@/ui";
import { AgentFace } from "../shared/Face";
import { pickOne } from "../shared/PickerSheet";
import { Gap } from "./parts";

/**
 * Geral: the agents that may answer a captcha in their own browser (docs/adr/doug-0252-agents-answer-captchas.md), the
 * web's card on the phone. Off until an owner or administrator turns it on and chooses each one; only they see it, and
 * a server from before it shows nothing.
 */
export function CaptchaSection() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const view = useCaptchaSettings(orgId, org ? can(org, "administrator") : false).data;
  const set = useSetCaptcha(orgId);
  const [history, setHistory] = useState(false);
  if (!view) return null;
  const change = (input: Parameters<typeof set.mutate>[0]) =>
    set.mutate(input, { onError: () => toast({ title: t("captcha.failed"), icon: "x" }) });
  const title = t("captcha.title");
  const allowed = view.agents.filter((a) => a.allowed);
  const others = view.agents.filter((a) => !a.allowed);
  const choose = async () => {
    const agentId = await pickOne({
      title: t("captcha.choose"),
      note: t("captcha.risk"),
      options: others.map((a) => ({ key: a.id, label: a.name, leading: { kind: "agent", agentId: a.id } })),
    });
    if (agentId) change({ agentId, allowed: true });
  };
  return (
    <>
      <Gap />
      <GroupedHeader hint={{ name: t("common.about", { label: title }), text: t("captcha.help") }}>
        {title}
      </GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="shield"
          label={t("captcha.switch")}
          labelLines={0}
          sub={t("captcha.risk")}
          subLines={0}
          toggle={view.enabled}
          disabled={set.isPending}
          onPress={() => change({ enabled: !view.enabled })}
        />
        {view.enabled
          ? allowed.map((a) => (
              <GroupedRow
                key={a.id}
                leading={<AgentFace agentId={a.id} size={32} live={false} />}
                label={a.name}
                remove={{
                  label: t("captcha.removeAgent", { name: a.name }),
                  onPress: () => change({ agentId: a.id, allowed: false }),
                }}
              />
            ))
          : null}
        {view.enabled && others.length > 0 ? (
          <GroupedRow icon="plus" label={t("captcha.choose")} disabled={set.isPending} onPress={() => void choose()} />
        ) : null}
        {view.history.length > 0 ? (
          <GroupedRow
            icon="clock"
            label={t("captcha.history")}
            expanded={history}
            onPress={() => setHistory((open) => !open)}
          />
        ) : null}
        {history
          ? view.history.map((h) => (
              <GroupedRow
                key={h.id}
                leading={<AgentFace agentId={h.agentId} size={32} live={false} />}
                label={h.site}
                labelLines={0}
                sub={`${h.agentName} · ${clockAt(i18n.language, h.at)}`}
                subLines={0}
                belowText={t(`captcha.result.${h.result}`)}
              />
            ))
          : null}
      </GroupedList>
      {view.enabled && allowed.length === 0 ? <GroupedFooter>{t("captcha.none")}</GroupedFooter> : null}
    </>
  );
}
