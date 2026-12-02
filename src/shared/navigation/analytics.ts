import { setCurrentScreen, track } from "@core/analytics";
import * as Linking from "expo-linking";
import { useSegments } from "expo-router";
import { useEffect, useRef } from "react";
import type { SessionStage } from "@shared/context/auth-context";

type EntryPoint = "notification" | "deep_link";
type RequiredStep = "none" | "login" | "profile";

/**
 * A notification tap or link waiting to reach its conversation. The chat screen
 * reports the result (`navigation_destination_resolved`) once it knows whether the
 * conversation opened, then clears it.
 */
let pendingEntry: { entryPoint: EntryPoint; requiredStep: RequiredStep; conversationId: string } | null =
  null;

export const requiredStepFor = (stage: SessionStage): RequiredStep =>
  stage === "signed-out" ? "login" : stage === "profile-setup" ? "profile" : "none";

export function markPendingEntry(entryPoint: EntryPoint, conversationId: string, stage: SessionStage) {
  pendingEntry = { entryPoint, requiredStep: requiredStepFor(stage), conversationId };
}

/** Called by the chat screen once the conversation resolved or was unavailable. */
export function resolvePendingEntry(conversationId: string, result: "opened" | "unavailable") {
  if (pendingEntry?.conversationId !== conversationId) return undefined;
  const entry = pendingEntry;
  pendingEntry = null;
  track("navigation_destination_resolved", {
    entry_point: entry.entryPoint,
    destination_type: "conversation",
    result,
    required_step: entry.requiredStep,
  });
  return entry.entryPoint;
}

/** The entry point of a pending entry for this conversation, without consuming it. */
export const pendingEntryPoint = (conversationId: string) =>
  pendingEntry?.conversationId === conversationId ? pendingEntry.entryPoint : undefined;

/** Conversation id from a `chatme://chat/<id>` (or https) link; never sent to analytics. */
export function conversationIdFromUrl(url: string): string | undefined {
  const { path } = Linking.parse(url);
  const match = path?.match(/^chat\/([^/?#]+)/);
  return match?.[1];
}

let appOpenedTracked = false;

/**
 * Root-level tracking: one `app_opened` per cold launch, `screen_viewed` when the
 * focused route changes (the route pattern, never its parameter values), and links
 * that open the app. Rerenders don't emit anything.
 */
export function useNavigationTracking(stage: SessionStage) {
  const segments = useSegments();
  const route = `/${segments.join("/")}`;

  useEffect(() => {
    if (appOpenedTracked) return;
    appOpenedTracked = true;
    track("app_opened");
  }, []);

  useEffect(() => {
    setCurrentScreen(route);
    track("screen_viewed");
  }, [route]);

  const stageRef = useRef(stage);
  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);
  useEffect(() => {
    const onUrl = (url: string | null) => {
      if (!url) return;
      const conversationId = conversationIdFromUrl(url);
      // The raw URL is never sent; only what kind of destination it points to.
      track("deep_link_opened", {
        entry_point: "url",
        destination_type: conversationId ? "conversation" : "other",
      });
      if (conversationId) markPendingEntry("deep_link", conversationId, stageRef.current);
    };
    void Linking.getInitialURL().then(onUrl).catch(() => undefined);
    const subscription = Linking.addEventListener("url", ({ url }) => onUrl(url));
    return () => subscription.remove();
  }, []);
}
