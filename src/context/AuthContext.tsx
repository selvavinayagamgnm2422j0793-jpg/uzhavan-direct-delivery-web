import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import type { UserProfile, UserRole } from '../types/delivery';

export type DashboardView = 'admin' | 'manager' | 'partner' | 'tracking';

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  authReady: boolean;
  loadingAuth: boolean;
  authError: string | null;
  activeDashboard: DashboardView;
  setActiveDashboard: (view: DashboardView) => void;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  canAccessAdmin: boolean;
  canAccessManager: boolean;
  canAccessPartner: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function defaultDashboardForRole(role: UserRole): DashboardView {
  if (role === 'super_admin' || role === 'delivery_admin') return 'admin';
  if (role === 'delivery_manager') return 'manager';
  if (role === 'delivery_partner') return 'partner';
  return 'tracking';
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loadingAuth, setLoadingAuth] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [activeDashboard, setActiveDashboard] = useState<DashboardView>('admin');

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError(null);
      if (!nextUser) {
        setProfile(null);
        setAuthReady(true);
        return;
      }

      const userRef = doc(db, 'users', nextUser.uid);
      try {
        const snap = await getDoc(userRef);
        if (snap.exists()) {
          const data = snap.data() as UserProfile;
          setProfile(data);
          setActiveDashboard(defaultDashboardForRole(data.role));
        } else {
          const isBootstrapAdmin =
            nextUser.emailVerified &&
            (nextUser.email || '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
          const initialRole: UserRole = isBootstrapAdmin ? 'super_admin' : 'customer';
          const newProfile = {
            uid: nextUser.uid,
            email: nextUser.email || 'user@uzhavandirect.in',
            displayName: (nextUser.displayName || nextUser.email || 'Uzhavan User').slice(0, 120),
            role: initialRole,
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(userRef, newProfile);
          const created = {
            ...newProfile,
            createdAt: undefined,
            updatedAt: undefined,
          } as UserProfile;
          setProfile(created);
          setActiveDashboard(defaultDashboardForRole(initialRole));
        }
      } catch (err) {
        console.error('Failed to sync user profile:', err);
        try {
          handleFirestoreError(err, OperationType.WRITE, `users/${nextUser.uid}`);
        } catch (wrapped) {
          setAuthError(
            wrapped instanceof Error
              ? 'Unable to load account role profile. Please retry sign-in.'
              : 'Account sync failed.',
          );
        }
      } finally {
        setAuthReady(true);
      }
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = async () => {
    setLoadingAuth(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      switch (code) {
        case 'auth/popup-closed-by-user':
        case 'auth/cancelled-popup-request':
          setAuthError(null);
          break;
        case 'auth/unauthorized-domain':
          setAuthError(
            `Domain "${host}" is not authorized in Firebase Authentication. Add it under Firebase Console → Authentication → Settings → Authorized domains (project: ${auth.app.options.projectId}).`,
          );
          break;
        case 'auth/popup-blocked':
          setAuthError('Google sign-in popup was blocked by your browser. Please allow popups for this site and try again.');
          break;
        case 'auth/operation-not-allowed':
          setAuthError('Google Sign-In is disabled in Firebase Console. Enable Google under Authentication → Sign-in method.');
          break;
        case 'auth/network-request-failed':
          setAuthError('Network error during Google sign-in. Check your connection and try again.');
          break;
        default:
          setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
      }
    } finally {
      setLoadingAuth(false);
    }
  };

  const signOut = async () => {
    setLoadingAuth(true);
    try {
      await firebaseSignOut(auth);
      setProfile(null);
    } finally {
      setLoadingAuth(false);
    }
  };

  const role = profile?.role || 'customer';
  const canAccessAdmin = role === 'super_admin' || role === 'delivery_admin';
  const canAccessManager = canAccessAdmin || role === 'delivery_manager';
  const canAccessPartner = canAccessAdmin || role === 'delivery_partner';

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        authReady,
        loadingAuth,
        authError,
        activeDashboard,
        setActiveDashboard,
        signInWithGoogle,
        signOut,
        canAccessAdmin,
        canAccessManager,
        canAccessPartner,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside FirebaseProvider');
  return ctx;
}
