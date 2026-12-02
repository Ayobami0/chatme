import { queryKeys } from "@core/query/keys";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ConversationService } from "@services/conversation";
import { CreateGroupConversationDto } from "@shared/types/api";
import { countBucket, track } from "@core/analytics";

export function useCreateGroup() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: CreateGroupConversationDto) =>
      ConversationService.createGroupConversation(payload),
    onSuccess: (_conversation, payload) => {
      // The create response confirms a new group (reopening a chat never reaches here).
      track("conversation_creation_confirmed", {
        conversation_type: "group",
        member_count_bucket: countBucket(payload.participantIds.length + 1),
        has_photo: Boolean(payload.avatarMediaId),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
    },
  });
}

export function useJoinConversation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ conversationId, participantIds }: { conversationId: string; participantIds: string[] }) =>
      ConversationService.addGroupMembers(conversationId, { participantIds }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
    },
  });
}

export function useCreateDirectConversation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ConversationService.createOrUpdateConversation,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
    },
  });
}

export function useUpdateGroupConversation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      conversationId,
      data,
    }: {
      conversationId: string;
      data: { name?: string; avatarMediaId?: string | null };
    }) => ConversationService.updateGroupConversation(conversationId, data),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(variables.conversationId),
      });
    },
  });
}

export function useSetGroupAvatar() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      conversationId,
      mediaId,
    }: {
      conversationId: string;
      mediaId: string;
    }) => ConversationService.setGroupAvatar(conversationId, { mediaId }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(variables.conversationId),
      });
    },
  });
}
