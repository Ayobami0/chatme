import type { AnalyticsValue } from "./sanitize";

/** Where sanitized events go. The Firebase sink in the app; a recording sink in tests. */
export interface AnalyticsSink {
  logEvent(name: string, params: Record<string, AnalyticsValue>): Promise<void>;
  setUserId(userId: string | null): Promise<void>;
  setUserProperties(properties: Record<string, string | null>): Promise<void>;
  setCollectionEnabled(enabled: boolean): Promise<void>;
  /** Clears the SDK's local analytics data and app instance id (account switch). */
  reset(): Promise<void>;
}

export const noopSink: AnalyticsSink = {
  logEvent: async () => undefined,
  setUserId: async () => undefined,
  setUserProperties: async () => undefined,
  setCollectionEnabled: async () => undefined,
  reset: async () => undefined,
};

/**
 * Firebase Analytics, or the no-op sink when it isn't available: Expo Go, web, tests,
 * or a build made without a Firebase config file (analytics is then simply off).
 * Firebase queues events on the device and uploads them per its own policy.
 */
export function createFirebaseSink(): AnalyticsSink {
  try {
    // Required lazily so a build without the native module still starts.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const firebase = require("@react-native-firebase/analytics") as typeof import("@react-native-firebase/analytics");
    const instance = firebase.getAnalytics(); // throws when no default Firebase app is configured
    return {
      logEvent: (name, params) => firebase.logEvent(instance, name, params),
      setUserId: (userId) => firebase.setUserId(instance, userId),
      setUserProperties: (properties) => firebase.setUserProperties(instance, properties),
      setCollectionEnabled: (enabled) => firebase.setAnalyticsCollectionEnabled(instance, enabled),
      reset: () => firebase.resetAnalyticsData(instance),
    };
  } catch {
    return noopSink;
  }
}
