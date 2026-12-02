import { setAnalyticsSink, useAnalyticsPreferences } from "@core/analytics";

type Recorded = { name: string; params: Record<string, string | number> };

/**
 * Replaces the analytics SDK with a recorder, so tests can assert on exactly what
 * would be sent. `ready()` resolves once the collection choice has loaded (events
 * captured earlier are held until then).
 */
export function recordAnalytics() {
  const events: Recorded[] = [];
  const calls: [string, unknown?][] = [];
  /** Events and identity calls in the order the SDK received them. */
  const timeline: string[] = [];
  const call = (name: string, arg?: unknown) => {
    calls.push(arg === undefined ? [name] : [name, arg]);
    timeline.push(arg === undefined ? name : `${name}:${typeof arg === "object" ? JSON.stringify(arg) : String(arg)}`);
  };
  setAnalyticsSink({
    logEvent: async (name, params) => {
      events.push({ name, params });
      timeline.push(name);
    },
    setUserId: async (id) => call("setUserId", id),
    setUserProperties: async (properties) => call("setUserProperties", properties),
    setCollectionEnabled: async (enabled) => call("setCollectionEnabled", enabled),
    reset: async () => call("reset"),
  });

  return {
    events,
    calls,
    timeline,
    named: (name: string) => events.filter((e) => e.name === name),
    names: () => events.map((e) => e.name),
    clear: () => {
      events.length = 0;
      calls.length = 0;
      timeline.length = 0;
    },
    ready: () =>
      useAnalyticsPreferences.persist.hasHydrated()
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const unsubscribe = useAnalyticsPreferences.persist.onFinishHydration(() => {
              unsubscribe();
              resolve();
            });
          }),
  };
}
