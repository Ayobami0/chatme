import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/** The user's analytics collection choice, kept on this device across accounts. */
export const useAnalyticsPreferences = create<{
  collectionEnabled: boolean;
  setCollectionEnabled: (enabled: boolean) => void;
}>()(
  persist(
    (set) => ({
      collectionEnabled: true,
      setCollectionEnabled: (collectionEnabled) => set({ collectionEnabled }),
    }),
    { name: "analytics_preferences", storage: createJSONStorage(() => AsyncStorage) },
  ),
);
