import { Stack } from "expo-router";
import { useTranslation } from "react-i18next";

/**
 * The signed-in app's root, under every pushed screen: the conversations alone (docs/adr/doug-0247-one-list-home.md).
 * There is no tab bar: Gestão, Revisão, Ferramentas and Resumo open from the menu behind the person's face, pushed as
 * any other screen. The group keeps its name because links, the launch and the way back name it as their anchor.
 */
export default function RootLayout() {
  const { t } = useTranslation();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: "transparent" } }}>
      <Stack.Screen name="(home)" options={{ title: t("mobile.vidro.place.chats") }} />
    </Stack>
  );
}
