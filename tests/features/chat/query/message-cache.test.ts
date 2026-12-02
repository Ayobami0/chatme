import { queryKeys } from "@core/query/keys";
import { applyMessages } from "@features/chat/query/message-cache";
import { MessageWindow } from "@features/chat/utils/reconcile-messages";
import { ConversationModel, MessageModel } from "@shared/types/models";
import { QueryClient } from "@tanstack/react-query";

const revision = (version: number, overrides: Partial<MessageModel> = {}): MessageModel => ({
  id: "m1",
  conversationId: "c1",
  clientMessageId: "client-1",
  senderId: "u2",
  kind: "text",
  text: "original",
  createdAt: "2026-01-01T00:00:01.000Z",
  version,
  ...overrides,
});

const conversation = { id: "c1", type: "direct", latestMessage: null } as unknown as ConversationModel;

describe("applyMessages revision acceptance", () => {
  let queryClient: QueryClient;

  const windowItems = () =>
    queryClient.getQueryData<MessageWindow>(queryKeys.messages("c1"))!.items;
  const previews = () =>
    [queryKeys.conversations, queryKeys.archivedConversations].map(
      (key) => queryClient.getQueryData<ConversationModel[]>(key)![0].latestMessage,
    );

  beforeEach(() => {
    queryClient = new QueryClient();
    queryClient.setQueryData(queryKeys.messages("c1"), { items: [], olderCursor: null });
    queryClient.setQueryData(queryKeys.conversations, [conversation]);
    queryClient.setQueryData(queryKeys.archivedConversations, [conversation]);
  });

  it("keeps an edit in the window and both previews when an older copy arrives late", () => {
    applyMessages(queryClient, "c1", [revision(1)]);
    applyMessages(queryClient, "c1", [revision(2, { text: "edited" })]);
    applyMessages(queryClient, "c1", [revision(1)]);

    expect(windowItems()).toHaveLength(1);
    expect(windowItems()[0].text).toBe("edited");
    expect(previews().map((p) => p?.preview)).toEqual(["edited", "edited"]);
  });

  it("keeps a deletion in both previews when an older copy arrives late", () => {
    applyMessages(queryClient, "c1", [revision(3, { text: null, deletedAt: "2026-01-01T00:02:00Z" })]);
    applyMessages(queryClient, "c1", [revision(2, { text: "edited" })]);

    expect(windowItems()[0].deletedAt).toBe("2026-01-01T00:02:00Z");
    expect(previews().map((p) => p?.deletedAt)).toEqual([
      "2026-01-01T00:02:00Z",
      "2026-01-01T00:02:00Z",
    ]);
  });

  it("rejects an older copy in the previews even when the conversation isn't open", () => {
    queryClient.removeQueries({ queryKey: queryKeys.messages("c1") });
    applyMessages(queryClient, "c1", [revision(2, { text: "edited" })]);
    applyMessages(queryClient, "c1", [revision(1)]);

    expect(previews().map((p) => p?.preview)).toEqual(["edited", "edited"]);
  });

  it("still moves the preview to a newer message", () => {
    applyMessages(queryClient, "c1", [revision(2, { text: "edited" })]);
    applyMessages(queryClient, "c1", [
      revision(1, { id: "m2", clientMessageId: "client-2", text: "next", createdAt: "2026-01-01T00:00:05.000Z" }),
    ]);

    expect(previews().map((p) => p?.preview)).toEqual(["next", "next"]);
  });
});
