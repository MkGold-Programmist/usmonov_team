import { Capacitor } from '@capacitor/core';

/** Native (Android/iOS) shell setup: status bar, splash screen and the hardware back button. */
export async function initNativeShell(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    // Status bar colors follow the theme (see useTheme)
    const [{ SplashScreen }, { App }] = await Promise.all([
      import('@capacitor/splash-screen'),
      import('@capacitor/app'),
    ]);
    await SplashScreen.hide().catch(() => {});
    App.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) window.history.back();
      else void App.exitApp();
    });
  } catch {
    // plugins unavailable — ignore
  }
}
