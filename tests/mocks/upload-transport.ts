import { AxiosError } from "axios";

/**
 * A fake media backend for UI tests that run the real `MediaService.uploadMedia`:
 * `post` stands in for `apiClient.post` and `transfer` for the storage `fetch`.
 * Each authorization is issued for the requested `clientUploadId`.
 */
export function createUploadTransport(post: jest.Mock) {
  const transfer = jest.fn().mockResolvedValue({ ok: true, text: async () => "" });
  const complete = jest.fn().mockResolvedValue(undefined);
  globalThis.fetch = transfer as never;

  post.mockImplementation(async (url: string, body?: { clientUploadId: string }) => {
    if (url === "/media/uploads") {
      return {
        data: {
          media: { id: `media-for-${body!.clientUploadId}` },
          upload: {
            url: "https://storage.example/upload",
            method: "POST",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            fields: {},
          },
        },
      };
    }
    const mediaId = url.split("/")[3];
    await complete(mediaId);
    return { data: { id: mediaId, status: "ready" } };
  });

  const calls = (match: (url: string) => boolean) => post.mock.calls.filter(([url]) => match(url));
  return {
    transfer,
    /** Make `complete` reject once with an HTTP status to simulate a failed completion. */
    complete,
    serverError: (status = 500) =>
      new AxiosError("failed", "ERR_BAD_RESPONSE", undefined, undefined, {
        status,
        statusText: "",
        data: {},
        headers: {},
        config: {} as never,
      }),
    authorizations: () => calls((url) => url === "/media/uploads").map(([, body]) => body.clientUploadId),
    completions: () => calls((url) => url.endsWith("/complete")).length,
  };
}
