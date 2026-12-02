jest.mock("@services/auth", () => ({
  AuthService: { getProfile: jest.fn(), logout: jest.fn(async () => undefined) },
}));
let mockGeneration = 0;
jest.mock("@services/token-manager", () => ({
  TokenManager: {
    setOnUnauthenticatedListener: jest.fn(),
    loadSavedTokens: jest.fn(),
    clearTokens: jest.fn(async () => void mockGeneration++),
    setTokens: jest.fn(async () => void mockGeneration++),
    getRefreshToken: jest.fn(() => "r1"),
    getTokens: jest.fn(() => ({ accessToken: "a1", refreshToken: "r1" })),
    captureSession: () => {
      const generation = mockGeneration;
      return { generation, isCurrent: () => generation === mockGeneration, assertCurrent: () => undefined };
    },
  },
}));
jest.mock("@services/storage", () => {
  const values: Record<string, unknown> = {};
  return {
    __esModule: true,
    default: {
      get: jest.fn(async (key: string) => values[key]),
      save: jest.fn(async (key: string, value: unknown) => void (values[key] = value)),
      remove: jest.fn(async (key: string) => void delete values[key]),
      __values: values,
    },
    StorageKey: { OnboardingComplete: "onboardingComplete", CachedUser: "cachedUser", ProfileFlowStage: "profileFlowStage" },
  };
});
jest.mock("@shared/session/end-session", () => ({ endSession: jest.fn(async () => undefined) }));
jest.mock("@features/notifications/push-registration", () => ({
  unregisterFromPushNotifications: jest.fn(async () => undefined),
}));

import { act, renderHook } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { AuthService } from "@services/auth";
import StorageService from "@services/storage";
import { TokenManager } from "@services/token-manager";
import { AuthProvider, useAuth } from "@shared/context/auth-context";
import { UserModel } from "@shared/types/models";
import { recordAnalytics } from "../../mocks/analytics";

const values = (StorageService as unknown as { __values: Record<string, unknown> }).__values;
const account = (id: string, profileComplete = true) => ({ id, profileComplete, avatarUrl: null }) as unknown as UserModel;

const startApp = async () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
  const { result } = await renderHook(() => useAuth(), { wrapper });
  await act(() => result.current.initialize());
  return result;
};

describe("analytics identity and account lifecycle", () => {
  let analytics: ReturnType<typeof recordAnalytics>;

  beforeEach(async () => {
    jest.clearAllMocks();
    Object.keys(values).forEach((key) => delete values[key]);
    values.onboardingComplete = true;
    analytics = recordAnalytics();
    await analytics.ready();
    analytics.clear();
  });

  it("tracks logout while still identified as A, then forgets A before B signs in", async () => {
    (TokenManager.loadSavedTokens as jest.Mock).mockResolvedValue({ accessToken: "a1", refreshToken: "r1" });
    (AuthService.getProfile as jest.Mock).mockResolvedValue(account("user-a"));
    const auth = await startApp();

    await act(() => auth.current.logout());
    await act(() => auth.current.setAuthState({ user: account("user-b"), accessToken: "b", refreshToken: "b" }));

    const relevant = analytics.timeline.filter((t) => !t.startsWith("setUserProperties"));
    expect(relevant).toEqual([
      "setUserId:user-a",
      "logout_completed",
      "setUserId:null",
      "reset",
      "setUserId:user-b",
      "login_completed",
    ]);
    expect(analytics.named("logout_completed")[0].params.logout_kind).toBe("user");
  });

  it("tracks onboarding from sign-in to completed setup, but not a restored session mid-setup", async () => {
    (TokenManager.loadSavedTokens as jest.Mock).mockResolvedValue(undefined);
    const auth = await startApp();

    await act(() => auth.current.setAuthState({ user: account("new", false), accessToken: "n", refreshToken: "n" }));
    expect(analytics.named("onboarding_started")[0].params.entry_step).toBe("name");

    // Setup finishes without the optional photo: still complete.
    await act(async () => auth.current.setUser(account("new", true)));
    expect(analytics.named("onboarding_completed")[0].params.photo_added).toBe("false");
    expect(analytics.names().filter((n) => n.startsWith("onboarding"))).toEqual([
      "onboarding_started",
      "onboarding_completed",
    ]);
  });

  it("does not count a cold start into profile setup as a new onboarding start", async () => {
    (TokenManager.loadSavedTokens as jest.Mock).mockResolvedValue({ accessToken: "a1", refreshToken: "r1" });
    (AuthService.getProfile as jest.Mock).mockResolvedValue(account("user-a", false));
    await startApp();

    expect(analytics.named("onboarding_started")).toHaveLength(0);
    expect(analytics.calls).toContainEqual(["setUserId", "user-a"]);
  });
});
