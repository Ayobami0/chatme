jest.mock("@services/conversation", () => ({
  ConversationService: { sendMessage: jest.fn() },
}));
jest.mock("@services/storage", () => ({
  __esModule: true,
  default: { secureSave: jest.fn(), secureGet: jest.fn(), secureRemove: jest.fn() },
  StorageKey: { AuthToken: "authToken" },
}));

import { AxiosError } from "axios";
import { QueryClient } from "@tanstack/react-query";
import { ConversationService } from "@services/conversation";
import { TokenManager } from "@services/token-manager";
import { queryKeys } from "@core/query/keys";
import { applyMessages } from "@features/chat/query/message-cache";
import { deliverOutboxEntry, flushInterruptedSends } from "@features/chat/outbox/deliver";
import { OutboxEntry, useOutboxStore } from "@features/chat/store/outbox";
import { useSendLedger } from "@features/chat/analytics/send-ledger";
import {
  clearSendTracking,
  trackConfirmedMessages,
  trackReceipts,
  trackSendAttempted,
  trackSendConfirmed,
} from "@features/chat/analytics/send-tracking";
import { ConversationModel, MessageModel } from "@shared/types/models";
import { recordAnalytics } from "../../../mocks/analytics";

const sendMessage = ConversationService.sendMessage as jest.Mock;

const entry = (overrides: Partial<OutboxEntry> = {}): OutboxEntry => ({
  clientMessageId: "op-1",
  conversationId: "c1",
  senderId: "me",
  kind: "text",
  text: "hello",
  attachments: [],
  createdAt: "2026-01-01T00:00:00Z",
  status: "pending",
  ...overrides,
});
const serverCopy = (id = "srv-1", clientMessageId = "op-1"): MessageModel => ({
  id,
  clientMessageId,
  conversationId: "c1",
  senderId: "me",
  kind: "text",
  text: "hello",
  createdAt: "2026-01-01T00:00:01Z",
  version: 1,
});
const timeout = () => new AxiosError("timeout", "ECONNABORTED");

/** The user tapped Send on a valid message (what `useMessageSender.send` does). */
const send = (e = entry()) => {
  useOutboxStore.getState().put(e);
  trackSendAttempted(e, "direct");
};

describe("message send analytics", () => {
  let analytics: ReturnType<typeof recordAnalytics>;
  let queryClient: QueryClient;

  beforeEach(async () => {
    jest.clearAllMocks();
    analytics = recordAnalytics();
    await analytics.ready();
    analytics.clear();
    useOutboxStore.getState().clear();
    clearSendTracking();
    await TokenManager.setTokens({ accessToken: "me", refreshToken: "me" });
    queryClient = new QueryClient();
    queryClient.setQueryData(queryKeys.messages("c1"), { items: [], olderCursor: null });
  });

  it("counts one attempt and one confirmation when the API, socket and history all confirm it", async () => {
    sendMessage.mockResolvedValue(serverCopy());
    send();

    await deliverOutboxEntry(queryClient, "op-1", "me");
    trackSendConfirmed(serverCopy(), "socket"); // the socket echo of the same send
    trackConfirmedMessages([serverCopy()], "history"); // and a later history refetch

    expect(analytics.names()).toEqual(["message_send_attempted", "message_send_confirmed"]);
    expect(analytics.named("message_send_confirmed")[0].params).toMatchObject({
      operation_id: "op-1",
      message_type: "text",
      conversation_type: "direct",
      attempt_number: 1,
      confirmation_source: "api",
      resumed_after_restart: "false",
    });
    expect(analytics.named("message_send_confirmed")[0].params.duration_ms).toEqual(expect.any(Number));
  });

  it("counts a socket confirmation that arrives before the API response once", async () => {
    let respond!: (message: MessageModel) => void;
    sendMessage.mockReturnValue(new Promise((resolve) => (respond = resolve)));
    send();

    const delivering = deliverOutboxEntry(queryClient, "op-1", "me");
    trackSendConfirmed(serverCopy(), "socket");
    respond(serverCopy());
    await delivering;

    expect(analytics.named("message_send_confirmed")).toHaveLength(1);
    expect(analytics.named("message_send_confirmed")[0].params.confirmation_source).toBe("socket");
  });

  it("reports a timeout as unknown, then a manual retry as recovery without a second confirmation", async () => {
    sendMessage.mockRejectedValueOnce(timeout()).mockResolvedValueOnce(serverCopy());
    send();

    await deliverOutboxEntry(queryClient, "op-1", "me");
    expect(analytics.named("message_send_failed")[0].params).toMatchObject({
      operation_id: "op-1",
      failure_stage: "message_submission",
      error_code: "NETWORK_TIMEOUT",
      outcome: "unknown",
      retryable: "true",
      attempt_number: 1,
    });

    await deliverOutboxEntry(queryClient, "op-1", "me", "retry");
    trackSendConfirmed(serverCopy(), "socket");

    expect(analytics.names()).toEqual([
      "message_send_attempted",
      "message_send_failed",
      "message_retry_started",
      "message_send_confirmed",
      "message_recovery_completed",
    ]);
    expect(analytics.named("message_retry_started")[0].params).toMatchObject({ operation_id: "op-1", attempt_number: 2 });
    expect(analytics.named("message_send_confirmed")[0].params.attempt_number).toBe(2);
    expect(analytics.named("message_recovery_completed")[0].params).toMatchObject({
      operation_id: "op-1",
      recovered_from: "failed",
      failure_stage: "message_submission",
      retry_method: "manual",
    });
  });

  it("recovers a send interrupted by a restart, keeping its identity and confirming it once", async () => {
    send();
    expect(useSendLedger.getState().records["op-1"]).toBeDefined(); // persisted with the outbox

    // Simulate a restart: in-process timers are gone, the persisted ledger and outbox remain.
    const { records } = useSendLedger.getState();
    clearSendTracking();
    useSendLedger.setState({ records });

    sendMessage.mockResolvedValue(serverCopy());
    flushInterruptedSends(queryClient, "c1", "me");
    await new Promise<void>((resolve) => setImmediate(() => resolve()));

    const confirmed = analytics.named("message_send_confirmed");
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0].params).toMatchObject({ attempt_number: 2, resumed_after_restart: "true" });
    expect(confirmed[0].params.duration_ms).toBeUndefined(); // never measured across restarts
    expect(analytics.named("message_recovery_completed")[0].params).toMatchObject({
      recovered_from: "interrupted",
      retry_method: "automatic",
    });
    expect(analytics.named("message_retry_started")).toHaveLength(0); // automatic, not a manual retry
  });

  it("does not attribute a send that finishes after logout to the next account", async () => {
    let respond!: (message: MessageModel) => void;
    sendMessage.mockReturnValue(new Promise((resolve) => (respond = resolve)));
    send();

    const delivering = deliverOutboxEntry(queryClient, "op-1", "me");
    await TokenManager.setTokens({ accessToken: "other", refreshToken: "other" });
    clearSendTracking(); // endSession clears the ended account's records
    respond(serverCopy());
    await delivering;
    trackSendConfirmed(serverCopy(), "socket");

    expect(analytics.named("message_send_confirmed")).toHaveLength(0);
  });

  it("reports an upload-stage failure as rejected, since nothing was submitted", async () => {
    // Without a media mock the attachment upload fails before submission.
    send(entry({ kind: "image", attachments: [{ type: "image", localUri: "", sizeBytes: 0, fileName: "", contentType: "image/jpeg", clientUploadId: "u1" }] }));

    await deliverOutboxEntry(queryClient, "op-1", "me");

    expect(sendMessage).not.toHaveBeenCalled();
    expect(analytics.named("message_send_failed")[0].params).toMatchObject({
      failure_stage: "media_upload",
      outcome: "rejected",
      message_type: "image",
    });
  });

  it("never counts the optimistic bubble as a success", async () => {
    sendMessage.mockReturnValue(new Promise(() => undefined)); // no response yet
    send();
    void deliverOutboxEntry(queryClient, "op-1", "me");
    await new Promise<void>((resolve) => setImmediate(() => resolve()));

    expect(analytics.names()).toEqual(["message_send_attempted"]);
  });

  it("ignores confirmations for sends this device didn't track", () => {
    applyMessages(queryClient, "c1", [serverCopy("srv-9", "someone-elses")]);
    trackSendConfirmed(serverCopy("srv-9", "someone-elses"), "socket");
    expect(analytics.events).toHaveLength(0);
  });
});

describe("receipt analytics", () => {
  let analytics: ReturnType<typeof recordAnalytics>;
  const group = {
    id: "c1",
    type: "group",
    participants: [{ id: "me" }, { id: "u2" }, { id: "u3" }],
  } as unknown as ConversationModel;
  const messages = [serverCopy("srv-1"), { ...serverCopy("srv-2", "op-2"), senderId: "u2" }];

  beforeEach(async () => {
    analytics = recordAnalytics();
    await analytics.ready();
    clearSendTracking();
    useOutboxStore.getState().put(entry());
    trackSendAttempted(entry(), "group");
    trackSendConfirmed(serverCopy(), "api");
    analytics.clear();
  });

  it("reports one recipient first and all recipients only when every member's receipt covers it", () => {
    trackReceipts({ conversation: group, messages, selfId: "me", receipts: [{ userId: "u2", delivered: { messageId: "srv-2" } }] });
    trackReceipts({ conversation: group, messages, selfId: "me", receipts: [{ userId: "u2", delivered: { messageId: "srv-2" } }] });

    expect(analytics.named("message_delivery_observed").map((e) => e.params.receipt_scope)).toEqual(["one_recipient"]);

    trackReceipts({
      conversation: group,
      messages,
      selfId: "me",
      receipts: [
        { userId: "u2", delivered: { messageId: "srv-2" } },
        { userId: "u3", read: { messageId: "srv-1" } },
      ],
    });

    expect(analytics.named("message_delivery_observed").map((e) => e.params.receipt_scope)).toEqual([
      "one_recipient",
      "all_recipients",
    ]);
    // A read receipt also proves delivery, but only one member has read it.
    expect(analytics.named("message_read_observed").map((e) => e.params.receipt_scope)).toEqual(["one_recipient"]);
  });

  it("ignores the user's own receipts", () => {
    trackReceipts({ conversation: group, messages, selfId: "me", receipts: [{ userId: "me", read: { messageId: "srv-1" } }] });
    expect(analytics.events).toHaveLength(0);
  });
});
