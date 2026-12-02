import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { describeFailure } from "@core/analytics/errors";
import { log } from "@logging";
import { isStaleSession } from "@core/network/errors";
import { getActiveConversation } from "./active-conversation";
import {
  conversationIdFromNotification,
  conversationIdFromResponse,
} from "./notification-routing";
import { registerForPushNotifications } from "./push-registration";
import { track } from "@core/analytics";
import { markPendingEntry } from "@shared/navigation/analytics";
import type { SessionStage } from "@shared/context/auth-context";

/** Foreground behaviour: no banner for the chat the user is already looking at. */
export function configureNotificationHandler() {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const isOpenChat =
        conversationIdFromNotification(notification) === getActiveConversation();
      return {
        shouldShowBanner: !isOpenChat,
        shouldShowList: !isOpenChat,
        shouldPlaySound: !isOpenChat,
        shouldSetBadge: false,
      };
    },
  });
}

/**
 * Registers for push while signed in to the app. Retries a failed attempt (e.g.
 * offline) when the app returns to the foreground, and re-registers when Expo
 * rotates the token.
 */
export function usePushRegistration() {
  const registered = useRef(false);

  useEffect(() => {
    let active = true;

    const register = async (token?: string) => {
      try {
        // "denied" and "unavailable" are final for this session; only errors are retried.
        await registerForPushNotifications(token);
        if (active) registered.current = true;
      } catch (error) {
        if (isStaleSession(error)) return;
        log.warn("Push registration failed", (error as Error)?.message);
        if (Platform.OS === "ios" || Platform.OS === "android") {
          track("push_registration_failed", {
            platform: Platform.OS,
            error_code: describeFailure(error).error_code,
          });
        }
      }
    };

    void register();
    const tokenSubscription = Notifications.addPushTokenListener(() => {
      // The listener receives the native token; ask again for the Expo token.
      void register();
    });
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && !registered.current) void register();
    });

    return () => {
      active = false;
      tokenSubscription.remove();
      appStateSubscription.remove();
    };
  }, []);
}

/**
 * Opens the chat a notification was tapped for, both from a cold start and while
 * running. The tap is held until the session is restored and the app stage is
 * active (`ready`), then routed through the id-only chat route, which validates
 * access and shows "not available" otherwise.
 */
export function useNotificationRouting(ready: boolean, stage: SessionStage = "app") {
  const [pendingId, setPendingId] = useState<string>();
  const stageRef = useRef(stage);
  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);

  useEffect(() => {
    let active = true;
    // The launch response and the listener can both report the same tap.
    const seen = new Set<string>();
    const opened = (
      response: Notifications.NotificationResponse | null,
      appState: "cold_start" | "background" | "foreground",
    ) => {
      const id = conversationIdFromResponse(response);
      if (!active || !id || !response) return;
      const tapId = response.notification.request.identifier;
      if (seen.has(tapId)) return;
      seen.add(tapId);
      // No payload or ids are sent; the conversation id only drives routing.
      track("notification_opened", {
        notification_type: "message",
        destination_type: "conversation",
        app_state: appState,
      });
      markPendingEntry("notification", id, stageRef.current);
      setPendingId(id);
    };

    void Notifications.getLastNotificationResponseAsync().then((response) =>
      opened(response, "cold_start"),
    );
    const subscription = Notifications.addNotificationResponseReceivedListener((response) =>
      opened(response, AppState.currentState === "active" ? "foreground" : "background"),
    );

    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!ready || !pendingId) return;
    setPendingId(undefined);
    void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
    // Let the stage's initial redirect (to /chats) settle, so the chat opens on top of it.
    requestAnimationFrame(() =>
      router.push({ pathname: "/chat/[conversationId]", params: { conversationId: pendingId } }),
    );
  }, [ready, pendingId]);
}
