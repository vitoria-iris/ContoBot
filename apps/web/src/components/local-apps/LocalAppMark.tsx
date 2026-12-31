import { Icon, type IconName } from "@contobot/ui";

const STARTER_ICON: Readonly<Record<string, IconName>> = {
  la_starter_ledger__: "wallet",
  la_starter_cohorts_: "chart",
  la_starter_fleet___: "calendar",
  la_starter_bigtable: "list",
};

/** Neutral monochrome squircle emblem for a Mini-App card or window header (no hardcoded accent colors). */
export function LocalAppMark({
  appId,
  name,
  starter,
  size = 36,
}: {
  appId: string;
  name: string;
  starter?: boolean;
  size?: number;
}) {
  const starterIcon = STARTER_ICON[appId];
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "";
  const iconSize = size >= 36 ? 17 : 14;

  return (
    <span
      className={starter ? "la-mark la-mark--sample" : "la-mark"}
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(11, Math.round(size * 0.42)),
      }}
    >
      {starterIcon ? (
        <Icon name={starterIcon} size={iconSize} />
      ) : starter ? (
        <Icon name="layers" size={iconSize} />
      ) : (
        initial || <Icon name="layers" size={iconSize} />
      )}
    </span>
  );
}
