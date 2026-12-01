import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.usmonovteam.app',
  appName: 'UsmonovTeam',
  webDir: 'dist',
  backgroundColor: '#F3F3F5',
  android: {
    // WebView content is served from https://localhost
    allowMixedContent: false,
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#F3F3F5',
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      backgroundColor: '#0D0D0F',
      showSpinner: false,
    },
    SystemBars: {
      insetsHandling: 'css',
      style: 'LIGHT',
    },
    StatusBar: {
      overlaysWebView: false,
      style: 'LIGHT',
      backgroundColor: '#F3F3F5',
    },
  },
};

export default config;
