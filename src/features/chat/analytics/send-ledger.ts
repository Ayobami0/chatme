import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type FailureStage = "media_upload" | "message_submission";
export type ReceiptScope = "one_recipient" | "all_recipients";

/**
 * What analytics has recorded about one logical send (keyed by its clientMessageId,
 * which is also the analytics `operation_id`). Persisted with the outbox so a send
 * that survives a restart keeps its attempt count, and a confirmation seen through
 * both the API and the socket (or again after a restart) is only counted once.
 */
export type SendRecord = {
  operationId: string;
  conversationId: string;
  messageType: "text" | "image" | "audio";
  conversationType?: "direct" | "group";
  attachmentCount: number;
  attemptNumber: number;
  confirmed: boolean;
  /** Set once the send failed or was interrupted; cleared by recovery. */
  recovery?: {
    from: "failed" | "interrupted";
    failureStage?: FailureStage;
    method?: "manual" | "automatic";
  };
  /** Server id once confirmed, to match receipts. */
  messageId?: string;
  delivered: ReceiptScope[];
  read: ReceiptScope[];
  /** Wall-clock time, only used to prune old records. */
  recordedAt: number;
};

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

type LedgerState = {
  records: Record<string, SendRecord>;
  put: (record: SendRecord) => void;
  update: (operationId: string, patch: Partial<SendRecord>) => void;
  clear: () => void;
};

export const useSendLedger = create<LedgerState>()(
  persist(
    (set) => ({
      records: {},
      put: (record) =>
        set((s) => {
          const cutoff = Date.now() - RETENTION_MS;
          const kept = Object.values(s.records).filter((r) => r.recordedAt >= cutoff);
          return {
            records: {
              ...Object.fromEntries(kept.map((r) => [r.operationId, r])),
              [record.operationId]: record,
            },
          };
        }),
      update: (id, patch) =>
        set((s) =>
          s.records[id] ? { records: { ...s.records, [id]: { ...s.records[id], ...patch } } } : s,
        ),
      clear: () => set({ records: {} }),
    }),
    {
      name: "analytics_send_ledger",
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ records: s.records }),
    },
  ),
);
