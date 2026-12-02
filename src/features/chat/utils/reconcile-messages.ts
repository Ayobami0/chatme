import { ConversationModel, MessageModel } from "@shared/types/models";

export const isSameMessage = (a: MessageModel, b: MessageModel) =>
  a.id === b.id || (Boolean(a.clientMessageId) && a.clientMessageId === b.clientMessageId);

const byCreatedAt = (a: MessageModel, b: MessageModel) =>
  Date.parse(a.createdAt) - Date.parse(b.createdAt);

/**
 * Whether `incoming` should replace `current` (two copies of the same message).
 * `version` is the server's monotonic revision for edits, deletion and reactions,
 * so a delayed older snapshot must never overwrite a newer one:
 * - both versioned: the higher (or equal) version wins;
 * - only one versioned: the versioned server snapshot wins;
 * - neither versioned: the incoming copy wins, except it can't undo a deletion.
 */
export function isNewerRevision(current: MessageModel, incoming: MessageModel): boolean {
  const hasCurrent = typeof current.version === "number";
  const hasIncoming = typeof incoming.version === "number";

  if (hasCurrent && hasIncoming) return incoming.version! >= current.version!;
  if (hasCurrent !== hasIncoming) return hasIncoming;
  return !(current.deletedAt && !incoming.deletedAt);
}

/**
 * The single merge policy for messages from any source (HTTP page, send response,
 * socket event). Matches on server id or clientMessageId, keeps the newest revision
 * of each message (see `isNewerRevision`), and returns the list oldest-first.
 */
export function reconcileMessages(
  current: readonly MessageModel[],
  incoming: readonly MessageModel[],
): MessageModel[] {
  const result = [...current];

  for (const message of incoming) {
    const index = result.findIndex((existing) => isSameMessage(existing, message));
    if (index < 0) {
      result.push(message);
    } else if (isNewerRevision(result[index], message)) {
      // Server snapshots are complete, so replace rather than merge stale fields back in.
      result[index] = message;
    }
  }

  return result.sort(byCreatedAt);
}

/**
 * Updates the conversation-list preview with `message` when it is the latest message.
 * A copy of the message already previewed replaces it only if it is a newer revision
 * (see `isNewerRevision`), so a delayed older snapshot can't undo an edit or deletion.
 * A different message replaces it only if it isn't older.
 */
export function withLatestMessage(
  conversations: ConversationModel[] | undefined,
  message: MessageModel,
): ConversationModel[] | undefined {
  if (!conversations) return conversations;

  return conversations.map((conversation) => {
    if (conversation.id !== message.conversationId) return conversation;

    const latest = conversation.latestMessage;
    if (latest?.id === message.id) {
      const previewed = { version: latest.version, deletedAt: latest.deletedAt } as MessageModel;
      if (!isNewerRevision(previewed, message)) return conversation;
    } else if (latest && Date.parse(latest.createdAt) > Date.parse(message.createdAt)) {
      return conversation;
    }

    return {
      ...conversation,
      latestMessage: {
        id: message.id,
        senderId: message.senderId,
        kind: message.kind,
        preview: message.text ?? (message.attachments?.length ? "Attachment" : ""),
        createdAt: message.createdAt,
        version: message.version,
        deletedAt: message.deletedAt,
      },
      lastActivityAt: message.createdAt,
    };
  });
}

/** The cached slice of a conversation's history: oldest-first messages plus how to load older ones. */
export type MessageWindow = {
  items: MessageModel[];
  /** Cursor for the page before `items[0]`; null when there is nothing older. */
  olderCursor: string | null;
};

type MessagePage = {
  items: MessageModel[];
  pageInfo: { nextCursor: string | null; hasNextPage: boolean };
};

const pageCursor = (page: MessagePage) =>
  page.pageInfo.hasNextPage ? page.pageInfo.nextCursor : null;

/**
 * Merges the newest page into the cached window. If the page doesn't overlap the
 * cache and more pages exist, messages were missed (e.g. while offline), so the
 * stale history is dropped rather than leaving a silent gap.
 */
export function mergeLatestPage(cached: MessageWindow | undefined, page: MessagePage): MessageWindow {
  const overlaps =
    cached?.items.some((c) => page.items.some((p) => isSameMessage(c, p))) ?? false;

  if (!cached || (!overlaps && page.pageInfo.hasNextPage)) {
    return { items: reconcileMessages([], page.items), olderCursor: pageCursor(page) };
  }

  return { items: reconcileMessages(cached.items, page.items), olderCursor: cached.olderCursor };
}

/** Merges an older page fetched with `olderCursor`. */
export function mergeOlderPage(cached: MessageWindow | undefined, page: MessagePage): MessageWindow {
  return {
    items: reconcileMessages(cached?.items ?? [], page.items),
    olderCursor: pageCursor(page),
  };
}
