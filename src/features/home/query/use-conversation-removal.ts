import { queryKeys } from "@core/query/keys";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ConversationService } from "@services/conversation";
import { ConversationModel } from "@shared/types/models";
import { getRemovalAction } from "../utils/conversation-removal";
import { track } from "@core/analytics";

const removeConversation = (conversation: ConversationModel) => {
  switch (getRemovalAction(conversation)) {
    case "remove-for-me":
      return ConversationService.removeDirectConversationForMe(conversation.id);
    case "delete-group":
      return ConversationService.deleteGroup(conversation.id);
    case "leave-group":
      return ConversationService.leaveGroup(conversation.id);
  }
};

/**
 * Removes a conversation using the action that matches its type and the user's role
 * (see `getRemovalAction`), then drops it from every local cache.
 */
export function useConversationRemoval(entryPoint: "chat_info" | "chat_list" = "chat_info") {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: removeConversation,
    onSuccess: (_, conversation) => {
      if (getRemovalAction(conversation) === "leave-group") {
        track("group_left", { entry_point: entryPoint });
      }
      const without = (list?: ConversationModel[]) =>
        list?.filter((c) => c.id !== conversation.id);

      queryClient.setQueryData(queryKeys.conversations, without);
      queryClient.setQueryData(queryKeys.archivedConversations, without);
      queryClient.removeQueries({ queryKey: queryKeys.conversation(conversation.id) });
      queryClient.removeQueries({ queryKey: queryKeys.messages(conversation.id) });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
      void queryClient.invalidateQueries({ queryKey: queryKeys.archivedConversations });
    },
  });
}
