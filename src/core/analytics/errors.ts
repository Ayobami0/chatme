import { isAxiosError } from "axios";

export type FailureDescription = {
  /** Bounded code; never the raw message, which can contain user data. */
  error_code: string;
  retryable: boolean;
  /**
   * What the app knows about a submitted request: `rejected` when the server refused
   * it, `unknown` when it may have been processed (timeout, no response, 5xx).
   */
  outcome: "rejected" | "unknown";
};

/** Classifies an error into a bounded, allowlisted description for analytics. */
export function describeFailure(error: unknown): FailureDescription {
  if (isAxiosError(error)) {
    if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
      return { error_code: "NETWORK_TIMEOUT", retryable: true, outcome: "unknown" };
    }
    const status = error.response?.status;
    if (!status) return { error_code: "NETWORK_ERROR", retryable: true, outcome: "unknown" };
    if (status >= 500) return { error_code: `HTTP_${status}`, retryable: true, outcome: "unknown" };
    return {
      error_code: `HTTP_${status}`,
      retryable: status === 408 || status === 429,
      outcome: "rejected",
    };
  }

  const name = (error as Error | undefined)?.name;
  if (name === "UploadExpiredError") {
    return { error_code: "UPLOAD_EXPIRED", retryable: true, outcome: "rejected" };
  }
  if (name === "UnsupportedMediaError") {
    return { error_code: "UNSUPPORTED_MEDIA", retryable: false, outcome: "rejected" };
  }
  if ((error as Error | undefined)?.message?.startsWith("Storage upload failed")) {
    return { error_code: "STORAGE_UPLOAD_FAILED", retryable: true, outcome: "rejected" };
  }
  return { error_code: "UNKNOWN", retryable: true, outcome: "unknown" };
}
