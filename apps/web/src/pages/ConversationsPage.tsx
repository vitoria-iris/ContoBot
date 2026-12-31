import { Inbox } from "@/components/inbox/Inbox";
import { PickConversation } from "@/components/inbox/PickConversation";
import { useNavDrawer } from "@/components/NavDrawer";
import { HomeRoster } from "@/components/widgets/HomeRoster";

/**
 * Conversas: on a narrow window, the one list a phone's browser opens on (docs/adr/doug-0248-one-list-browser.md); on a
 * tablet the list is already beside the page. A wide window's sidebar holds them, and this lists them plainly.
 */
export function ConversationsPage() {
  const drawer = useNavDrawer();
  if (drawer?.compact) return <Inbox />;
  if (drawer?.oneList === "side") return <PickConversation />;
  return (
    <div className="page page--list">
      <HomeRoster listLooseAgents />
    </div>
  );
}
