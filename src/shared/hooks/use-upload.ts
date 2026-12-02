import { useMutation } from "@tanstack/react-query";
import { MediaService, UploadExpiredError } from "@services/media";
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useRef } from "react";
import { SessionHandle, TokenManager } from "@services/token-manager";
import { MediaAssetResponseDto, MediaPurpose } from "@shared/types/api";
import { PickedImage, prepareImageForUpload } from "@shared/utils/media-file";
import { track } from "@core/analytics";
import { describeFailure } from "@core/analytics/errors";

/**
 * Uploads a picked image for `purpose`: converts/validates it, then runs the
 * staged authorize → storage upload → complete sequence (see `MediaService.uploadMedia`)
 * within the session that started it. Resolves with the completed asset.
 */
export function useUpload(purpose: MediaPurpose) {
  const mutation = useMutation<
    MediaAssetResponseDto,
    Error,
    PickedImage & { clientUploadId?: string; session?: SessionHandle }
  >({
    mutationFn: async ({ clientUploadId, session = TokenManager.captureSession(), ...image }) => {
      let file;
      try {
        file = await prepareImageForUpload(image);
      } catch (error) {
        // The picked file couldn't be read or converted: the upload never started.
        const failure = describeFailure(error);
        track(
          "media_upload_failed",
          {
            operation_id: clientUploadId,
            purpose,
            failure_stage: "read",
            error_code: failure.error_code === "UNKNOWN" ? "FILE_READ_FAILED" : failure.error_code,
            retryable: failure.retryable,
          },
          { session },
        );
        throw error;
      }
      return MediaService.uploadMedia(
        {
          uri: file.uri,
          purpose,
          contentType: file.contentType,
          originalFilename: file.fileName,
          sizeBytes: file.sizeBytes,
          clientUploadId,
        },
        { session },
      );
    },
  });

  return {
    upload: mutation.mutateAsync,
    isPending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
  };
}

/**
 * `useUpload` for a form that keeps one selected image across Save/Create attempts.
 * The image's `clientUploadId` is retained until `release` is called (after the asset
 * has been used, when a different image is selected, or when the form is discarded or
 * unmounted) or the authorization expires (the next attempt then starts fresh). So retrying
 * after a failed completion only retries completion, and retrying after the asset
 * was completed but not assigned reuses that asset without uploading again.
 */
export function useRetainedUpload(purpose: MediaPurpose) {
  const { upload, isPending } = useUpload(purpose);
  const uploadId = useRef<string | null>(null);

  const release = useCallback(() => {
    if (uploadId.current) MediaService.forgetUpload(uploadId.current);
    uploadId.current = null;
  }, []);

  // The selection lives only in the form, so nothing can resume its upload later.
  useEffect(() => release, [release]);

  const uploadSelected = useCallback(
    async (image: PickedImage) => {
      const clientUploadId = (uploadId.current ??= Crypto.randomUUID());
      try {
        return await upload({ ...image, clientUploadId });
      } catch (error) {
        // An expired authorization can't be resumed; the next attempt gets a new id.
        if (error instanceof UploadExpiredError) uploadId.current = null;
        throw error;
      }
    },
    [upload],
  );

  return {
    /** Uploads (or resumes uploading) the selected image. */
    upload: uploadSelected,
    /** Forgets the retained upload: after success, a new selection or a discard. */
    release,
    isPending,
  };
}
