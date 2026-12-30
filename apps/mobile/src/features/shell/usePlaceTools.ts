import { labShape } from "@contobot/client/lib/simple-mode";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { type ToolShown, useAllTools } from "../chats/AllSheet";
import { usePortalPlaced, usePortalWords } from "../portal/hooks";
import { useReviewWords } from "../review/media";
import { useTasksUnreadMarks } from "../shared/queries";
import { toolTiles } from "./tools";
import { useWorkCounts } from "./useTabPlaces";

/**
 * The tools Mais and its "Ver todas" show, in order, named and counted. Gestão is there in every workspace of a server
 * with an approval portal, as its tab was: where it isn't this one's it opens "Em breve", with no count. Revisão too,
 * whatever an admin hid. The team's notes come in the lab's shape.
 */
export function usePlaceTools(): ToolShown[] {
  const { t } = useTranslation();
  const lab = labShape(useOrg().org);
  const { tools } = useAllTools({ whatsappCount: true });
  const placed = usePortalPlaced();
  const portal = usePortalWords().title;
  const review = useReviewWords().title;
  const waits = useWorkCounts();
  const { mentions } = useTasksUnreadMarks();
  return useMemo(() => {
    const own: ToolShown[] = [
      ...(placed
        ? [{ key: "portal" as const, href: "/portal", icon: "flag" as const, label: portal, count: waits.portal }]
        : []),
      { key: "review", href: "/reviews", icon: "play", label: review, count: waits.review },
      ...tools
        .filter((tool) => tool.key !== "portal" && tool.key !== "review")
        .map((tool) => (tool.key === "issues" && mentions > 0 ? { ...tool, mentions } : tool)),
      ...(lab
        ? [{ key: "memory" as const, href: "/notes", icon: "brain" as const, label: t("phoneNav.notes"), count: 0 }]
        : []),
    ];
    return toolTiles(own, lab);
  }, [tools, lab, placed, portal, review, waits.portal, waits.review, mentions, t]);
}
