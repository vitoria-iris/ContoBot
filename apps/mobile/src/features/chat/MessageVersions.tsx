import { type Message, newClientId, useEditMessage, useShowVersion } from "@contobot/client";
import { errorText } from "@contobot/client/lib/errors";
import { versionsOfMessage } from "@contobot/client/lib/message-versions";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { IconButton, Text, useToast } from "@/ui";
import { useOrgId } from "../shared/hooks";
import { PromptForm } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";

/** The pencil's sheet (docs/adr/doug-0225-message-versions.md): my last message's words, sent again as a new version. */
export function EditMessageSheet({ message }: { message: Message }) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const toast = useToast();
  const edit = useEditMessage(useOrgId());
  // One per sheet: a second tap, or a try after a lost answer, sends nothing twice.
  const [clientId] = useState(newClientId);
  const send = async (body: string) => {
    if (body === message.body.trim()) return sheet.close();
    try {
      await edit.mutateAsync({ message, body, clientId });
      sheet.close();
    } catch (error) {
      toast({ title: errorText(t, error), icon: "x" });
    }
  };
  return (
    <PromptForm
      title={t("contextMenu.editField")}
      intro={t("contextMenu.editNote")}
      placeholder={t("contextMenu.editField")}
      submitLabel={t("contextMenu.editSend")}
      icon="send"
      initial={message.body}
      onSubmit={send}
    />
  );
}

/**
 * Under my own message, the arrows where it has other versions. The pencil is the message's menu's ("Editar e reenviar",
 * a long press): a button under every last message was one more thing on a quiet screen.
 */
export function MessageVersionsRow({ message, end }: { message: Message; end: boolean }) {
  const versions = versionsOfMessage(message.meta);
  if (message.local || !versions) return null;
  return (
    <View style={[styles.row, end && styles.end]}>
      <Arrows message={message} number={versions.number} count={versions.count} />
    </View>
  );
}

function Arrows({ message, number, count }: { message: Message; number: number; count: number }) {
  const { t } = useTranslation();
  const toast = useToast();
  const show = useShowVersion(useOrgId());
  const go = (to: number) =>
    show.mutate({ message, number: to }, { onError: (error) => toast({ title: errorText(t, error), icon: "x" }) });
  return (
    <View style={styles.arrows}>
      <View style={number <= 1 ? styles.off : undefined}>
        <IconButton
          icon="back"
          small
          label={t("contextMenu.versionPrevious")}
          disabled={show.isPending || number <= 1}
          onPress={() => go(number - 1)}
        />
      </View>
      <Text variant="caption" tone="muted" accessibilityLabel={t("contextMenu.versionOf", { number, count })}>
        {number}/{count}
      </Text>
      <View style={number >= count ? styles.off : undefined}>
        <IconButton
          icon="right"
          small
          label={t("contextMenu.versionNext")}
          disabled={show.isPending || number >= count}
          onPress={() => go(number + 1)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // 12 apart: two 32 buttons' 44 targets never cover each other.
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  end: { justifyContent: "flex-end" },
  off: { opacity: 0.4 },
  arrows: { flexDirection: "row", alignItems: "center", gap: 4 },
});
