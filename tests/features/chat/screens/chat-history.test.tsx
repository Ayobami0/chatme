jest.mock("@services/conversation", () => ({
  ConversationService: { getConversationMessages: jest.fn() },
}));
jest.mock("@components", () => {
  const { Text, View } = require("react-native");
  return {
    AppAvatar: () => null,
    AppLinearProgressIndicator: () => null,
    AppText: ({ children }: { children: React.ReactNode }) => <Text>{children}</Text>,
    AppView: ({ children }: { children: React.ReactNode }) => <View>{children}</View>,
    useRealtime: () => ({ socket: null, status: "disconnected", reconcileVersion: 0 }),
  };
});
jest.mock("@shared/components/svgs/assets", () => ({ ChatBg1Svg: () => null }));
jest.mock("@shared/components/svgs/icons", () => ({
  OutlineCheveronLeftSvg: () => null,
  SolidUserGroupSvg: () => null,
}));
jest.mock("@shared/hooks/use-theme-color", () => ({ useThemeColor: () => "#000" }));
jest.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: "light" }) }));
jest.mock("expo-router", () => ({ router: { back: jest.fn(), push: jest.fn() }, useIsFocused: () => true }));
jest.mock("@shared/context/auth-context", () => ({ useAuth: () => ({ user: { id: "me" } }) }));
jest.mock("@features/chat/query", () => ({
  ...jest.requireActual("@features/chat/query"),
  useConversationDetails: () => ({
    data: { id: "c1", type: "direct", otherParticipant: { id: "u2", displayName: "Ada" } },
    error: null,
  }),
}));
jest.mock("@features/chat/components/chat-bubble", () => {
  const { Text } = require("react-native");
  return {
    ChatBubble: ({ message }: { message: { text: string } }) => <Text>{message.text}</Text>,
    TypingChatBubble: () => null,
  };
});
jest.mock("@features/chat/hooks/use-message-sender", () => ({
  useMessageSender: () => ({ localMessages: [], send: jest.fn(), retry: jest.fn(), discard: jest.fn() }),
}));
jest.mock("@features/chat/hooks/use-presence-and-typing", () => ({
  usePresenceAndTyping: () => ({ isOnline: false, typingUserIds: [], stopTyping: jest.fn(), notifyTyping: jest.fn() }),
}));
jest.mock("@features/chat/hooks/use-read-receipts", () => ({ useReadReceipts: () => [] }));
jest.mock("@features/chat/components/message-composer", () => ({ MessageComposer: () => null }));
jest.mock("@features/chat/components/conversation-not-found", () => ({ ConversationNotFound: () => null }));

import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { AccessibilityInfo } from "react-native";
import { ConversationService } from "@services/conversation";
import ChatScreen from "@features/chat/screens/chat";
import { recordAnalytics } from "../../../mocks/analytics";

const getMessages = ConversationService.getConversationMessages as jest.Mock;
const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});

const page = (texts: string[]) => ({
  items: texts.map((text, i) => ({
    id: `m${i}`,
    clientMessageId: `c${i}`,
    conversationId: "c1",
    senderId: "u2",
    kind: "text",
    text,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    version: 1,
  })),
  pageInfo: { nextCursor: null, hasNextPage: false },
});

let client: QueryClient;
/** Renders and lets the history request settle inside act. */
const renderChat = async () => {
  await render(
    <QueryClientProvider client={client}>
      <ChatScreen conversationId="c1" />
    </QueryClientProvider>,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
};

describe("ChatScreen initial history", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getMessages.mockReset(); // also drops queued responses a failed test left behind
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  });

  it("shows an error with an accessible Retry, not 'No messages yet', when the first request fails", async () => {
    getMessages.mockRejectedValueOnce(new Error("offline"));
    await renderChat();

    expect(await screen.findByText("Couldn't load messages")).toBeTruthy();
    expect(screen.getByLabelText("Retry loading messages")).toBeTruthy();
    expect(screen.queryByText("No messages yet")).toBeNull();
    expect(announce).toHaveBeenCalledWith("Couldn't load messages. Retry is available.");
  });

  it("loads the history when Retry succeeds", async () => {
    getMessages.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(page(["hello"]));
    await renderChat();

    const retry = await screen.findByLabelText("Retry loading messages");
    await act(async () => {
      fireEvent.press(retry);
    });

    expect(await screen.findByText("hello")).toBeTruthy();
    expect(screen.queryByText("Couldn't load messages")).toBeNull();
    expect(getMessages).toHaveBeenCalledTimes(2);
  });

  it("shows 'No messages yet' only for a successful empty response", async () => {
    getMessages.mockResolvedValueOnce(page([]));
    await renderChat();

    expect(await screen.findByText("No messages yet")).toBeTruthy();
    expect(screen.queryByText("Couldn't load messages")).toBeNull();
  });

  it("keeps cached messages visible when a later refresh fails", async () => {
    getMessages.mockResolvedValueOnce(page(["cached"])).mockRejectedValueOnce(new Error("offline"));
    await renderChat();
    expect(await screen.findByText("cached")).toBeTruthy();

    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 10)); // let batched updates flush
    });

    expect(screen.getByText("cached")).toBeTruthy();
    expect(screen.queryByText("Couldn't load messages")).toBeNull();
  });
});

describe("ChatScreen analytics", () => {
  let analytics: ReturnType<typeof recordAnalytics>;

  beforeEach(async () => {
    jest.clearAllMocks();
    getMessages.mockReset();
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    analytics = recordAnalytics();
    await analytics.ready();
    analytics.clear();
  });

  it("tracks one visit per opening, not per rerender", async () => {
    getMessages.mockResolvedValue(page(["hello"]));
    await renderChat();
    await act(async () => {
      screen.rerender(
        <QueryClientProvider client={client}>
          <ChatScreen conversationId="c1" />
        </QueryClientProvider>,
      );
    });

    expect(analytics.named("conversation_opened")).toHaveLength(1);
    expect(analytics.named("conversation_opened")[0].params.conversation_type).toBe("direct");
  });

  it("reports an initial history failure once, and the deliberate retry", async () => {
    getMessages.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(page(["hello"]));
    await renderChat();

    expect(analytics.named("history_load_failed").map((e) => e.params.load_kind)).toEqual(["initial"]);
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Retry loading messages"));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(analytics.named("history_retry_started").map((e) => e.params.load_kind)).toEqual(["initial"]);
    expect(analytics.named("history_load_failed")).toHaveLength(1);
  });
});
