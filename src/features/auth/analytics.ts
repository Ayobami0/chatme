import { isAxiosError } from "axios";
import { describeFailure } from "@core/analytics/errors";

type OtpFailureReason = "invalid_code" | "expired" | "too_many_attempts" | "network" | "server" | "unknown";

/** A bounded reason for a rejected or unavailable OTP verification. Never the code itself. */
export function otpFailure(error: unknown): { reason: OtpFailureReason; error_code: string } {
  const { error_code } = describeFailure(error);
  if (!isAxiosError(error)) return { reason: "unknown", error_code };
  const status = error.response?.status;
  const reason: OtpFailureReason = !status
    ? "network"
    : status === 429
      ? "too_many_attempts"
      : status === 410
        ? "expired"
        : status >= 500
          ? "server"
          : status === 400 || status === 401 || status === 422
            ? "invalid_code"
            : "unknown";
  return { reason, error_code };
}
