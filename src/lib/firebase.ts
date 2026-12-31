import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore, initializeFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Both AgriMart and Uzhavan Direct Delivery share Firebase project `tangential-yew-pdrm3`.
// AgriMart stores its live orders, sellerOrders, shipments, deliveryRequests, and deliveryPartners
// in the named Firestore database `ai-studio-f50a1f06-d37a-4df8-b60a-693e3c89fd7c`.
// Override with VITE_FIREBASE_DATABASE_ID in deployment env if pointing to a different named DB.
export const AGRIMART_FIRESTORE_DATABASE_ID = 'ai-studio-f50a1f06-d37a-4df8-b60a-693e3c89fd7c';
export const FIREBASE_PROJECT_ID =
  (import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined)?.trim() || firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID =
  (import.meta.env.VITE_FIREBASE_DATABASE_ID as string | undefined)?.trim() || AGRIMART_FIRESTORE_DATABASE_ID;
export const BOOTSTRAPPED_ADMIN_EMAIL = 'selvavinayagam603@gmail.com';
export const AGRIMART_URL = 'https://agrimart-gray.vercel.app/';

const resolvedConfig = {
  ...firebaseConfig,
  projectId: FIREBASE_PROJECT_ID,
  authDomain:
    (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined)?.trim() || firebaseConfig.authDomain,
  apiKey: (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined)?.trim() || firebaseConfig.apiKey,
  firestoreDatabaseId: FIRESTORE_DATABASE_ID,
};

const app = getApps().length > 0 ? getApp() : initializeApp(resolvedConfig);

export const db = (() => {
  try {
    return initializeFirestore(
      app,
      {
        experimentalForceLongPolling: true,
        ignoreUndefinedProperties: true,
      },
      FIRESTORE_DATABASE_ID,
    );
  } catch {
    return getFirestore(app, FIRESTORE_DATABASE_ID);
  }
})();

export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(
    error instanceof Error && error.message
      ? `${error.message} (${path || operationType})`
      : JSON.stringify(errInfo),
  );
}

export async function getAuthBearerHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const currentUser = auth.currentUser;
  if (currentUser) {
    try {
      const token = await currentUser.getIdToken();
      headers.Authorization = `Bearer ${token}`;
    } catch {
      // Leave unauthenticated; server will reject protected endpoints
    }
  }
  return headers;
}
