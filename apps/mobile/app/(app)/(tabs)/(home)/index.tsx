import { ChatsScreen } from "@/features/chats/ChatsScreen";
import { PickConversation } from "@/features/shell/PickConversation";
import { useSplit } from "@/ui/pane";

/** The conversations (`/`). On a wide screen they stand beside this pane, which waits for one to be chosen. */
export default function HomeRoute() {
  return useSplit() ? <PickConversation /> : <ChatsScreen pane="chats" />;
}
