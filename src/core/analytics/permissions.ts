/** A permission response from any Expo module, reduced to the analytics result. */
export function permissionResult(response: {
  granted?: boolean;
  status?: string;
  canAskAgain?: boolean;
  accessPrivileges?: string;
}): "granted" | "limited" | "denied" | "blocked" {
  const granted = response.granted ?? response.status === "granted";
  if (granted) return response.accessPrivileges === "limited" ? "limited" : "granted";
  return response.canAskAgain === false ? "blocked" : "denied";
}
