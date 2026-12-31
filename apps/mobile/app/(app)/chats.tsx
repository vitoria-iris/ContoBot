import { Redirect } from "expo-router";

/** `/chats`, the old Conversas tab: links that name it open the conversations, now the home. */
export default function ChatsRoute() {
  return <Redirect href="/" />;
}
