import { isPersonal } from "@contobot/client/lib/workspace-mode";
import { isAppLocale, localeInfo, readyLocales } from "@contobot/i18n/locale";
import { useTranslation } from "react-i18next";
import { type SoundChoice, setSoundChoice, useSoundChoice } from "@/lib/sounds";
import { useOrg } from "@/providers/org";
import { GroupedHeader, GroupedList, GroupedRow, THEME_PREFERENCES, type ThemePreference, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { Gap, SettingsPage } from "../settings/parts";
import { pickOne } from "../shared/PickerSheet";
import { talkEntry } from "../shortcuts/native";
import { AccentChoice } from "./AccentChoice";
import { AppIconPicture, useAppIconName } from "./AppIconPage";
import { useAppIcon } from "./app-icon";
import { useLanguageChoice, useSoundLabel, useStartLabel } from "./PreferencePages";

/** Opens a screen over this page with the platform's push (back comes here). */
const open = (href: string) => router.push(href as never);

/**
 * Aparência e preferências, pushed from Mais: how the app looks and sounds, what it opens on, the phone's shortcuts,
 * who approves for you. One value per row; the look, the sounds and the language change in their row through the
 * app's picker, never a screen of their own for one pick.
 */
export function PreferencesScreen() {
  const { t, i18n } = useTranslation();
  const org = useOrg();
  const personal = isPersonal(org.org);
  const theme = useTheme();
  const appIcon = useAppIcon();
  const appIconName = useAppIconName(appIcon.icon ?? "night");
  const sounds = useSoundChoice();
  const language = useLanguageChoice();
  const styleLabel = useSoundLabel();
  const startLabel = useStartLabel();
  const soundValue = sounds === "off" ? t("mobile.me.soundsOff") : styleLabel(sounds);
  const themeValue = t(`places.settings.theme.${theme.preference}`);

  const pickSound = () => {
    const choices: SoundChoice[] = ["tactile", "sky", "pixel", "off"];
    void pickOne({
      title: t("mobile.me.sounds"),
      value: sounds,
      options: choices.map((choice) => ({
        key: choice,
        label: choice === "off" ? t("mobile.me.soundsOff") : styleLabel(choice),
      })),
    }).then((key) => {
      if (key) setSoundChoice(key as SoundChoice);
    });
  };
  const pickTheme = () => {
    void pickOne({
      title: t("mobile.me.appearance"),
      value: theme.preference,
      options: THEME_PREFERENCES.map((choice) => ({ key: choice, label: t(`places.settings.theme.${choice}`) })),
    }).then((key) => {
      if (key) theme.setPreference(key as ThemePreference);
    });
  };
  const pickLanguage = () =>
    void pickOne({
      title: t("mobile.me.language"),
      value: language.choice,
      options: readyLocales().map((l) => ({ key: l.code, label: l.native })),
      search: true,
    }).then((key) => {
      if (key) language.pick(key as Parameters<typeof language.pick>[0]);
    });

  return (
    <SettingsPage title={t("phoneNav.row.look")}>
      <Gap />
      <GroupedList>
        <GroupedRow
          key="appearance"
          icon={theme.scheme === "dark" ? "moon" : "sun"}
          tint="violeta"
          label={t("mobile.me.appearance")}
          value={themeValue}
          menu
          onPress={pickTheme}
        />
        <AccentChoice key="accent" />
        {/* The app icon (ADR 0179): only where this build carries the others. */}
        {appIcon.supported && appIcon.icon ? (
          <GroupedRow
            key="appIcon"
            leading={<AppIconPicture icon={appIcon.icon} />}
            label={t("appIcon.title")}
            value={appIconName}
            chevron
            onPress={() => open("/me/app-icon")}
          />
        ) : null}
        <GroupedRow
          key="sounds"
          icon="sound"
          tint="fucsia"
          label={t("mobile.me.sounds")}
          value={soundValue}
          menu
          onPress={pickSound}
        />
        {/* Likewise: a server from before the choice sends no `chatPrefs`. */}
        {org.org?.chatPrefs !== undefined ? (
          <GroupedRow
            key="chat"
            icon="text"
            tint="ciano"
            label={t("settings.account.chat.title")}
            chevron
            onPress={() => open("/me/chat-look")}
          />
        ) : null}
        {/* Likewise: a server from before the choice sends no `agentStyle` (ADR 0147). */}
        {org.org?.agentStyle !== undefined ? (
          <GroupedRow
            key="agentStyle"
            icon="agent"
            tint="amarelo"
            label={t("mobile.me.agentStyle")}
            labelLines={2}
            value={
              org.org.agentStyle === "technical"
                ? t("settings.account.agentStyleTechnical")
                : t("settings.account.agentStyleSimple")
            }
            chevron
            onPress={() => open("/me/agent-style")}
          />
        ) : null}
        <GroupedRow
          key="language"
          icon="globe"
          tint="turquesa"
          label={t("mobile.me.language")}
          value={isAppLocale(i18n.language) ? localeInfo(i18n.language).native : i18n.language}
          menu
          onPress={pickLanguage}
        />
      </GroupedList>
      <GroupedHeader>{t("phoneNav.groupUse")}</GroupedHeader>
      <GroupedList>
        {/* The phone's own buttons that call an agent: only a build that carries them. */}
        {talkEntry.available() ? (
          <GroupedRow
            key="shortcuts"
            icon="mic"
            tint="turquesa"
            label={t("mobile.shortcuts.title")}
            chevron
            onPress={() => open("/me/shortcuts")}
          />
        ) : null}
        {/* Who approves for me, and whom I approve for (ADR 0139); a personal workspace lists it in Settings ›
                Advanced instead (ADR 0159 §3). */}
        {personal ? null : (
          <GroupedRow
            key="approvals"
            icon="shield"
            tint="laranja"
            label={t("settings.section.approvals")}
            chevron
            onPress={() => open("/me/approvals")}
          />
        )}
        {/* A server from before the choice sends none and can't keep one (`PUT …/me/start` answers 404). */}
        {org.org?.start !== undefined ? (
          <GroupedRow
            key="start"
            icon="home"
            tint="azul"
            label={t("mobile.me.start")}
            value={startLabel}
            chevron
            onPress={() => open("/me/start")}
          />
        ) : null}
        {/* Likewise: a server from before the choice sends no `showActivity`. */}
        {org.org?.showActivity !== undefined ? (
          <GroupedRow
            key="activity"
            icon="eye"
            tint="turquesa"
            label={t("mobile.me.activity")}
            labelLines={2}
            value={org.org.showActivity ? t("mobile.me.on") : t("mobile.me.off")}
            chevron
            onPress={() => open("/me/activity")}
          />
        ) : null}
      </GroupedList>
    </SettingsPage>
  );
}
