import { EVENTS, EventName, Rule } from "./contract";

export type AnalyticsValue = string | number;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CODE = /^[A-Z0-9_]{1,40}$/;
const ROUTE = /^[A-Za-z0-9_/()[\]-]{1,100}$/;

/** Returns the value as it should be sent, or undefined when the rule rejects it. */
export function checkValue(rule: Rule, value: unknown): AnalyticsValue | undefined {
  switch (rule.kind) {
    case "enum":
      return typeof value === "string" && rule.values.includes(value) ? value : undefined;
    case "count":
    case "duration":
      return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.round(value)
        : undefined;
    case "flag":
      return typeof value === "boolean" ? String(value) : undefined;
    case "id":
      return typeof value === "string" && ID.test(value) ? value : undefined;
    case "code":
      return typeof value === "string" && CODE.test(value) ? value : undefined;
    case "route":
      return typeof value === "string" && ROUTE.test(value) ? value : undefined;
  }
}

/**
 * Keeps only the properties the contract allows for `name`, with allowed values.
 * Anything else is dropped (and reported in development), never sent.
 */
export function sanitizeProperties(
  name: EventName,
  properties: Record<string, unknown> = {},
): { params: Record<string, AnalyticsValue>; rejected: string[] } {
  const rules = EVENTS[name] as Record<string, Rule>;
  const params: Record<string, AnalyticsValue> = {};
  const rejected: string[] = [];

  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined) continue;
    const rule = rules[key];
    const checked = rule ? checkValue(rule, value) : undefined;
    if (checked === undefined) rejected.push(key);
    else params[key] = checked;
  }

  return { params, rejected };
}

/** Buckets a count for breakdowns, so exact sizes (contact lists, groups) aren't sent. */
export function countBucket(n: number): "0" | "1" | "2-5" | "6-20" | "21-100" | "100+" {
  if (n <= 0) return "0";
  if (n === 1) return "1";
  if (n <= 5) return "2-5";
  if (n <= 20) return "6-20";
  if (n <= 100) return "21-100";
  return "100+";
}
