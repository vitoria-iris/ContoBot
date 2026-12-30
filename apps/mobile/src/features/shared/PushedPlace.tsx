import type { ReactElement, ReactNode } from "react";
import type { RefreshControlProps } from "react-native";
import { StyleSheet, View } from "react-native";
import { type HeaderAction, IconButton } from "@/ui";
import { SmallSearchField, type TabSearch } from "../shell/TabScreen";
import { PushedLargeTitle } from "./PushedLargeTitle";

/**
 * A place that was a tab and is now pushed from Mais (Gestão, Revisão, every tool): its title and small search as the
 * tab had them, its buttons in the bar beside the way back, what filters it under the title.
 */
export function PushedPlace({
  title,
  actions = [],
  find,
  below,
  refreshControl,
  children,
}: {
  title: string;
  actions?: readonly HeaderAction[];
  find?: TabSearch & { placeholder: string };
  below?: ReactNode;
  refreshControl?: ReactElement<RefreshControlProps>;
  children?: ReactNode;
}) {
  return (
    <PushedLargeTitle
      title={title}
      keyboard={Boolean(find)}
      {...(find
        ? {
            aside: (
              <View style={styles.search}>
                <SmallSearchField value={find.query} onChangeText={find.onQuery} placeholder={find.placeholder} />
              </View>
            ),
          }
        : {})}
      {...(actions.length > 0
        ? {
            right: (
              <View style={styles.actions}>
                {actions.map((a) => (
                  <IconButton
                    key={a.label}
                    icon={a.icon}
                    label={a.label}
                    disabled={a.disabled ?? false}
                    onPress={() => a.onPress?.()}
                  />
                ))}
              </View>
            ),
          }
        : {})}
      {...(refreshControl ? { refreshControl } : {})}
    >
      {below}
      {children}
    </PushedLargeTitle>
  );
}

const styles = StyleSheet.create({
  search: { marginLeft: "auto" },
  actions: { flexDirection: "row", alignItems: "center", gap: 8 },
});
