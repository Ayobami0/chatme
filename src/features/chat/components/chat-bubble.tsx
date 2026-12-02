import { track } from "@core/analytics";
import { AppText } from "@components";
import { AppAvatar } from "@shared/components/app-avatar";
import {
  OutlineCheckSvg,
  OutlineClockSvg,
  OutlineDoubleCheckSvg,
  OutlineExclamationCircleSvg,
} from "@shared/components/svgs/icons";
import { useAuth } from "@shared/context/auth-context";
import { useThemeColor } from "@shared/hooks/use-theme-color";
import { MessageModel } from "@shared/types/models";
import { formatMessageTime } from "@shared/utils/datetime";
import { Image } from "expo-image";
import { Pressable, View } from "react-native";

export type MessageState =
  "pending" | "sent" | "success" | "delivered" | "read" | "viewed" | "error";

type ChatBubbleProps = {
  message: MessageModel;
  state: MessageState;
  forGroup?: boolean;
  sender?: {
    displayName?: string | null;
    avatarUrl?: string | null;
  };
  /** Shown for failed sends; tapping the bubble invokes it. */
  onFailedPress?: () => void;
};

const STATE_LABELS: Record<MessageState, string> = {
  pending: "Sending",
  sent: "Sent",
  success: "Sent",
  delivered: "Delivered",
  read: "Read",
  viewed: "Read",
  error: "Not sent. Double tap for options",
};

export function ChatBubble(props: ChatBubbleProps) {
  const { message, state, forGroup = false, sender, onFailedPress } = props;
  const formatedDate = formatMessageTime(new Date(message.createdAt));
  const { user } = useAuth();
  const isMine = message.senderId === user?.id;
  const subtextColor = useThemeColor("subtext");
  const primaryColor = useThemeColor("primary");
  const dangerColor = useThemeColor("danger");

  const effectiveSenderName = sender?.displayName;
  const effectiveSenderAvatarUrl = sender?.avatarUrl;
  const showGroupSender = forGroup && !isMine;

  const StateIcon = () => {
    switch (state) {
      case "pending":
        return <OutlineClockSvg width={16} height={16} color={subtextColor} />;
      case "sent":
      case "success":
        return <OutlineCheckSvg width={16} height={16} color={subtextColor} />;
      case "delivered":
        return (
          <OutlineDoubleCheckSvg width={16} height={16} color={subtextColor} />
        );
      case "read":
      case "viewed":
        return (
          <OutlineDoubleCheckSvg width={16} height={16} color={primaryColor} />
        );
      case "error":
        return (
          <OutlineExclamationCircleSvg
            width={16}
            height={16}
            color={dangerColor}
          />
        );
    }
  };

  const hasAttachments = message.attachments && message.attachments.length > 0;

  const isFailed = state === "error" && Boolean(onFailedPress);
  const accessibilityLabel = [
    showGroupSender ? effectiveSenderName : isMine ? "You" : undefined,
    message.text ?? (hasAttachments ? "Photo" : undefined),
    formatedDate,
    isMine ? STATE_LABELS[state] : undefined,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Pressable
      disabled={!isFailed}
      onPress={onFailedPress}
      accessible
      accessibilityRole={isFailed ? "button" : undefined}
      accessibilityLabel={accessibilityLabel}
      className={`flex-row items-end mx-6 gap-2.5 ${isMine ? "justify-end" : "justify-start"}`}
    >
      {showGroupSender && (
        <AppAvatar url={effectiveSenderAvatarUrl} size={32} isOnline={false} />
      )}
      <View className="max-w-[70%]">
        <View
          style={{
            shadowColor: "#183421",
            shadowOffset: { width: 0, height: 3 },
            shadowOpacity: 0.01,
            shadowRadius: 8,
            elevation: 3,
          }}
          className={`gap-1 rounded-2xl ${isMine ? "bg-primary rounded-br-none" : "bg-secondary rounded-bl-none"} py-3 px-4`}
        >
          {showGroupSender && effectiveSenderName && (
            <AppText
              variant="body-sm-semibold"
              color="primary"
            >
              {effectiveSenderName}
            </AppText>
          )}
          {hasAttachments && <ChatBubbleImageAttachment message={message} />}
          {message.text && (
            <AppText
              color={isMine ? "onPrimary" : "body"}
              variant="body-md-medium"
            >
              {message.text}
            </AppText>
          )}
        </View>
        <View
          className={`flex-row flex-1 items-center ${isMine ? "justify-end" : "justify-start pl-1"}`}
        >
          <AppText variant="body-md-medium" color="caption" size={12}>
            {formatedDate}
          </AppText>
          {isMine && <StateIcon />}
          {isFailed && (
            <AppText variant="body-sm-medium" color="danger" size={12}>
              {" "}Not sent · Tap to retry
            </AppText>
          )}
        </View>
      </View>
    </Pressable>
  );
}

export function TypingChatBubble(props?: {
  forGroup?: boolean;
  senderAvatarUrl?: string | null;
}) {
  const { forGroup = false, senderAvatarUrl } = props ?? {};
  return (
    <View className="flex-row items-end mx-6 gap-2.5 justify-start">
      {forGroup && (
        <AppAvatar url={senderAvatarUrl} size={32} isOnline={false} />
      )}
      <View
        style={{
          shadowColor: "#183421",
          shadowOffset: { width: 0, height: 3 },
          shadowOpacity: 0.01,
          shadowRadius: 8,
          elevation: 3,
        }}
        className={`rounded-xl bg-secondary rounded-bl-none py-3 px-4`}
      >
        <View className="flex-row items-center gap-2">
          <View className="size-2 bg-body rounded-full animate-pulse"></View>
          <View className="size-2 bg-body rounded-full animate-pulse"></View>
          <View className="size-2 bg-body rounded-full animate-pulse"></View>
        </View>
      </View>
    </View>
  );
}

/** Attachments already reported this process, so list remounts don't repeat the event. */
const reportedAttachments = new Set<string>();

/**
 * `onLoad`/`onError` props that report a server attachment loading for viewing (or
 * failing to) once. Local previews of unsent attachments are not views.
 */
function attachmentTracking(message: MessageModel, index: number, url?: string | null) {
  const key = `${message.id}:${index}`;
  const report = (opened: boolean, reason?: "load_error" | "missing_url") => {
    if (reportedAttachments.has(key)) return;
    reportedAttachments.add(key);
    if (opened) track("attachment_opened", { message_type: "image" });
    else track("attachment_open_failed", { message_type: "image", reason });
  };
  if (!url?.startsWith("http")) return {};
  return { onLoad: () => report(true), onError: () => report(false, "load_error") };
}

function ChatBubbleImageAttachment({ message }: { message: MessageModel }) {
  if (message.attachments?.length == 1)
    return (
      <View className="size-[200]">
        <View className="flex-1">
          <Image
            {...attachmentTracking(message, 0, message.attachments[0].url)}
            source={{ uri: message.attachments[0].url }}
            style={{ height: "100%", width: "100%", borderRadius: 8 }}
          />
        </View>
      </View>
    );

  if (message.attachments?.length == 2)
    return (
      <View className="size-[200]">
        <View className="flex-1 gap-2">
          {message.attachments.map((item, i) => (
            <View key={i} className="flex-1">
              <Image
                {...attachmentTracking(message, i, item.url)}
                source={{ uri: item.url }}
                style={{ height: "100%", width: "100%", borderRadius: 8 }}
              />
            </View>
          ))}
        </View>
      </View>
    );

  return (
    <View className="size-[200] flex-row flex-wrap">
      {message.attachments!.slice(0, 4).map((item, index) => {
        const remaining = message.attachments!.length - 4;
        const isLastVisibleCell = index === 3 && remaining > 0;

        return (
          <View key={index} className="w-1/2 aspect-square p-0.5">
            <View className="flex-1 rounded-md overflow-hidden">
              <Image
                {...attachmentTracking(message, index, item.url)}
                source={{ uri: item.url ?? "" }}
                style={{ height: "100%", width: "100%", borderRadius: 8 }}
              />
              {isLastVisibleCell && (
                <View className="absolute inset-0 bg-black/40 items-center justify-center">
                  <AppText color="onPrimary" variant="h4">
                    +{remaining}
                  </AppText>
                </View>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}
