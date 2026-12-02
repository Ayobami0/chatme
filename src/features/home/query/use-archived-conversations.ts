import { queryKeys } from "@core/query/keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ConversationService } from "@services/conversation";
import { trackSettingChanged } from "../analytics";
import { MuteConversationDto } from "@shared/types/api";

export function useArchivedConversations() {
  const queryClient = useQueryClient();

  const archivedQuery = useQuery({
    queryKey: queryKeys.archivedConversations,
    queryFn: async () => {
      const response = await ConversationService.getArchivedConversations();
      return response.items;
    },
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.archivedConversations });
    void queryClient.invalidateQueries({ queryKey: queryKeys.conversations });
  };

  const unarchiveMutation = useMutation({
    mutationFn: (id: string) => ConversationService.unarchiveConversation(id),
    onSuccess: () => {
      trackSettingChanged("archive", false);
      invalidate();
    },
  });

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
    archivedQuery,
    archivedConversations: archivedQuery.data,
    unarchiveMutation,
    pinMutation,
    unpinMutation,
    muteMutation,
    unmuteMutation,
  };
}
