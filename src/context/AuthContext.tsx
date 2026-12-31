import {
  createContext,
  useContext,
  useEffect,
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

export type DashboardView = 'admin' | 'manager' | 'partner' | 'tracking';

export interface PartnerRegistrationInput {
  fullName: string;
  email: string;
  password: string;
  phone: string;
  vehicleType: VehicleType;
  vehicleNumber: string;
  serviceArea: string;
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
  return 'tracking';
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
      return 'An account with this email already exists. Sign in instead and submit your delivery partner profile.';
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
  const [activeDashboard, setActiveDashboard] = useState<DashboardView>('tracking');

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
        setAuthReady(true);
        return;
      }

      const userRef = doc(db, 'users', nextUser.uid);
      try {
        const snap = await getDoc(userRef);
        const isBootstrapAdmin =
          nextUser.emailVerified &&
          (nextUser.email || '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

        if (snap.exists()) {
          const data = { uid: nextUser.uid, ...(snap.data() as Omit<UserProfile, 'uid'>) };
          if (isBootstrapAdmin && !isAdminRole(data.role)) {
            data.role = 'admin';
          }
          setProfile(data);
          setActiveDashboard(defaultDashboardForRole(data.role));
          await loadPartnerProfile(nextUser.uid);
        } else {
          // Safe default: only verified bootstrapped admin email receives admin role;
          // all other new sign-ins default to `customer` until they register as a delivery partner
          // or are granted a role by an authorized administrator.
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
          await setDoc(userRef, newProfile);
          const created: UserProfile = {
            ...newProfile,
            createdAt: undefined,
            updatedAt: undefined,
          };
          setProfile(created);
          setActiveDashboard(defaultDashboardForRole(initialRole));
          await loadPartnerProfile(nextUser.uid);
        }
      } catch (err) {
        console.error('Failed to sync user profile:', err);
        try {
          handleFirestoreError(err, OperationType.WRITE, `users/${nextUser.uid}`);
        } catch (wrapped) {
          setAuthError(
            wrapped instanceof Error
              ? `Unable to load account role profile: ${wrapped.message}`
              : 'Unable to load account role profile. Verify Firestore security rules for the shared AgriMart database.',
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
    try {
      const cred = await createUserWithEmailAndPassword(auth, input.email.trim(), input.password);
      await updateProfile(cred.user, { displayName: input.fullName.trim().slice(0, 120) });
      const createdPartner = await submitPartnerApplication({
        userId: cred.user.uid,
        email: input.email.trim(),
        fullName: input.fullName,
        phone: input.phone,
        vehicleType: input.vehicleType,
        vehicleNumber: input.vehicleNumber,
        serviceArea: input.serviceArea,
        licenseNumber: input.licenseNumber,
      });
      setPartnerProfile(createdPartner);
      setProfile({
        uid: cred.user.uid,
        email: input.email.trim(),
        fullName: input.fullName.trim().slice(0, 120),
        phone: input.phone.trim().slice(0, 24),
        role: 'delivery',
        status: 'active',
      });
      setActiveDashboard('partner');
    } catch (err) {
      const msg = mapFirebaseAuthError(err);
      setAuthError(msg);
      throw err;
    } finally {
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
    } finally {
      setLoadingAuth(false);
    }
  };

  const role = profile?.role || 'customer';
  const canAccessAdmin = isAdminRole(role);
  const canAccessManager = isManagerRole(role);
  const canAccessPartner = canAccessAdmin || isPartnerRole(role) || Boolean(partnerProfile);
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
