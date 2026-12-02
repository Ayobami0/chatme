import { queryKeys } from "@core/query/keys";
import { ConversationModel, MessageModel } from "@shared/types/models";
import { QueryClient } from "@tanstack/react-query";
import {
  isSameMessage,
  MessageWindow,
  reconcileMessages,
  withLatestMessage,
} from "../utils/reconcile-messages";

/**
 * Merges authoritative messages (send responses, socket events) into a loaded
 * conversation and refreshes the conversation previews. A conversation that hasn't
 * been loaded yet is left alone; opening it fetches the latest page.
 *
 * Previews are built from the revision the window accepted, not the raw incoming
 * copy, so the window and both conversation lists always agree.
 */
export function applyMessages(
  queryClient: QueryClient,
  conversationId: string,
  messages: MessageModel[],
) {
  if (messages.length === 0) return;

  let accepted = messages;
  queryClient.setQueryData<MessageWindow>(queryKeys.messages(conversationId), (current) => {
    if (!current) return current;
    const items = reconcileMessages(current.items, messages);
    accepted = messages.map((m) => items.find((item) => isSameMessage(item, m)) ?? m);
    return { ...current, items };
  });

  const newest = accepted.reduce((a, b) =>
    Date.parse(a.createdAt) >= Date.parse(b.createdAt) ? a : b,
  );
  for (const key of [queryKeys.conversations, queryKeys.archivedConversations]) {
    queryClient.setQueryData<ConversationModel[]>(key, (current) =>
      withLatestMessage(current, newest),
    );
  }
}
