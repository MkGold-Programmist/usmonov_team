import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import firebaseConfig from '../firebase-applet-config.json';

/**
 * Firebase is loaded lazily: the catalog normally comes from our server, so the
 * Firestore/Auth SDKs are only downloaded when they are actually needed.
 */
function app(): FirebaseApp {
  return getApps()[0] || initializeApp(firebaseConfig);
}

export async function getDb() {
  const { initializeFirestore, getFirestore } = await import('firebase/firestore');
  try {
    return initializeFirestore(app(), { experimentalForceLongPolling: true }, firebaseConfig.firestoreDatabaseId);
  } catch {
    return getFirestore(app(), firebaseConfig.firestoreDatabaseId);
  }
}

/** Used only for SMS phone verification (Firebase Phone Auth). */
export async function getFirebaseAuth() {
  const mod = await import('firebase/auth');
  const auth = mod.getAuth(app());
  auth.useDeviceLanguage();
  return { auth, ...mod };
}
