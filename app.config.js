// Extends app.json with Firebase Analytics when its config files are provided.
//
// Each environment has its own Firebase project, so development and production
// analytics stay separate. Point these at that project's files (locally in
// .env.local, on EAS as file environment variables):
//   GOOGLE_SERVICES_JSON       -> google-services.json (Android)
//   GOOGLE_SERVICE_INFO_PLIST  -> GoogleService-Info.plist (iOS)
// Without both files the Firebase plugins are left out and analytics is a no-op.
const fs = require("fs");

const RNFB_MODULES = ["RNFBApp", "RNFBAnalytics"];

module.exports = ({ config }) => {
  const androidFile = process.env.GOOGLE_SERVICES_JSON;
  const iosFile = process.env.GOOGLE_SERVICE_INFO_PLIST;
  const firebaseEnabled = Boolean(
    androidFile && iosFile && fs.existsSync(androidFile) && fs.existsSync(iosFile),
  );

  if (!firebaseEnabled) return config;

  return {
    ...config,
    android: { ...config.android, googleServicesFile: androidFile },
    ios: { ...config.ios, googleServicesFile: iosFile },
    plugins: [
      ...config.plugins,
      "@react-native-firebase/app",
      ["@react-native-firebase/analytics", { ios: { withoutAdIdSupport: true } }],
      // Required by @react-native-firebase 25 with Expo's prebuilt React Native core.
      [
        "expo-build-properties",
        { ios: { useFrameworks: "static", forceStaticLinking: RNFB_MODULES } },
      ],
    ],
  };
};
