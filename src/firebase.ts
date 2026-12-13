import firebaseConfig from '../firebase-applet-config.json';

/**
 * Firebase is loaded only on demand: the catalog normally comes from our server, so none of the
 * Firebase SDK is part of the first download. It is used for the offline catalog fallback
 * (Firestore) and optional SMS sign-in (Auth).
 */
async function app() {
  const { initializeApp, getApps } = await import('firebase/app');
  return getApps()[0] || initializeApp(firebaseConfig);
}

export async function getDb() {
  const [{ initializeFirestore, getFirestore }, firebaseApp] = await Promise.all([import('firebase/firestore'), app()]);
  try {
    return initializeFirestore(firebaseApp, { experimentalForceLongPolling: true }, firebaseConfig.firestoreDatabaseId);
  } catch {
    return getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
  }
}

/** Used only for SMS phone verification (Firebase Phone Auth). */
export async function getFirebaseAuth() {
  const [mod, firebaseApp] = await Promise.all([import('firebase/auth'), app()]);
  const auth = mod.getAuth(firebaseApp);
  auth.useDeviceLanguage();
  return { auth, ...mod };
}
