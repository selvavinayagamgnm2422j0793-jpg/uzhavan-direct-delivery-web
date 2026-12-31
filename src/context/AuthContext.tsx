import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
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
import { submitPartnerApplication } from '../lib/operationsApi';
import { isAdminRole, isManagerRole, isPartnerRole } from '../lib/utils';
import type {
  DeliveryPartner,
  PartnerVerificationStatus,
  UserProfile,
  UserRole,
  VehicleType,
} from '../types/delivery';

export type DashboardView = 'admin' | 'manager' | 'partner';

export interface PartnerRegistrationInput {
  fullName: string;
  email: string;
  password: string;
  phone: string;
  vehicleType: VehicleType;
  vehicleNumber: string;
  district: string;
  state: string;
  licenseNumber?: string;
}

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  partnerProfile: DeliveryPartner | null;
  partnerVerificationStatus: PartnerVerificationStatus | null;
  authReady: boolean;
  loadingAuth: boolean;
  authError: string | null;
  partnerRegistrationBanner: string | null;
  clearPartnerRegistrationBanner: () => void;
  activeDashboard: DashboardView;
  setActiveDashboard: (view: DashboardView) => void;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  registerDeliveryPartner: (input: PartnerRegistrationInput) => Promise<void>;
  refreshPartnerProfile: () => Promise<void>;
  signOut: () => Promise<void>;
  canAccessAdmin: boolean;
  canAccessManager: boolean;
  canAccessPartner: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function defaultDashboardForRole(role: UserRole): DashboardView {
  if (isAdminRole(role)) return 'admin';
  if (role === 'delivery_manager') return 'manager';
  if (isPartnerRole(role)) return 'partner';
  return 'partner';
}

function mapFirebaseAuthError(err: unknown): string | null {
  const code = (err as { code?: string })?.code;
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return null;
    case 'auth/unauthorized-domain':
      return `Domain "${host}" is not authorized in Firebase Authentication. Add it under Firebase Console → Authentication → Settings → Authorized domains (project: ${auth.app.options.projectId}).`;
    case 'auth/popup-blocked':
      return 'Google sign-in popup was blocked by your browser. Allow popups for this site and try again.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is disabled in Firebase Console. Enable it under Authentication → Sign-in method.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to "Sign In" to log in and complete or retry your delivery partner application without creating a duplicate account.';
    case 'auth/weak-password':
      return 'Please choose a password of at least 6 characters.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Please check your credentials and try again.';
    case 'auth/network-request-failed':
      return 'Network error during authentication. Check your connection and try again.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed.';
  }
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [partnerProfile, setPartnerProfile] = useState<DeliveryPartner | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loadingAuth, setLoadingAuth] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [partnerRegistrationBanner, setPartnerRegistrationBanner] = useState<string | null>(null);
  const [activeDashboard, setActiveDashboard] = useState<DashboardView>('partner');

  // Guard preventing onAuthStateChanged from racing to create a duplicate user doc
  // while registerDeliveryPartner is submitting the initial partner application.
  const registeringPartnerRef = useRef(false);

  const loadPartnerProfile = async (uid: string): Promise<DeliveryPartner | null> => {
    try {
      const pSnap = await getDoc(doc(db, 'deliveryPartners', uid));
      if (pSnap.exists()) {
        const data = { id: pSnap.id, ...(pSnap.data() as Omit<DeliveryPartner, 'id'>) };
        setPartnerProfile(data);
        return data;
      }
      setPartnerProfile(null);
      return null;
    } catch {
      setPartnerProfile(null);
      return null;
    }
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError(null);
      if (!nextUser) {
        setProfile(null);
        setPartnerProfile(null);
        setPartnerRegistrationBanner(null);
        setAuthReady(true);
        return;
      }

      // If partner registration is actively running, let it handle profile creation atomically
      // without racing to write role: 'customer'.
      if (registeringPartnerRef.current) {
        setAuthReady(true);
        return;
      }

      const userRef = doc(db, 'users', nextUser.uid);
      try {
        const snap = await getDoc(userRef);
        const isBootstrapAdmin =
          nextUser.emailVerified &&
          (nextUser.email || '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

        const loadedPartner = await loadPartnerProfile(nextUser.uid);

        if (snap.exists()) {
          const data = { uid: nextUser.uid, ...(snap.data() as Omit<UserProfile, 'uid'>) };
          if (isBootstrapAdmin && !isAdminRole(data.role)) {
            data.role = 'admin';
          }
          setProfile(data);
          setActiveDashboard(loadedPartner ? 'partner' : defaultDashboardForRole(data.role));
        } else {
          // Only verified bootstrapped admin email receives admin role;
          // everyone else defaults to customer (delivery partner access is governed
          // strictly by deliveryPartners/{uid}.verificationStatus === 'approved').
          const initialRole: UserRole = isBootstrapAdmin ? 'admin' : 'customer';
          const newProfile = {
            uid: nextUser.uid,
            email: nextUser.email || '',
            fullName: (nextUser.displayName || nextUser.email?.split('@')[0] || 'User').slice(0, 120),
            role: initialRole,
            status: 'active' as const,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          try {
            await setDoc(userRef, newProfile);
          } catch (writeErr) {
            console.warn('Non-fatal user profile bootstrap notice:', writeErr);
          }
          const created: UserProfile = {
            ...newProfile,
            createdAt: undefined,
            updatedAt: undefined,
          };
          setProfile(created);
          setActiveDashboard(loadedPartner ? 'partner' : defaultDashboardForRole(initialRole));
        }
      } catch (err) {
        console.error('Failed to sync user profile:', err);
        try {
          handleFirestoreError(err, OperationType.GET, `users/${nextUser.uid}`);
        } catch {
          // Keep user signed in with minimal fallback profile so they can retry partner submission
          const isBootstrapAdmin =
            nextUser.emailVerified &&
            (nextUser.email || '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
          const fallbackRole: UserRole = isBootstrapAdmin ? 'admin' : 'customer';
          setProfile({
            uid: nextUser.uid,
            email: nextUser.email || '',
            fullName: nextUser.displayName || nextUser.email?.split('@')[0] || 'User',
            role: fallbackRole,
            status: 'active',
          });
          setActiveDashboard(isBootstrapAdmin ? 'admin' : 'partner');
          setAuthError(
            'Unable to read your user role document from Firestore. Verify security rules on database ai-studio-f50a1f06-d37a-4df8-b60a-693e3c89fd7c.',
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
      setAuthError(mapFirebaseAuthError(err));
    } finally {
      setLoadingAuth(false);
    }
  };

  const signInWithEmail = async (email: string, password: string) => {
    setLoadingAuth(true);
    setAuthError(null);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      setAuthError(mapFirebaseAuthError(err));
      throw err;
    } finally {
      setLoadingAuth(false);
    }
  };

  const registerDeliveryPartner = async (input: PartnerRegistrationInput) => {
    setLoadingAuth(true);
    setAuthError(null);
    setPartnerRegistrationBanner(null);
    registeringPartnerRef.current = true;
    let authedUser: User | null = null;

    try {
      const cred = await createUserWithEmailAndPassword(auth, input.email.trim(), input.password);
      authedUser = cred.user;
      await updateProfile(cred.user, { displayName: input.fullName.trim().slice(0, 120) });

      // Persist partner application & role profile
      const createdPartner = await submitPartnerApplication({
        userId: cred.user.uid,
        email: input.email.trim(),
        fullName: input.fullName,
        phone: input.phone,
        vehicleType: input.vehicleType,
        vehicleNumber: input.vehicleNumber,
        district: input.district,
        state: input.state,
        licenseNumber: input.licenseNumber,
      });

      setPartnerProfile(createdPartner);
      setProfile({
        uid: cred.user.uid,
        email: input.email.trim().toLowerCase(),
        fullName: input.fullName.trim().slice(0, 120),
        phone: input.phone.trim().slice(0, 20),
        role: 'customer',
        status: 'active',
      });
      setPartnerRegistrationBanner(
        'Application submitted successfully. Please wait for administrator approval.',
      );
      setActiveDashboard('partner');
    } catch (err) {
      if (authedUser) {
        // Partial registration recovery: Firebase Auth succeeded, Firestore profile failed.
        // Keep the user signed in and route straight to the partner form so they can retry
        // without creating a duplicate Auth account!
        setProfile({
          uid: authedUser.uid,
          email: (authedUser.email || input.email).trim().toLowerCase(),
          fullName: input.fullName.trim().slice(0, 120),
          phone: input.phone.trim().slice(0, 20),
          role: 'customer',
          status: 'active',
        });
        setPartnerProfile(null);
        setActiveDashboard('partner');
        setAuthError(
          err instanceof Error
            ? `Your account was created, but saving your partner application failed (${err.message}). Please retry submitting the form below — do not create a second account.`
            : 'Your account was created, but saving your partner application failed. Retry submitting below.',
        );
      } else {
        setAuthError(mapFirebaseAuthError(err));
      }
      throw err;
    } finally {
      registeringPartnerRef.current = false;
      setLoadingAuth(false);
    }
  };

  const refreshPartnerProfile = async () => {
    if (user?.uid) await loadPartnerProfile(user.uid);
  };

  const signOut = async () => {
    setLoadingAuth(true);
    try {
      await firebaseSignOut(auth);
      setProfile(null);
      setPartnerProfile(null);
      setPartnerRegistrationBanner(null);
    } finally {
      setLoadingAuth(false);
    }
  };

  const role = profile?.role || 'customer';
  const canAccessAdmin = isAdminRole(role);
  const canAccessManager = isManagerRole(role);
  // Allow any signed-in user to open the Partner tab so partially registered users
  // can sign in and retry creating their deliveryPartners/{uid} application.
  const canAccessPartner = true;
  const partnerVerificationStatus = partnerProfile?.verificationStatus ?? null;

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        partnerProfile,
        partnerVerificationStatus,
        authReady,
        loadingAuth,
        authError,
        partnerRegistrationBanner,
        clearPartnerRegistrationBanner: () => setPartnerRegistrationBanner(null),
        activeDashboard,
        setActiveDashboard,
        signInWithGoogle,
        signInWithEmail,
        registerDeliveryPartner,
        refreshPartnerProfile,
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
