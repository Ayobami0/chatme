import { queryKeys } from "@core/query/keys";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { track } from "@core/analytics";
import { describeFailure } from "@core/analytics/errors";
import { ConversationService } from "@services/conversation";
import { isStaleSession } from "@core/network/errors";
import { trackConfirmedMessages } from "../analytics/send-tracking";
import {
  mergeLatestPage,
  mergeOlderPage,
  MessageWindow,
} from "../utils/reconcile-messages";

const PAGE_SIZE = 30;

/** History failures already reported, so a remount showing the same error doesn't repeat it. */
const reportedFailures = new Set<string>();

function trackHistoryFailure(loadKind: "initial" | "older_page" | "refresh", error: unknown) {
  const { error_code, retryable } = describeFailure(error);
  track("history_load_failed", { load_kind: loadKind, error_code, retryable });
}

/**
 * The conversation's cached message window. Refetches merge the newest page into the
 * cache (see `mergeLatestPage`); `fetchOlder` pages backwards with the stored cursor.
 */
export function useConversationMessages(conversationId?: string) {
  const queryClient = useQueryClient();
  const key = queryKeys.messages(conversationId);
  const [isFetchingOlder, setIsFetchingOlder] = useState(false);
  const [olderError, setOlderError] = useState<Error | null>(null);

  const query = useQuery({
    queryKey: key,
    queryFn: async (): Promise<MessageWindow> => {
      const page = await ConversationService.getConversationMessages(conversationId!, {
        limit: PAGE_SIZE,
      });
      // A send whose response was lost is confirmed when it shows up in history.
      trackConfirmedMessages(page.items, "history");
      return mergeLatestPage(queryClient.getQueryData<MessageWindow>(key), page);
    },
    enabled: Boolean(conversationId),
  });

  const olderCursor = query.data?.olderCursor ?? null;

  // Reported once per failed load (after the query's own retries), as `initial` when
  // nothing was loaded yet, otherwise `refresh` (the cached messages stay visible).
  const { error, errorUpdatedAt } = query;
  const hasData = query.data !== undefined;
  useEffect(() => {
    if (!error || isStaleSession(error) || !conversationId) return;
    const failure = `${conversationId}:${errorUpdatedAt}`;
    if (reportedFailures.has(failure)) return;
    reportedFailures.add(failure);
    trackHistoryFailure(hasData ? "refresh" : "initial", error);
  }, [error, errorUpdatedAt, hasData, conversationId]);

  /** Loads the previous page. Never rejects: failures are exposed as `olderError`. */
  const fetchOlder = useCallback(async () => {
    if (!conversationId || !olderCursor || isFetchingOlder) return;
    setIsFetchingOlder(true);
    setOlderError(null);
    try {
      const page = await ConversationService.getConversationMessages(conversationId, {
        limit: PAGE_SIZE,
        cursor: olderCursor,
      });
      queryClient.setQueryData<MessageWindow>(queryKeys.messages(conversationId), (cached) =>
        mergeOlderPage(cached, page),
      );
    } catch (error) {
      // A response for an ended session is dropped, not shown as an error.
      if (!isStaleSession(error)) {
        setOlderError(error as Error);
        trackHistoryFailure("older_page", error);
      }
    } finally {
      setIsFetchingOlder(false);
    }
  }, [conversationId, olderCursor, isFetchingOlder, queryClient]);

  return { ...query, fetchOlder, hasOlder: Boolean(olderCursor), isFetchingOlder, olderError };
}
