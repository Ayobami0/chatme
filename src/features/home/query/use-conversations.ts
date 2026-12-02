import { queryKeys } from "@core/query/keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ConversationService } from "@services/conversation";
import { trackSettingChanged } from "../analytics";
import { MuteConversationDto } from "@shared/types/api";

export function useConversations() {
  const queryClient = useQueryClient();

  const conversationsQuery = useQuery({
    queryKey: queryKeys.conversations,
    queryFn: async () => {
      const response = await ConversationService.getConversations();
      return response.items;
    },
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
    void queryClient.invalidateQueries({ queryKey: queryKeys.archivedConversations });
  };

  const pinMutation = useMutation({
    mutationFn: (id: string) => ConversationService.pinConversation(id),
    onSuccess: () => {
      trackSettingChanged("pin", true);
      invalidate();
    },
  });

  const unpinMutation = useMutation({
    mutationFn: (id: string) => ConversationService.unpinConversation(id),
    onSuccess: () => {
      trackSettingChanged("pin", false);
      invalidate();
    },
  });

  const archiveMutation = useMutation({
    mutationFn: (id: string) => ConversationService.archiveConversation(id),
    onSuccess: () => {
      trackSettingChanged("archive", true);
      invalidate();
    },
  });

  const unarchiveMutation = useMutation({
    mutationFn: (id: string) => ConversationService.unarchiveConversation(id),
    onSuccess: () => {
      trackSettingChanged("archive", false);
      invalidate();
    },
  });

  const muteMutation = useMutation({
    mutationFn: (args: string | { id: string; data?: MuteConversationDto }) => {
      const id = typeof args === "string" ? args : args.id;
      const data = typeof args === "string" ? { duration: "always" as const } : (args.data ?? { duration: "always" as const });
      return ConversationService.muteConversation(id, data);
    },
    onSuccess: () => {
      trackSettingChanged("mute", true);
      invalidate();
    },
  });

  const unmuteMutation = useMutation({
    mutationFn: (id: string) => ConversationService.unmuteConversation(id),
    onSuccess: () => {
      trackSettingChanged("mute", false);
      invalidate();
    },
  });

  return {
    conversationsQuery,
    conversations: conversationsQuery.data,
    pinMutation,
    unpinMutation,
    archiveMutation,
    unarchiveMutation,
    muteMutation,
    unmuteMutation,
  };
}
