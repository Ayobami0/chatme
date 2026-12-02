/**
 * The app's analytics event contract: every event name, its allowed properties and
 * their allowed values. This is also the privacy allowlist. `track` drops any
 * property not listed here, and any value outside its allowed set, so message text,
 * OTPs, tokens, phone numbers, search terms, filenames and URLs can't be sent even
 * by mistake. Triggers, app locations and repetition rules are documented in
 * docs/analytics-tracking-plan.md.
 */

export const SCHEMA_VERSION = 1;

const oneOf = <const T extends readonly string[]>(...values: T) => ({ kind: "enum", values }) as const;
const count = { kind: "count" } as const; // non-negative integer
const duration = { kind: "duration" } as const; // non-negative integer milliseconds
const flag = { kind: "flag" } as const;
const id = { kind: "id" } as const; // opaque client-generated identifier, never content
const code = { kind: "code" } as const; // UPPER_SNAKE_CASE bounded error code
const route = { kind: "route" } as const; // route pattern without parameter values

type Rule =
  | { kind: "enum"; values: readonly string[] }
  | typeof count
  | typeof duration
  | typeof flag
  | typeof id
  | typeof code
  | typeof route;

const bucket = oneOf("0", "1", "2-5", "6-20", "21-100", "100+");
const messageType = oneOf("text", "image", "audio");
const conversationType = oneOf("direct", "group");
const outcome = oneOf("confirmed", "rejected", "unknown");
const confirmationSource = oneOf("api", "socket", "history");
const loadKind = oneOf("initial", "older_page", "refresh");
const uploadPurpose = oneOf("message_attachment", "profile_avatar", "group_avatar");
const uploadStage = oneOf("read", "authorization", "transfer", "completion");
const entryPoint = oneOf(
  "composer",
  "profile_setup",
  "group_create",
  "group_edit",
  "chat_info",
  "chat_list",
  "new_chat",
  "notification",
  "deep_link",
);
const networkStatus = oneOf("online", "offline", "unknown");

export const EVENTS = {
  // Account and conversation
  app_opened: {},
  screen_viewed: {},
  onboarding_started: { entry_step: oneOf("name", "image") },
  onboarding_completed: { photo_added: flag },
  otp_requested: { request_kind: oneOf("initial", "resend") },
  otp_verification_failed: {
    reason: oneOf("invalid_code", "expired", "too_many_attempts", "network", "server", "unknown"),
    error_code: code,
  },
  login_completed: { login_method: oneOf("otp") },
  logout_completed: { logout_kind: oneOf("user", "session_expired") },
  conversation_opened: { conversation_type: conversationType, entry_point: entryPoint },
  conversation_creation_confirmed: { conversation_type: conversationType, member_count_bucket: bucket, has_photo: flag },
  history_load_failed: { load_kind: loadKind, error_code: code, retryable: flag },
  history_retry_started: { load_kind: loadKind },

  // Messages
  message_send_attempted: {
    operation_id: id,
    message_type: messageType,
    conversation_type: conversationType,
    attachment_count: count,
    attempt_number: count,
    network_status: networkStatus,
  },
  message_send_confirmed: {
    operation_id: id,
    message_type: messageType,
    conversation_type: conversationType,
    attachment_count: count,
    attempt_number: count,
    confirmation_source: confirmationSource,
    duration_ms: duration,
    resumed_after_restart: flag,
  },
  message_send_failed: {
    operation_id: id,
    message_type: messageType,
    conversation_type: conversationType,
    failure_stage: oneOf("media_upload", "message_submission"),
    error_code: code,
    outcome,
    retryable: flag,
    attempt_number: count,
    network_status: networkStatus,
  },
  message_retry_started: { operation_id: id, message_type: messageType, attempt_number: count, retry_method: oneOf("manual") },
  message_recovery_completed: {
    operation_id: id,
    message_type: messageType,
    attempt_number: count,
    recovered_from: oneOf("failed", "interrupted"),
    failure_stage: oneOf("media_upload", "message_submission", "unknown"),
    retry_method: oneOf("manual", "automatic"),
  },
  message_delivery_observed: { operation_id: id, conversation_type: conversationType, receipt_scope: oneOf("one_recipient", "all_recipients") },
  message_read_observed: { operation_id: id, conversation_type: conversationType, receipt_scope: oneOf("one_recipient", "all_recipients") },

  // Media
  attachment_selected: { entry_point: entryPoint, message_type: messageType, attachment_count: count },
  media_upload_started: { operation_id: id, purpose: uploadPurpose, attempt_number: count, resume_stage: oneOf("none", "transfer", "completion") },
  media_upload_completed: { operation_id: id, purpose: uploadPurpose, attempt_number: count, duration_ms: duration },
  media_upload_failed: { operation_id: id, purpose: uploadPurpose, failure_stage: uploadStage, error_code: code, retryable: flag, attempt_number: count },
  attachment_opened: { message_type: messageType },
  attachment_open_failed: { message_type: messageType, reason: oneOf("load_error", "unsupported", "missing_url") },

  // Additional features
  group_member_added: { member_count_bucket: bucket, entry_point: entryPoint },
  group_left: { entry_point: entryPoint },
  search_completed: { search_scope: oneOf("users"), result_count_bucket: bucket, query_length_bucket: bucket },
  contact_discovery_completed: { matched_count_bucket: bucket, unmatched_count_bucket: bucket },
  permission_result: {
    permission_type: oneOf("camera", "photos", "microphone", "contacts", "notifications"),
    result: oneOf("granted", "limited", "denied", "blocked"),
    entry_point: entryPoint,
  },
  push_registration_completed: { platform: oneOf("ios", "android") },
  push_registration_failed: { platform: oneOf("ios", "android"), error_code: code },
  notification_opened: { notification_type: oneOf("message"), destination_type: oneOf("conversation"), app_state: oneOf("cold_start", "background", "foreground") },
  deep_link_opened: { entry_point: oneOf("url"), destination_type: oneOf("conversation", "other") },
  navigation_destination_resolved: {
    entry_point: oneOf("notification", "deep_link"),
    destination_type: oneOf("conversation"),
    result: oneOf("opened", "unavailable"),
    required_step: oneOf("none", "login", "profile"),
  },
  conversation_setting_changed: { setting: oneOf("mute", "archive", "pin"), enabled: flag },
} as const satisfies Record<string, Record<string, Rule>>;

/** Common context attached by `track` to every event. */
export const CONTEXT = {
  event_id: id,
  schema_version: count,
  occurred_at: { kind: "timestamp" },
  source: oneOf("app"),
  environment: oneOf("development", "production"),
  app_version: { kind: "version" },
  platform: oneOf("ios", "android", "web"),
  analytics_session_id: id,
  screen_name: route,
} as const;

export type EventName = keyof typeof EVENTS;

type ValueOf<R> = R extends { kind: "enum"; values: readonly (infer V)[] }
  ? V
  : R extends { kind: "count" | "duration" }
    ? number
    : R extends { kind: "flag" }
      ? boolean
      : string;

export type EventProperties<N extends EventName> = {
  [K in keyof (typeof EVENTS)[N]]?: ValueOf<(typeof EVENTS)[N][K]>;
};

/** A screen name for `screen_viewed`, which takes it from context instead of properties. */
export type ScreenName = string;

export type { Rule };
