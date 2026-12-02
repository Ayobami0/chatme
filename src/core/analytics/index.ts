import Constants from "expo-constants";
import { Platform } from "react-native";
import { log } from "@logging";
import type { SessionHandle } from "@services/token-manager";
import { EventName, EventProperties, SCHEMA_VERSION } from "./contract";
import { useAnalyticsPreferences } from "./preferences";
import { checkValue, sanitizeProperties } from "./sanitize";
import { AnalyticsSink, createFirebaseSink } from "./sink";

export { countBucket } from "./sanitize";
export type { EventName, EventProperties } from "./contract";
export type { AnalyticsSink } from "./sink";
export { useAnalyticsPreferences } from "./preferences";

let sink: AnalyticsSink | undefined;
const getSink = () => (sink ??= createFirebaseSink());

/** Replaces the SDK sink (tests, or a different SDK). */
export function setAnalyticsSink(next: AnalyticsSink | undefined) {
  sink = next;
}

const randomId = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;

/** One id per cold launch, to group events from the same app process. */
const analyticsSessionId = randomId();

/** Development and production data are kept apart by this and by separate Firebase projects. */
export const analyticsEnvironment: "development" | "production" =
  process.env.EXPO_PUBLIC_APP_ENV === "production"
    ? "production"
    : process.env.EXPO_PUBLIC_APP_ENV === "development" || __DEV__
      ? "development"
      : "production";

let currentScreen: string | undefined;

/** Records the focused route pattern (never its parameter values) for `screen_name`. */
export function setCurrentScreen(route: string) {
  currentScreen = checkValue({ kind: "route" }, route) as string | undefined;
}

const sinkFailed = (error: unknown) =>
  log.warn("Analytics delivery failed", (error as Error)?.message);

type Captured = { name: string; params: Record<string, string | number>; session?: SessionHandle };

/**
 * Events captured before the user's collection choice has loaded from storage wait
 * here (with their capture time), and are sent or dropped once it is known.
 * Firebase's own automatic collection starts disabled (firebase.json) and is only
 * enabled here, once the choice allows it.
 */
let pending: Captured[] | null = [];

function deliver({ name, params, session }: Captured) {
  if (!useAnalyticsPreferences.getState().collectionEnabled) return;
  if (session && !session.isCurrent()) return;
  getSink().logEvent(name, params).catch(sinkFailed);
}

function onPreferencesLoaded() {
  if (!pending) return;
  const queued = pending;
  pending = null;
  try {
    getSink().setCollectionEnabled(useAnalyticsPreferences.getState().collectionEnabled).catch(sinkFailed);
    queued.forEach(deliver);
  } catch (error) {
    sinkFailed(error);
  }
}

if (useAnalyticsPreferences.persist.hasHydrated()) onPreferencesLoaded();
else useAnalyticsPreferences.persist.onFinishHydration(onPreferencesLoaded);

/**
 * Records one analytics event. Never throws and never blocks the caller: analytics
 * must not break sign in, sending or Retry.
 *
 * - Properties are filtered through the contract allowlist (see `contract.ts`).
 * - `occurred_at` is the capture time, kept when the SDK queues the event offline.
 * - Pass the `session` that started async work: if that session has ended (logout,
 *   account switch), the event is dropped rather than attributed to the next account.
 */
export function track<N extends EventName>(
  name: N,
  properties?: EventProperties<N>,
  options: { session?: SessionHandle } = {},
) {
  try {
    if (!pending && !useAnalyticsPreferences.getState().collectionEnabled) return;
    if (options.session && !options.session.isCurrent()) return;

    const { params, rejected } = sanitizeProperties(name, properties as Record<string, unknown>);
    if (rejected.length > 0 && __DEV__) {
      log.warn(`Analytics: dropped properties on ${name}`, rejected.join(", "));
    }

    const context = {
      event_id: randomId(),
      schema_version: SCHEMA_VERSION,
      occurred_at: new Date().toISOString(),
      source: "app",
      environment: analyticsEnvironment,
      app_version: Constants.expoConfig?.version ?? "unknown",
      platform: Platform.OS,
      analytics_session_id: analyticsSessionId,
      ...(currentScreen ? { screen_name: currentScreen } : {}),
    };

    const captured = { name, params: { ...params, ...context }, session: options.session };
    if (pending) pending.push(captured);
    else deliver(captured);
  } catch (error) {
    sinkFailed(error);
  }
}

let identifiedUserId: string | null = null;

/** Associates later events with the signed-in account's opaque id. Repeats are ignored. */
export function identify(userId: string) {
  if (identifiedUserId === userId) return;
  identifiedUserId = userId;
  try {
    getSink().setUserId(userId).catch(sinkFailed);
    getSink().setUserProperties({ environment: analyticsEnvironment }).catch(sinkFailed);
  } catch (error) {
    sinkFailed(error);
  }
}

/** Forgets the account at logout or account switch. Call after tracking `logout_completed`. */
export function resetIdentity() {
  identifiedUserId = null;
  try {
    const current = getSink();
    current
      .setUserId(null)
      .then(() => current.reset())
      .catch(sinkFailed);
  } catch (error) {
    sinkFailed(error);
  }
}

/** Applies the user's collection choice to the SDK and to `track`. */
export function setCollectionEnabled(enabled: boolean) {
  useAnalyticsPreferences.getState().setCollectionEnabled(enabled);
  try {
    getSink().setCollectionEnabled(enabled).catch(sinkFailed);
  } catch (error) {
    sinkFailed(error);
  }
}

/** A monotonic clock for durations within one process; never compare across restarts. */
export const monotonicNow = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
