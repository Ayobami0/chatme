import { monotonicNow, track } from "@core/analytics";
import { describeFailure } from "@core/analytics/errors";
import { queryKeys } from "@core/query/keys";
import type { SessionHandle } from "@services/token-manager";
import { ConversationModel, MessageModel } from "@shared/types/models";
import { QueryClient } from "@tanstack/react-query";
import type { OutboxEntry } from "../store/outbox";
import { FailureStage, ReceiptScope, SendRecord, useSendLedger } from "./send-ledger";

/** When each send was accepted in this process; durations never span a restart. */
const acceptedAt = new Map<string, number>();

const ledger = () => useSendLedger.getState();

const messageTypeOf = (entry: Pick<OutboxEntry, "kind">): SendRecord["messageType"] =>
  entry.kind === "image" ? "image" : entry.kind === "audio" ? "audio" : "text";

/** The conversation's type from the cache, when known. */
export function conversationTypeOf(
  queryClient: QueryClient,
  conversationId: string,
): "direct" | "group" | undefined {
  const details = queryClient.getQueryData<ConversationModel>(queryKeys.conversation(conversationId));
  if (details) return details.type;
  for (const key of [queryKeys.conversations, queryKeys.archivedConversations]) {
    const found = queryClient
      .getQueryData<ConversationModel[]>(key)
      ?.find((c) => c.id === conversationId);
    if (found) return found.type;
  }
  return undefined;
}

/** A valid new send entered the outbox. Called once per logical send. */
export function trackSendAttempted(entry: OutboxEntry, conversationType?: "direct" | "group") {
  const record: SendRecord = {
    operationId: entry.clientMessageId,
    conversationId: entry.conversationId,
    messageType: messageTypeOf(entry),
    conversationType,
    attachmentCount: entry.attachments.length,
    attemptNumber: 1,
    confirmed: false,
    delivered: [],
    read: [],
    recordedAt: Date.now(),
  };
  ledger().put(record);
  acceptedAt.set(record.operationId, monotonicNow());
  track("message_send_attempted", {
    operation_id: record.operationId,
    message_type: record.messageType,
    conversation_type: conversationType,
    attachment_count: record.attachmentCount,
    attempt_number: 1,
  });
}

/**
 * A delivery attempt is starting. `retry` is a manual Retry the user chose; `resume`
 * re-sends a send interrupted by a restart, whose outcome is unknown until confirmed.
 */
export function trackDeliveryStarted(operationId: string, trigger: "send" | "retry" | "resume") {
  const record = ledger().records[operationId];
  if (!record || record.confirmed || trigger === "send") return;

  const attemptNumber = record.attemptNumber + 1;
  if (trigger === "retry") {
    ledger().update(operationId, {
      attemptNumber,
      recovery: { from: record.recovery?.from ?? "failed", ...record.recovery, method: "manual" },
    });
    track("message_retry_started", {
      operation_id: operationId,
      message_type: record.messageType,
      attempt_number: attemptNumber,
      retry_method: "manual",
    });
  } else {
    ledger().update(operationId, {
      attemptNumber,
      recovery: { from: "interrupted", ...record.recovery, method: record.recovery?.method ?? "automatic" },
    });
  }
}

/** The attempt failed. A timeout or missing response leaves the outcome `unknown`. */
export function trackSendFailed(
  operationId: string,
  failureStage: FailureStage,
  error: unknown,
  session?: SessionHandle,
) {
  const record = ledger().records[operationId];
  if (!record || record.confirmed) return;
  const failure = describeFailure(error);

  ledger().update(operationId, {
    recovery: { ...record.recovery, from: record.recovery?.from ?? "failed", failureStage },
  });
  track(
    "message_send_failed",
    {
      operation_id: operationId,
      message_type: record.messageType,
      conversation_type: record.conversationType,
      failure_stage: failureStage,
      error_code: failure.error_code,
      // Nothing was submitted if an upload failed, so the send is known not to have happened.
      outcome: failureStage === "media_upload" ? "rejected" : failure.outcome,
      retryable: failure.retryable,
      attempt_number: record.attemptNumber,
    },
    { session },
  );
}

/**
 * The single place send confirmations are counted, whichever path observed them
 * (send response, socket echo, fetched history). Only the first confirmation of a
 * logical send counts; a recovered send also reports `message_recovery_completed`,
 * without a second confirmation.
 */
export function trackSendConfirmed(
  message: Pick<MessageModel, "id" | "clientMessageId">,
  source: "api" | "socket" | "history",
  session?: SessionHandle,
) {
  if (!message.clientMessageId || (session && !session.isCurrent())) return;
  const record = ledger().records[message.clientMessageId];
  if (!record || record.confirmed) return;

  ledger().update(record.operationId, { confirmed: true, messageId: message.id, recovery: undefined });
  const started = acceptedAt.get(record.operationId);
  acceptedAt.delete(record.operationId);

  track(
    "message_send_confirmed",
    {
      operation_id: record.operationId,
      message_type: record.messageType,
      conversation_type: record.conversationType,
      attachment_count: record.attachmentCount,
      attempt_number: record.attemptNumber,
      confirmation_source: source,
      duration_ms: started === undefined ? undefined : monotonicNow() - started,
      resumed_after_restart: started === undefined,
    },
    { session },
  );

  if (record.recovery) {
    track(
      "message_recovery_completed",
      {
        operation_id: record.operationId,
        message_type: record.messageType,
        attempt_number: record.attemptNumber,
        recovered_from: record.recovery.from,
        failure_stage: record.recovery.failureStage ?? "unknown",
        retry_method: record.recovery.method ?? "automatic",
      },
      { session },
    );
  }
}

/** Confirms every message in `messages` that is one of this device's tracked sends. */
export function trackConfirmedMessages(
  messages: readonly Pick<MessageModel, "id" | "clientMessageId">[],
  source: "api" | "socket" | "history",
  session?: SessionHandle,
) {
  for (const message of messages) trackSendConfirmed(message, source, session);
}

type Receipt = {
  userId: string;
  delivered?: { messageId: string } | null;
  read?: { messageId: string } | null;
};

/**
 * Reports the first delivery and read receipts the app receives for this device's
 * confirmed sends. A receipt covers every message up to the one it names. In groups,
 * `all_recipients` is reported only once every other member's receipt covers it.
 */
export function trackReceipts(params: {
  conversation: ConversationModel;
  messages: readonly MessageModel[];
  receipts: readonly Receipt[];
  selfId: string;
}) {
  const { conversation, messages, receipts, selfId } = params;
  const index = new Map(messages.map((m, i) => [m.id, i]));
  const others = receipts.filter((r) => r.userId !== selfId);
  const recipientCount =
    conversation.type === "group" ? Math.max(conversation.participants.length - 1, 0) : 1;

  const records = Object.values(ledger().records).filter(
    (r) => r.confirmed && r.messageId && r.conversationId === conversation.id,
  );

  for (const record of records) {
    const position = index.get(record.messageId!);
    if (position === undefined) continue;

    for (const kind of ["delivered", "read"] as const) {
      // Reading a message also proves it was delivered.
      const covering = others.filter((r) => {
        const through = (kind === "delivered" ? r.delivered ?? r.read : r.read)?.messageId;
        const at = through ? index.get(through) : undefined;
        return at !== undefined && at >= position;
      }).length;

      const scopes: ReceiptScope[] = [];
      if (covering >= 1) scopes.push("one_recipient");
      if (conversation.type === "group" && recipientCount > 1 && covering >= recipientCount) {
        scopes.push("all_recipients");
      }

      const seen = ledger().records[record.operationId][kind];
      const fresh = scopes.filter((s) => !seen.includes(s));
      if (fresh.length === 0) continue;

      ledger().update(record.operationId, { [kind]: [...seen, ...fresh] });
      for (const scope of fresh) {
        track(kind === "delivered" ? "message_delivery_observed" : "message_read_observed", {
          operation_id: record.operationId,
          conversation_type: conversation.type,
          receipt_scope: scope,
        });
      }
    }
  }
}

/** Forgets the ended account's sends. Called by `endSession`. */
export function clearSendTracking() {
  acceptedAt.clear();
  ledger().clear();
}
