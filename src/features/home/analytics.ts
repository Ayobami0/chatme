import { track } from "@core/analytics";

/** A conversation setting the server confirmed changing. */
export const trackSettingChanged = (setting: "mute" | "archive" | "pin", enabled: boolean) =>
  track("conversation_setting_changed", { setting, enabled });
