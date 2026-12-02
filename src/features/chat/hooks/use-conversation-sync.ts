import { useRealtime } from "@components";
import { MessageModel } from "@shared/types/models";
import { useQueryClient } from "@tanstack/react-query";
import { isStaleSession } from "@core/network/errors";
import { useEffect, useRef } from "react";
import { useConversationMessages } from "../query";
import { applyMessages } from "../query/message-cache";
import { trackSendConfirmed } from "../analytics/send-tracking";

const NO_MESSAGES: MessageModel[] = [];

/**
 * Keeps one conversation's history current: the cached window, live socket messages
 * (including the user's own, so a send whose HTTP response was lost still reconciles),
 * and a catch-up fetch after every reconnect.
 */
export function useConversationSync(conversationId: string) {
  const queryClient = useQueryClient();
  const { socket, status, reconcileVersion } = useRealtime();
  const messagesQuery = useConversationMessages(conversationId);
  const { refetch } = messagesQuery;

  useEffect(() => {
    if (!socket || status !== "connected") return;

    const onMessage = (message: MessageModel) => {
      if (message.conversationId !== conversationId) return;
      applyMessages(queryClient, conversationId, [message]);
      // The socket echo of this device's own send confirms it too (deduplicated).
      trackSendConfirmed(message, "socket");
    };

    socket.on("message.created", onMessage);
    return () => {
      socket.off("message.created", onMessage);
    };
  }, [socket, status, conversationId, queryClient]);

  // `reconcileVersion` bumps on every (re)connect; fetch what was missed while away.
  const initialVersion = useRef(reconcileVersion);
  useEffect(() => {
    if (reconcileVersion !== initialVersion.current) void refetch();
  }, [reconcileVersion, refetch]);

  // Only a failure with nothing cached is a history error: if a later refresh fails,
  // the cached messages stay on screen. An ended session's response is not an error.
  const historyError =
    messagesQuery.isError && !messagesQuery.data && !isStaleSession(messagesQuery.error)
      ? messagesQuery.error
      : null;

  return {
    messages: messagesQuery.data?.items ?? NO_MESSAGES,
    historyError,
    retryHistory: refetch,
    isFetching: messagesQuery.isFetching,
    isLoading: messagesQuery.isPending,
    hasOlder: messagesQuery.hasOlder,
    isFetchingOlder: messagesQuery.isFetchingOlder,
    olderError: messagesQuery.olderError,
    fetchOlder: messagesQuery.fetchOlder,
    reconcileVersion,
  };
}
