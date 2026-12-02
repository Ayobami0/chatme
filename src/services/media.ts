import axios, { type AxiosRequestConfig } from "axios";
import { apiClient } from "@core/network/api";
import {
  CreateMediaUploadDto,
  CloudinaryUploadAuthorizationDto,
  CreateMediaUploadResponseDto,
  MediaAssetResponseDto,
  MediaPurpose,
} from "@shared/types/api";
import * as Crypto from "expo-crypto";
import type { SessionHandle } from "@services/token-manager";
import { UploadProgress, useUploadProgressStore } from "@shared/store/upload-progress";
import { monotonicNow, track } from "@core/analytics";
import { describeFailure } from "@core/analytics/errors";

/** Attempts per upload id in this process, and when the first one started. */
const uploadAttempts = new Map<string, { count: number; startedAt: number }>();

export interface UploadMediaInput {
  uri: string;
  purpose: MediaPurpose;
  contentType: string;
  originalFilename: string;
  sizeBytes: number;
  /** Keep the same id when retrying an upload so the server can deduplicate it. */
  clientUploadId?: string;
}

/** The upload's storage authorization expired; start again with a new `clientUploadId`. */
export class UploadExpiredError extends Error {
  constructor() {
    super("The upload authorization expired");
    this.name = "UploadExpiredError";
  }
}

async function transferToStorage(
  authorization: CloudinaryUploadAuthorizationDto,
  file: { uri: string; name: string; type: string },
) {
  const formData = new FormData();
  Object.entries(authorization.fields ?? {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null) formData.append(key, String(value));
  });
  formData.append("file", file as unknown as Blob);

  const response = await fetch(authorization.url, {
    method: authorization.method || "POST",
    body: formData,
  });
  if (!response.ok) {
    throw new Error(`Storage upload failed (${response.status}): ${await response.text()}`);
  }
}

export class MediaService {
  static async createUpload(
    data: CreateMediaUploadDto,
    config?: AxiosRequestConfig,
  ): Promise<CreateMediaUploadResponseDto> {
    const response = await apiClient.post<CreateMediaUploadResponseDto>(
      "/media/uploads",
      data,
      config,
    );
    return response.data;
  }

  static async completeUpload(
    mediaId: string,
    config?: AxiosRequestConfig,
  ): Promise<MediaAssetResponseDto> {
    const response = await apiClient.post<MediaAssetResponseDto>(
      `/media/uploads/${mediaId}/complete`,
      undefined,
      config,
    );
    return response.data;
  }

  /**
   * Uploads a local file as a staged, resumable operation:
   * authorize → transfer to storage → complete. Each finished stage is recorded under
   * the `clientUploadId`, so retrying after a failure repeats only what remains (a
   * failed completion doesn't transfer the file again). An expired authorization
   * throws `UploadExpiredError`; retry with a new `clientUploadId`.
   *
   * With `session`, every request is pinned to it and ownership is re-checked after
   * each await, so an upload started by one session never continues into another.
   */
  static async uploadMedia(
    input: UploadMediaInput,
    options: { session?: SessionHandle } = {},
  ): Promise<MediaAssetResponseDto> {
    const { uri, purpose, contentType, originalFilename, sizeBytes } = input;
    if (!uri || !contentType || !originalFilename || !(sizeBytes > 0)) {
      throw new Error("Upload requires the file's URI, content type, name and size");
    }
    const clientUploadId = input.clientUploadId ?? Crypto.randomUUID();
    const { session } = options;
    const config: AxiosRequestConfig = { sessionGeneration: session?.generation };
    const check = () => session?.assertCurrent();
    const progressStore = useUploadProgressStore.getState;
    const save = (progress: UploadProgress) => {
      check();
      progressStore().set(clientUploadId, progress);
    };

    let progress = progressStore().uploads[clientUploadId];
    // For analytics: which stage was running, and the upload's logical identity.
    let stage: "authorization" | "transfer" | "completion" = "authorization";
    const attempt = uploadAttempts.get(clientUploadId) ?? { count: 0, startedAt: monotonicNow() };
    attempt.count += 1;
    uploadAttempts.set(clientUploadId, attempt);
    const tracked = { operation_id: clientUploadId, purpose, attempt_number: attempt.count };
    // Counted once per upload: only when this call itself observes the ready asset.
    const trackCompleted = () => {
      uploadAttempts.delete(clientUploadId);
      track(
        "media_upload_completed",
        { ...tracked, duration_ms: monotonicNow() - attempt.startedAt },
        { session },
      );
    };
    // Reusing an already completed asset is not upload work, so it isn't a start.
    if (progress?.stage !== "completed") {
      track(
        "media_upload_started",
        {
          ...tracked,
          resume_stage: !progress ? "none" : progress.stage === "authorized" ? "transfer" : "completion",
        },
        { session },
      );
    }

    try {

      // 1. Authorize (or replay: the same clientUploadId returns the same media).
      if (!progress) {
        check();
        const { media, upload } = await this.createUpload(
          { clientUploadId, purpose, contentType, sizeBytes, originalFilename },
          config,
        );
        // No authorization means this upload id already belongs to a completed asset.
        progress = upload
          ? { stage: "authorized", mediaId: media.id, authorization: upload }
          : media.status === "ready"
            ? { stage: "completed", mediaId: media.id, asset: media }
            : { stage: "transferred", mediaId: media.id };
        save(progress);
        if (progress.stage === "completed") trackCompleted();
      }

      // 2. Transfer directly to storage, unless that already succeeded.
      if (progress.stage === "authorized") {
        const { authorization } = progress;
        stage = "transfer";
        if (Date.parse(authorization.expiresAt) <= Date.now()) throw new UploadExpiredError();

        check();
        await transferToStorage(authorization, { uri, name: originalFilename, type: contentType });
        progress = { stage: "transferred", mediaId: progress.mediaId };
        save(progress);
      }

      // 3. Ask the server to verify the stored object.
      if (progress.stage === "transferred") {
        stage = "completion";
        check();
        const asset = await this.completeUpload(progress.mediaId, config);
        progress = { stage: "completed", mediaId: progress.mediaId, asset };
        save(progress);
        trackCompleted();
      }

      return progress.asset;
    } catch (error) {
      if (!(session && !session.isCurrent())) {
        const failure = describeFailure(error);
        track(
          "media_upload_failed",
          {
            ...tracked,
            failure_stage: stage,
            error_code: failure.error_code,
            retryable: failure.retryable,
          },
          { session },
        );
      }
      const expired =
        error instanceof UploadExpiredError ||
        (axios.isAxiosError(error) && error.response?.status === 410);
      if (expired) {
        progressStore().remove(clientUploadId);
        throw new UploadExpiredError();
      }
      throw error;
    } finally {
      if (session && !session.isCurrent()) {
        // Nothing of an ended session's upload should linger for the next account.
        progressStore().remove(clientUploadId);
      }
    }
  }

  /** Forgets an upload once its asset has been used (sent or assigned). */
  static forgetUpload(clientUploadId: string) {
    useUploadProgressStore.getState().remove(clientUploadId);
  }
}
