let mockSegments = ["(app)", "(tab)", "chats"];
jest.mock("expo-router", () => ({ useSegments: () => mockSegments }));
const mockUrlListeners: ((event: { url: string }) => void)[] = [];
jest.mock("expo-linking", () => ({
  getInitialURL: jest.fn(async () => null),
  addEventListener: (_: string, listener: (event: { url: string }) => void) => {
    mockUrlListeners.push(listener);
    return { remove: jest.fn() };
  },
  parse: (url: string) => ({ path: url.replace(/^[a-z]+:\/\//, "") }),
}));

import { act, renderHook } from "@testing-library/react-native";
import {
  conversationIdFromUrl,
  resolvePendingEntry,
  useNavigationTracking,
} from "@shared/navigation/analytics";
import { recordAnalytics } from "../../mocks/analytics";

describe("navigation analytics", () => {
  let analytics: ReturnType<typeof recordAnalytics>;

  beforeEach(async () => {
    analytics = recordAnalytics();
    await analytics.ready();
    analytics.clear();
  });

  it("tracks app_opened once per launch and screen_viewed once per route, not per rerender", async () => {
    const { rerender, unmount } = await renderHook(() => useNavigationTracking("app"));
    await rerender({});
    await rerender({});

    mockSegments = ["(app)", "chat", "[conversationId]"];
    await rerender({});
    unmount();
    await renderHook(() => useNavigationTracking("app")); // remounting is not a new launch

    expect(analytics.named("app_opened")).toHaveLength(1);
    const screens = analytics.named("screen_viewed").map((e) => e.params.screen_name);
    // The route pattern is sent, never the conversation id.
    expect(screens.slice(0, 2)).toEqual(["/(app)/(tab)/chats", "/(app)/chat/[conversationId]"]);
  });

  it("reports a link without its URL, and whether it reached the conversation after login", async () => {
    await renderHook(() => useNavigationTracking("signed-out"));
    act(() => mockUrlListeners.at(-1)!({ url: "chatme://chat/c-123?token=secret" }));

    const [opened] = analytics.named("deep_link_opened");
    expect(opened.params).toMatchObject({ entry_point: "url", destination_type: "conversation" });
    expect(JSON.stringify(analytics.events)).not.toContain("secret");
    expect(JSON.stringify(analytics.events)).not.toContain("c-123");

    expect(resolvePendingEntry("c-123", "opened")).toBe("deep_link");
    expect(analytics.named("navigation_destination_resolved")[0].params).toMatchObject({
      entry_point: "deep_link",
      result: "opened",
      required_step: "login",
    });
    expect(resolvePendingEntry("c-123", "opened")).toBeUndefined(); // reported once
  });

  it("reads the conversation id from chat links only", () => {
    expect(conversationIdFromUrl("chatme://chat/abc")).toBe("abc");
    expect(conversationIdFromUrl("chatme://settings")).toBeUndefined();
  });
});
