import { cert, getApps, initializeApp, applicationDefault, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import webConfigJson from '../../firebase-applet-config.json' with { type: 'json' };

export interface FirebaseAdminContext {
  app: App;
  db: Firestore;
  auth: Auth;
  bucketName: string;
  projectId: string;
  /** Stable secret material shared by all instances (used to derive the session key). */
  secretMaterial: string;
}

interface WebConfig {
  projectId: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
}

function readWebConfig(): WebConfig {
  return webConfigJson as WebConfig;
}

/**
 * Reads the service account from FIREBASE_SERVICE_ACCOUNT (raw JSON or base64 JSON)
 * or falls back to GOOGLE_APPLICATION_CREDENTIALS. Returns null when nothing is configured,
 * so the server can still run locally with the file-based catalog.
 */
function readServiceAccount(): Record<string, string> | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (!raw) return null;
  try {
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf-8');
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && parsed.private_key && parsed.client_email) {
      return parsed;
    }
  } catch {
    // fallthrough
  }
  console.error('FIREBASE_SERVICE_ACCOUNT задан, но не является корректным JSON сервисного аккаунта.');
  return null;
}

let cached: FirebaseAdminContext | null | undefined;

export function getFirebaseAdmin(): FirebaseAdminContext | null {
  if (cached !== undefined) return cached;

  const webConfig = readWebConfig();
  const serviceAccount = readServiceAccount();
  const hasAdc = Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS);

  if (!serviceAccount && !hasAdc) {
    cached = null;
    return cached;
  }

  try {
    const projectId = serviceAccount?.project_id || webConfig.projectId;
    const bucketName =
      process.env.FIREBASE_STORAGE_BUCKET || webConfig.storageBucket || `${projectId}.appspot.com`;
    const app =
      getApps()[0] ||
      initializeApp({
        credential: serviceAccount ? cert(serviceAccount) : applicationDefault(),
        projectId,
        storageBucket: bucketName,
      });
    const databaseId = process.env.FIRESTORE_DATABASE_ID || webConfig.firestoreDatabaseId;
    const db = databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);
    db.settings({ ignoreUndefinedProperties: true });
    cached = {
      app,
      db,
      auth: getAuth(app),
      bucketName,
      projectId,
      secretMaterial: serviceAccount?.private_key || `${projectId}:${process.env.GOOGLE_APPLICATION_CREDENTIALS}`,
    };
  } catch (err) {
    console.error('Не удалось инициализировать firebase-admin:', err instanceof Error ? err.message : err);
    cached = null;
  }
  return cached;
}

/** Uploads a public product photo to Firebase Storage and returns a token download URL. */
export async function uploadToFirebaseStorage(
  ctx: FirebaseAdminContext,
  objectPath: string,
  buffer: Buffer,
  contentType: string,
  token: string
): Promise<string> {
  const bucket = getStorage(ctx.app).bucket(ctx.bucketName);
  await bucket.file(objectPath).save(buffer, {
    resumable: false,
    contentType,
    metadata: {
      cacheControl: 'public, max-age=31536000, immutable',
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });
  return `https://firebasestorage.googleapis.com/v0/b/${ctx.bucketName}/o/${encodeURIComponent(
    objectPath
  )}?alt=media&token=${token}`;
}
