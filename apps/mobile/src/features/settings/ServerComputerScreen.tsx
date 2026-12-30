import { useHostComputerOn, useMe } from "@contobot/client";
import { errorCode, errorText, REAUTH_PASSWORD } from "@contobot/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, Locked, Text, useToast } from "@/ui";
import { PasswordField } from "@/ui/auth/PasswordField";
import { router } from "@/ui/navigation";
import { errorHaptic, goBack, successHaptic } from "../shared/parts";
import { Gap, SettingsPage } from "./parts";

/**
 * Turning on this server's own computer (docs/adr/doug-0247-server-computer-switch.md): only whoever installed the
 * server gets here, and gives their password again, since agents will run on the machine that holds the data.
 */
export function ServerComputerScreen() {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId } = useOrg();
  const none = useMe().data?.user.hasPassword === false;
  const turnOn = useHostComputerOn(orgId);
  const [password, setPassword] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const busy = turnOn.isPending;
  const submit = () => {
    if (busy || !password) return;
    turnOn.mutate(password, {
      onSuccess: () => {
        successHaptic();
        toast({ title: t("machines.host.used"), icon: "check" });
        goBack();
      },
      onError: (err) => {
        errorHaptic();
        if (errorCode(err) === REAUTH_PASSWORD) setPassword("");
        setRefused(errorText(t, err));
      },
    });
  };
  return (
    <SettingsPage title={t("machines.host.label")} locked={busy}>
      <Gap />
      <View style={styles.body}>
        <Text variant="body" tone="ink2">
          {t("machines.host.useText")}
        </Text>
        {none ? (
          <>
            <Text variant="body" tone="ink2">
              {t("machines.host.addPassword")}
            </Text>
            <Button variant="secondary" label={t("shell.addPassword")} onPress={() => router.push("/me/password")} />
          </>
        ) : (
          <>
            <Locked when={busy}>
              <PasswordField
                label={t("proof.password")}
                value={password}
                onChangeText={(value) => {
                  setPassword(value);
                  setRefused(null);
                }}
                onSubmitEditing={submit}
              />
            </Locked>
            {refused ? (
              <Text variant="small" tone="danger" accessibilityLiveRegion="polite">
                {refused}
              </Text>
            ) : null}
            <Button
              label={t("machines.host.turnOn")}
              variant="primary"
              wide
              loading={busy}
              disabled={!password || busy}
              onPress={submit}
            />
          </>
        )}
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({ body: { gap: 12 } });
