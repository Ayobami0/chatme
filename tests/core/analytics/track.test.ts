import {
  identify,
  resetIdentity,
  setAnalyticsSink,
  setCollectionEnabled,
  setCurrentScreen,
  track,
  useAnalyticsPreferences,
} from "@core/analytics";
import { describeFailure } from "@core/analytics/errors";
import { permissionResult } from "@core/analytics/permissions";
import { TokenManager } from "@services/token-manager";
import { AxiosError } from "axios";
import { recordAnalytics } from "../../mocks/analytics";

jest.mock("@services/storage", () => ({
  __esModule: true,
  default: { secureSave: jest.fn(), secureGet: jest.fn(), secureRemove: jest.fn() },
  StorageKey: { AuthToken: "authToken" },
}));

describe("track", () => {
  let analytics: ReturnType<typeof recordAnalytics>;

  beforeEach(async () => {
    analytics = recordAnalytics();
    await analytics.ready();
    useAnalyticsPreferences.getState().setCollectionEnabled(true);
    analytics.clear();
  });

  it("attaches the common context, with the capture time", () => {
    setCurrentScreen("/(app)/chat/[conversationId]");
    track("conversation_opened", { conversation_type: "direct" });

    const [event] = analytics.events;
    expect(event.name).toBe("conversation_opened");
    expect(event.params).toMatchObject({
      conversation_type: "direct",
      schema_version: 1,
      source: "app",
      environment: "development",
      screen_name: "/(app)/chat/[conversationId]",
    });
    expect(event.params.event_id).toEqual(expect.any(String));
    expect(Date.parse(String(event.params.occurred_at))).not.toBeNaN();
    expect(event.params.analytics_session_id).toEqual(expect.any(String));
  });

  it("rejects message text, OTPs, tokens, phone numbers and attachment URLs", () => {
    track("message_send_failed", {
      operation_id: "op-1",
      error_code: "NETWORK_TIMEOUT",
      // None of these are in the contract, so none may be sent.
      ...({
        text: "hello there",
        otp: "123456",
        accessToken: "eyJhbGciOi",
        phoneNumber: "+2348000000000",
        url: "https://cdn.example/a.jpg",
        filename: "passport.jpg",
      } as object),
    });

    const sent = JSON.stringify(analytics.events[0].params);
    for (const secret of ["hello there", "123456", "eyJhbGciOi", "+2348000000000", "cdn.example", "passport"]) {
      expect(sent).not.toContain(secret);
    }
    expect(analytics.events[0].params).toMatchObject({ operation_id: "op-1", error_code: "NETWORK_TIMEOUT" });
  });

  it("rejects values outside the allowed set, such as raw exception text", () => {
    track("message_send_failed", {
      outcome: "maybe" as never,
      error_code: "Error: connect ECONNREFUSED 10.0.0.1:443" as never,
      attempt_number: -1,
      operation_id: "has spaces and text" as never,
    });
    expect(Object.keys(analytics.events[0].params)).not.toEqual(
      expect.arrayContaining(["outcome", "error_code", "attempt_number", "operation_id"]),
    );
  });

  it("drops events from async work whose session has ended (no A events relabelled as B)", async () => {
    await TokenManager.setTokens({ accessToken: "A", refreshToken: "A" });
    const sessionA = TokenManager.captureSession();
    await TokenManager.setTokens({ accessToken: "B", refreshToken: "B" });

    track("media_upload_completed", { purpose: "message_attachment" }, { session: sessionA });
    track("media_upload_completed", { purpose: "message_attachment" }, { session: TokenManager.captureSession() });

    expect(analytics.events).toHaveLength(1);
  });

  it("respects the user's collection choice", () => {
    setCollectionEnabled(false);
    track("app_opened");
    expect(analytics.events).toHaveLength(0);
    expect(analytics.calls).toContainEqual(["setCollectionEnabled", false]);

    setCollectionEnabled(true);
    track("app_opened");
    expect(analytics.events).toHaveLength(1);
  });

  it("never breaks the user action when the analytics service fails", () => {
    setAnalyticsSink({
      logEvent: () => {
        throw new Error("SDK crashed");
      },
      setUserId: () => Promise.reject(new Error("offline")),
      setUserProperties: () => Promise.reject(new Error("offline")),
      setCollectionEnabled: () => Promise.reject(new Error("offline")),
      reset: () => Promise.reject(new Error("offline")),
    });

    expect(() => track("app_opened")).not.toThrow();
    expect(() => identify("user-a")).not.toThrow();
    expect(() => resetIdentity()).not.toThrow();
  });

  it("clears the identity, then resets SDK data, at logout", async () => {
    identify("user-a");
    resetIdentity();
    await Promise.resolve();
    expect(analytics.calls).toEqual([
      ["setUserId", "user-a"],
      ["setUserProperties", { environment: "development" }],
      ["setUserId", null],
      ["reset"],
    ]);
  });
});

describe("events captured before the collection choice loads", () => {
  it("are held and then dropped when the user opted out", async () => {
    await jest.isolateModulesAsync(async () => {
      const storage = require("@react-native-async-storage/async-storage");
      const AsyncStorage = storage.default ?? storage;
      await AsyncStorage.setItem(
        "analytics_preferences",
        JSON.stringify({ state: { collectionEnabled: false }, version: 0 }),
      );
      const isolated = require("@core/analytics");
      const { recordAnalytics: record } = require("../../mocks/analytics");
      const analytics = record();

      isolated.track("app_opened"); // before the stored choice has loaded
      await analytics.ready();
      await new Promise<void>((resolve) => setImmediate(() => resolve()));

      expect(analytics.events).toHaveLength(0);
      expect(analytics.calls).toContainEqual(["setCollectionEnabled", false]);
      await AsyncStorage.clear();
    });
  });
});

describe("describeFailure", () => {
  const httpError = (status?: number, code?: string) =>
    new AxiosError("failed", code, undefined, undefined, status ? ({ status } as never) : undefined);

  it("marks a timeout or missing response as an unknown outcome", () => {
    expect(describeFailure(httpError(undefined, "ECONNABORTED"))).toEqual({
      error_code: "NETWORK_TIMEOUT",
      retryable: true,
      outcome: "unknown",
    });
    expect(describeFailure(httpError())).toMatchObject({ error_code: "NETWORK_ERROR", outcome: "unknown" });
    expect(describeFailure(httpError(503))).toMatchObject({ error_code: "HTTP_503", outcome: "unknown" });
  });

  it("marks a client error as rejected and never passes on the message", () => {
    expect(describeFailure(httpError(422))).toEqual({ error_code: "HTTP_422", retryable: false, outcome: "rejected" });
    expect(describeFailure(new Error("secret text from the server"))).toEqual({
      error_code: "UNKNOWN",
      retryable: true,
      outcome: "unknown",
    });
  });
});

describe("permissionResult", () => {
  it("distinguishes granted, limited, denied and blocked", () => {
    expect(permissionResult({ granted: true })).toBe("granted");
    expect(permissionResult({ granted: true, accessPrivileges: "limited" })).toBe("limited");
    expect(permissionResult({ granted: false, canAskAgain: true })).toBe("denied");
    expect(permissionResult({ status: "denied", canAskAgain: false })).toBe("blocked");
  });
});
