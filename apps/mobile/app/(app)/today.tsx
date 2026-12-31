import { ChatsScreen } from "@/features/chats/ChatsScreen";

/** Resumo (`/today`), from the menu: the greeting, the day, the widgets, folders and team that used to be Início. */
export default function TodayRoute() {
  return <ChatsScreen pane="summary" />;
}
