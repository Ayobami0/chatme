# Analytics tracking plan

Everything here is emitted by the app through one typed wrapper, `track()` in
`src/core/analytics`, which sends to **Firebase Analytics** (`@react-native-firebase/analytics`
25.1.0). There is no backend analytics code. Reports describe what the app observed,
not a complete record of server activity: events can be missed during crashes,
collection opt-out or delivery loss.

## Setup

| Item | How |
|---|---|
| SDK | `@react-native-firebase/app` + `/analytics` 25.1.0. This is the last CocoaPods release; v26+ targets newer Expo SDKs. A development build is required (not Expo Go). |
| Config | `app.config.js` adds the Firebase plugins and iOS static linking only when both `GOOGLE_SERVICES_JSON` and `GOOGLE_SERVICE_INFO_PLIST` point at existing files. Without them, analytics is a no-op and the app builds as before. |
| Environments | One Firebase project per environment. Give the dev build the dev project's files and production builds the production files (EAS file environment variables). Every event also carries `environment` (`EXPO_PUBLIC_APP_ENV`, defaulting to `development` in `__DEV__`). Production reports filter on `environment = production`. |
| Automatic collection | Off in `firebase.json` until the user's collection choice has loaded; automatic `screen_view` is off because the app sends `screen_viewed`. |
| Consent | Settings → "Share usage analytics". The choice is persisted on the device. While it loads, captured events wait in memory; once it loads they are sent or dropped. |
| Debugging | Android: `adb shell setprop debug.firebase.analytics.app com.ilerioluwa.chatme`. iOS: launch argument `-FIRDebugEnabled`. Then open Firebase console → DebugView. |

## Wrapper rules (`src/core/analytics`)

- **Allowlist.** `contract.ts` lists every event, its allowed properties and their allowed
  values (enums, counts, durations, flags, opaque ids, bounded `UPPER_SNAKE` codes, route
  patterns). `track()` drops anything else. Message text, search terms, phone numbers,
  contact lists, OTPs, tokens, filenames and attachment URLs can't be sent. Raw exception
  text fails the `code` rule.
- **Common context** on every event: `event_id`, `schema_version` (1), `occurred_at`
  (capture time, kept when Firebase queues offline), `source: app`, `environment`,
  `app_version`, `platform`, `analytics_session_id` (per cold launch) and `screen_name`
  (route pattern such as `/(app)/chat/[conversationId]`, never parameter values).
- **Never blocks.** Every SDK call is wrapped; a failing or missing SDK can't break sign
  in, sending or Retry. Firebase queues events offline per its own policy.
- **Identity.** `identify(userId)` (the server's opaque account id) when a session is
  established or restored. At logout, `logout_completed` is tracked first, then
  `setUserId(null)` and `resetAnalyticsData`.
- **Async ownership.** Async work passes the `SessionHandle` that started it. An event
  from a session that has ended (logout, account switch, re-login) is dropped, so A's
  late events are never attributed to B.
- **Timing.** `duration_ms` uses a monotonic clock within one process. Durations are
  never computed across a restart (`resumed_after_restart: true` instead).

## Message lifecycle

Every send has one `operation_id`, its `clientMessageId`, which is kept across retries
and restarts. `src/features/chat/analytics/send-ledger.ts` persists one record per send
next to the outbox: attempt number, confirmed flag, recovery state and observed receipts.
It is cleared with the account at logout.

| Stage | Event | Rule |
|---|---|---|
| Attempted | `message_send_attempted` | A valid send entered the outbox (`useMessageSender.send`). Blank or blocked taps never reach it. |
| Confirmed | `message_send_confirmed` | The first of: send response (`api`), socket echo (`socket`), or the message appearing in fetched history (`history`). Later observations of the same send are ignored. An optimistic bubble is never a confirmation. |
| Failed | `message_send_failed` | `failure_stage` `media_upload` (nothing submitted, so `outcome: rejected`) or `message_submission`. A timeout, missing response or 5xx gives `outcome: unknown`. |
| Retry | `message_retry_started` | Manual Retry from the failed-message menu. Same `operation_id`, `attempt_number` incremented. |
| Recovered | `message_recovery_completed` | The send was confirmed after a failure (`recovered_from: failed`) or a restart interruption (`interrupted`, `retry_method: automatic`). This is never a second confirmation. |
| Delivery / read observed | `message_delivery_observed`, `message_read_observed` | The first receipt the app receives that covers the message. In groups, `one_recipient` comes first; `all_recipients` is sent only once every other member's receipt covers it. A read receipt also counts as delivery. |

## Event contract

"Where" is the code boundary. "Repeats" is the deduplication rule.

### Account and conversation

| Event | Trigger | Where | Key properties | Repeats |
|---|---|---|---|---|
| `app_opened` | Cold launch | `useNavigationTracking` (root layout) | – | Once per process |
| `screen_viewed` | Focused route changes | `useNavigationTracking` | `screen_name` (context) | Once per route change; rerenders don't emit |
| `onboarding_started` | Session moves signed-out → profile-setup | `AuthProvider` stage effect | `entry_step` | Not on a cold start that restores setup |
| `onboarding_completed` | profile-setup → app | `AuthProvider` stage effect | `photo_added` (skipping the photo is still completion) | Once per transition |
| `otp_requested` | Challenge API accepted (request or resend) | `signin.tsx`, `otp.tsx` | `request_kind` | Per accepted request |
| `otp_verification_failed` | Verify rejected or unavailable | `otp.tsx` | `reason`, `error_code` (never the code) | Per failure |
| `signup_completed` | – | – | Omitted: the verify response doesn't say whether the account is new | – |
| `login_completed` | OTP verify established a session | `AuthProvider.setAuthState` | `login_method: otp` (`login_kind` unknown, so omitted) | Per login |
| `logout_completed` | Local sign-out finished | `AuthProvider.endLocalSession` | `logout_kind: user / session_expired` | Before the identity reset |
| `conversation_opened` | Resolved conversation focused while the app is active | `ChatScreen` | `conversation_type`, `entry_point` | Per visit (refocus or return to foreground); rerenders don't emit |
| `conversation_creation_confirmed` | Create-group response | `useCreateGroup` | `conversation_type: group`, `member_count_bucket`, `has_photo` | Per creation. Direct chats use create-or-get with no "new" flag, so they aren't counted |
| `history_load_failed` | History failed after the query's retries | `useConversationMessages` | `load_kind` (`initial` / `refresh` / `older_page`), `error_code` | Once per failure; remounts don't repeat it |
| `history_retry_started` | User pressed a history Retry | `ChatScreen` | `load_kind` | Per press |

### Media

| Event | Trigger | Where | Key properties |
|---|---|---|---|
| `attachment_selected` | Picker returned a selection (a cancel is not one) | composer, profile picker, group create/edit | `entry_point`, `attachment_count` |
| `media_upload_started` | Upload work starts. A resumed attempt reuses the `operation_id` (`clientUploadId`). Reusing a completed asset is not a start. | `MediaService.uploadMedia` | `purpose`, `attempt_number`, `resume_stage` |
| `media_upload_completed` | Completion response confirms a ready asset (bytes transferred alone are not completion) | `MediaService.uploadMedia` | `duration_ms` from the first attempt in this process |
| `media_upload_failed` | Upload can't proceed | `useUpload` (`read`), `MediaService` (`authorization` / `transfer` / `completion`) | `failure_stage`, `error_code`, `retryable` |
| `attachment_opened` / `attachment_open_failed` | A server attachment image loads or errors for viewing | `ChatBubbleImageAttachment` | `message_type`, `reason`. Once per attachment per process; local previews are excluded. |

### Additional features

| Feature | Events | Notes |
|---|---|---|
| Groups | `group_left` | On a confirmed leave (`useConversationRemoval`). `group_member_added` is defined but not emitted yet: no UI calls add-members. |
| Search | `search_completed` | User search in the new-group flow; buckets only, never the query. |
| Contact discovery | `contact_discovery_completed` | Matched and unmatched counts, bucketed; never the contact list. |
| Permissions | `permission_result` | Photos (composer, profile, group create), camera (profile), contacts, notifications (only when actually prompted). Results: granted, limited, denied or blocked. |
| Push | `push_registration_completed` / `push_registration_failed` | Platform and error code; never the token. |
| Notifications | `notification_opened` | `app_state`: cold_start, background or foreground. The same tap reported twice is deduplicated. No payload. |
| Links and routing | `deep_link_opened`, `navigation_destination_resolved` | No raw URL. The chat screen reports `opened` or `unavailable`, plus `required_step` (login or profile) for links and taps that arrived signed out. |
| Conversation settings | `conversation_setting_changed` | Pin, archive and mute, after the API confirms, with the resulting value. Favourite doesn't exist in the app. |
| Not supported in the app | Voice notes, message actions (edit/delete/reactions), replies, PIN/security settings | Omitted until the features exist. |

## Dashboard definitions

Build these in Firebase / GA4 Explorations on production data (`environment = production`).
Count distinct `operation_id`s, not taps. Let each window finish before reading it.

| Metric | Definition |
|---|---|
| Onboarding completion | Distinct users with `onboarding_completed` within 24 h of `onboarding_started` ÷ users with `onboarding_started`. Break down by `entry_step`, platform, app version. |
| Activation | No signup signal exists, so use the first-login cohort: users with `login_completed` and a `message_send_confirmed` within 24 h ÷ that cohort. |
| DAU / WAU | Distinct users with `conversation_opened` or `message_send_confirmed` per day or week. Background-only receipts don't count. |
| Day 1 / Day 7 retention | Activated users with that same activity on day 1 or day 7 after activation (one timezone, exact day) ÷ the cohort. |
| Send confirmation rate | Distinct `operation_id`s with `message_send_confirmed` within 24 h ÷ distinct `message_send_attempted`. Report unresolved sends separately; unresolved doesn't mean rejected. |
| Send confirmation time | Median and p95 of `duration_ms` on `message_send_confirmed` where `resumed_after_restart = false`. Break down by `message_type`. |
| Retry recovery rate | Distinct `operation_id`s with `message_recovery_completed` within 24 h ÷ distinct ids with `message_retry_started`. Break down by `failure_stage`. |
| Media reliability | Per `operation_id`: completed, failed (last event `media_upload_failed`) or unresolved; `duration_ms` to ready. Break down by `failure_stage` and `purpose`. |
| Notification conversion | `notification_opened` → `navigation_destination_resolved` (`result = opened`) → `conversation_opened` or `message_send_confirmed` within 10 min. Break down by `app_state` and `required_step`. |
| Feature adoption | Distinct users with `attachment_selected` / `conversation_creation_confirmed` (group) / `search_completed` / `conversation_setting_changed` ÷ active users in the same period. |
| Receipts (optional) | `message_delivery_observed` and `message_read_observed` by `receipt_scope`, from statuses the app actually received. |

## Verification

Automated tests (`pnpm run test`) mock the SDK with a recording sink (`tests/mocks/analytics.ts`):

- `tests/core/analytics/track.test.ts`: allowlist (text, OTP, token, phone, URL, filename and raw exception text are rejected), common context, ended-session events dropped, collection choice respected (including events captured before it loads), SDK failures don't throw, logout identity order, error and permission classification.
- `tests/features/chat/analytics/send-tracking.test.ts`: one attempt and one confirmation across API, socket and history; socket-before-API; timeout gives `unknown`, then manual retry gives recovery with no second confirmation; restart resume (`interrupted`, no duration); a send finishing after logout isn't attributed; upload-stage failure gives `rejected`; the optimistic bubble isn't success; group receipt scopes.
- `tests/shared/context/auth-analytics.test.tsx`: A's logout tracked before reset, then B identified; onboarding transitions, but not a restored session.
- `tests/shared/navigation/navigation-analytics.test.tsx`: `app_opened` once, `screen_viewed` once per route, link reported without its URL, destination resolved once with `required_step`.
- `tests/features/chat/screens/chat-history.test.tsx`: one `conversation_opened` across rerenders; history failure reported once, then the retry.
- `tests/services/media.test.ts`: one logical upload across a failed completion and a resumed attempt; no filenames.

**Still to verify on a device** (needs Firebase projects and a development build): real
delivery in DebugView, the offline queue, iOS static-framework build, notification and
deep-link flows, and dashboard screenshots.
