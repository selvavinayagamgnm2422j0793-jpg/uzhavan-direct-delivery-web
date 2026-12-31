import { useEffect, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  LayoutDashboard,
  LogOut,
  Menu,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FirebaseProvider, useAuth, type DashboardView } from './context/AuthContext';
import { AGRIMART_URL, db } from './lib/firebase';
import { getUserDisplayName, isAdminRole, isManagerRole, ROLE_LABELS } from './lib/utils';
import { LandingSignIn } from './components/LandingSignIn';
import { AdminDashboard } from './components/dashboards/AdminDashboard';
import { ManagerDashboard } from './components/dashboards/ManagerDashboard';
import { PartnerDashboard } from './components/dashboards/PartnerDashboard';
import type {
  AppNotification,
  AuditLog,
  DeliveryConfirmation,
  DeliveryLocation,
  DeliveryPartner,
  DeliveryRequest,
  DeliveryZone,
  TrackingEvent,
  UserProfile,
} from './types/delivery';

function WorkspaceShell() {
  const {
    user,
    profile,
    partnerProfile,
    authReady,
    loadingAuth,
    authError,
    partnerRegistrationBanner,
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
  } = useAuth();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [adminAvatarError, setAdminAvatarError] = useState(false);
  const [listenerNotice, setListenerNotice] = useState<string | null>(null);

  const [zones, setZones] = useState<DeliveryZone[]>([]);
  const [requests, setRequests] = useState<DeliveryRequest[]>([]);
  const [confirmations, setConfirmations] = useState<Record<string, DeliveryConfirmation>>({});
  const [partners, setPartners] = useState<DeliveryPartner[]>([]);
  const [locations, setLocations] = useState<DeliveryLocation[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [trackingEvents, setTrackingEvents] = useState<TrackingEvent[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  const uid = user?.uid || '';
  const role = profile?.role || 'customer';
  const partnerApproved = partnerProfile?.verificationStatus === 'approved';

  useEffect(() => {
    if (!authReady || !uid || !profile) return;
    setListenerNotice(null);
    const unsubs: Array<() => void> = [];

    const warn = (label: string) => (err: unknown) => {
      console.warn(`Firestore listener notice (${label}):`, err);
      if (label === 'deliveryRequests' || label === 'deliveryPartners') {
        setListenerNotice(
          `Firestore access denied on "${label}". Merge and deploy the updated firestore.rules from the Admin Integration tab onto database ai-studio-f50a1f06-d37a-4df8-b60a-693e3c89fd7c.`,
        );
      }
    };

    // Real-time AgriMart deliveryRequests (role-scoped, bounded)
    if (isManagerRole(role)) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveryRequests'), limit(150)),
          (snap) =>
            setRequests(
              snap.docs
                .map((d) => ({ id: d.id, ...(d.data() as Omit<DeliveryRequest, 'id'>) }))
                .sort((a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0)),
            ),
          warn('deliveryRequests'),
        ),
      );
    } else if (partnerApproved) {
      // Approved partner reads open pending requests + assigned requests
      const mergeMaps = new Map<string, DeliveryRequest>();
      const pushMerged = () => {
        setRequests(
          Array.from(mergeMaps.values()).sort(
            (a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0),
          ),
        );
      };
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveryRequests'), where('status', '==', 'pending'), limit(50)),
          (snap) => {
            snap.docChanges().forEach((change) => {
              if (change.type === 'removed') mergeMaps.delete(change.doc.id);
              else mergeMaps.set(change.doc.id, { id: change.doc.id, ...(change.doc.data() as Omit<DeliveryRequest, 'id'>) });
            });
            pushMerged();
          },
          warn('deliveryRequests'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveryRequests'), where('assignedPartnerId', '==', uid), limit(50)),
          (snap) => {
            snap.docChanges().forEach((change) => {
              if (change.type === 'removed') {
                const existing = mergeMaps.get(change.doc.id);
                if (existing?.assignedPartnerId === uid) mergeMaps.delete(change.doc.id);
              } else {
                mergeMaps.set(change.doc.id, { id: change.doc.id, ...(change.doc.data() as Omit<DeliveryRequest, 'id'>) });
              }
            });
            pushMerged();
          },
          warn('deliveryRequests'),
        ),
      );
    } else {
      setRequests([]);
    }

    // Tracking events (operations only — customer tracking stays in AgriMart)
    if (isManagerRole(role) || partnerApproved) {
      const trackingQuery = isManagerRole(role)
        ? query(collection(db, 'trackingEvents'), limit(100))
        : query(collection(db, 'trackingEvents'), where('assignedPartnerId', '==', uid), limit(50));

      unsubs.push(
        onSnapshot(
          trackingQuery,
          (snap) =>
            setTrackingEvents(
              snap.docs
                .map((d) => ({ id: d.id, ...(d.data() as Omit<TrackingEvent, 'id'>) }))
                .sort((a, b) => (b.timestamp?.seconds || 0) - (a.timestamp?.seconds || 0)),
            ),
          warn('trackingEvents'),
        ),
      );
    } else {
      setTrackingEvents([]);
    }

    // Real-time customer delivery confirmations (free Firestore workflow replacing OTP)
    if (isManagerRole(role) || partnerApproved) {
      const confirmQuery = isManagerRole(role)
        ? query(collection(db, 'deliveryConfirmations'), limit(150))
        : query(collection(db, 'deliveryConfirmations'), where('partnerId', '==', uid), limit(50));

      unsubs.push(
        onSnapshot(
          confirmQuery,
          (snap) => {
            const next: Record<string, DeliveryConfirmation> = {};
            snap.docs.forEach((d) => {
              next[d.id] = { id: d.id, ...(d.data() as Omit<DeliveryConfirmation, 'id'>) };
            });
            setConfirmations(next);
          },
          (err) => {
            console.warn('Firestore listener notice (deliveryConfirmations):', err);
          },
        ),
      );
    } else {
      setConfirmations({});
    }

    // Notifications scoped to signed-in user
    unsubs.push(
      onSnapshot(
        query(collection(db, 'notifications'), where('userId', '==', uid), limit(50)),
        (snap) =>
          setNotifications(
            snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<AppNotification, 'id'>) }))
              .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)),
          ),
        warn('notifications'),
      ),
    );

    // Admin/Manager listeners
    if (isManagerRole(role)) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveryPartners'), limit(150)),
          (snap) =>
            setPartners(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<DeliveryPartner, 'id'>),
                userId: (d.data() as DeliveryPartner).userId || d.id,
              })),
            ),
          warn('deliveryPartners'),
        ),
      );
    }

    if (isAdminRole(role)) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(150)),
          (snap) =>
            setUsers(
              snap.docs.map((d) => ({
                uid: d.id,
                ...(d.data() as Omit<UserProfile, 'uid'>),
              })),
            ),
          warn('users'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'auditLogs'), limit(80)),
          (snap) =>
            setAuditLogs(
              snap.docs
                .map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }))
                .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)),
            ),
          warn('auditLogs'),
        ),
      );
    }

    // Optional delivery-only extension collections (non-blocking if rules not yet added)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'deliveryZones'), limit(50)),
        (snap) => setZones(snap.docs.map((d) => d.data() as DeliveryZone)),
        () => {},
      ),
    );
    const locQuery = isManagerRole(role)
      ? query(collection(db, 'deliveryLocations'), limit(50))
      : query(collection(db, 'deliveryLocations'), where('partnerId', '==', uid), limit(10));
    unsubs.push(
      onSnapshot(
        locQuery,
        (snap) => setLocations(snap.docs.map((d) => d.data() as DeliveryLocation)),
        () => {},
      ),
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [authReady, uid, role, profile, partnerApproved]);

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F6] text-sm text-[#52605B]">
        Connecting to AgriMart Delivery…
      </div>
    );
  }

  if (!user || !profile) {
    return (
      <LandingSignIn
        onSignIn={signInWithGoogle}
        onEmailSignIn={signInWithEmail}
        onRegisterPartner={registerDeliveryPartner}
        loading={loadingAuth}
        error={authError}
      />
    );
  }

  const displayName = getUserDisplayName(profile);

  const navItems: Array<{ id: DashboardView; label: string; icon: typeof LayoutDashboard; show: boolean }> = [
    { id: 'admin', label: 'Admin Command', icon: ShieldCheck, show: canAccessAdmin },
    { id: 'manager', label: 'Manager Dispatch', icon: LayoutDashboard, show: canAccessManager },
    { id: 'partner', label: partnerProfile || canAccessAdmin ? 'Partner Field' : 'Apply as Partner', icon: Truck, show: canAccessPartner },
  ];

  const activeTitle = navItems.find((item) => item.id === activeDashboard)?.label || 'Operations';

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-white border-r border-[#E0E5E2] p-4">
      <div>
        <div className="px-2 py-2 border-b border-[#EEF1EF] pb-4">
          <p className="text-base font-semibold tracking-tight text-[#111816]">Uzhavan Direct</p>
          <p className="text-xs text-[#52605B]">AgriMart Delivery Ops</p>
        </div>

        <nav className="mt-5 space-y-1">
          {navItems
            .filter((item) => item.show)
            .map((item) => {
              const Icon = item.icon;
              const active = activeDashboard === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveDashboard(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#EAF3EE] text-[#1B5E3F]'
                      : 'text-[#52605B] hover:bg-[#F6F7F6] hover:text-[#111816]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
        </nav>
      </div>

      <div className="border-t border-[#EEF1EF] pt-4 space-y-3">
        <div className="flex items-center gap-2.5 px-2">
          <div className="h-8 w-8 overflow-hidden rounded-full border border-[#E0E5E2] bg-[#EAF3EE] shrink-0">
            {!adminAvatarError ? (
              <img
                src="/src/assets/images/avatar_admin_1797739183544.jpg"
                alt={displayName}
                referrerPolicy="no-referrer"
                onError={() => setAdminAvatarError(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-[#1B5E3F]">
                {displayName.slice(0, 1).toUpperCase()}
              </div>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#111816] truncate">{displayName}</p>
            <p className="text-[11px] text-[#52605B] truncate">{ROLE_LABELS[profile.role] || profile.role}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={signOut}
          className="w-full flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-[#52605B] hover:bg-[#F6F7F6] hover:text-[#111816] transition-colors cursor-pointer"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F6F7F6] flex">
      <aside className="hidden lg:block w-[248px] shrink-0 fixed inset-y-0 left-0 z-30">
        {sidebarContent}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[248px] h-full">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMobileNavOpen(false)}
            className="flex-1 bg-black/25"
          />
        </div>
      )}

      <div className="flex-1 lg:pl-[248px] flex flex-col min-w-0">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-4 border-b border-[#E0E5E2] bg-white px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(!mobileNavOpen)}
              className="lg:hidden inline-flex items-center justify-center rounded-lg border border-[#E0E5E2] p-1.5 text-[#111816]"
              aria-label="Toggle navigation"
            >
              {mobileNavOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
            <p className="text-sm text-[#52605B] truncate">
              Operations <span className="mx-1.5 text-[#9AA6A1]">/</span>{' '}
              <span className="font-medium text-[#111816]">{activeTitle}</span>
            </p>
          </div>
          <a
            href={AGRIMART_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-[#1B5E3F] hover:underline whitespace-nowrap shrink-0"
          >
            Open AgriMart
          </a>
        </header>

        <main className="flex-1 p-5 lg:p-8 max-w-[1440px] w-full mx-auto space-y-4">
          {listenerNotice && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
              {listenerNotice}
            </div>
          )}

          {activeDashboard === 'admin' && canAccessAdmin && (
            <AdminDashboard
              actor={profile}
              requests={requests}
              partners={partners}
              zones={zones}
              locations={locations}
              users={users}
              notifications={notifications}
              auditLogs={auditLogs}
            />
          )}
          {activeDashboard === 'manager' && canAccessManager && (
            <ManagerDashboard
              actor={profile}
              requests={requests}
              partners={partners}
              zones={zones}
              locations={locations}
              trackingEvents={trackingEvents}
            />
          )}
          {activeDashboard === 'partner' && canAccessPartner && (
            <PartnerDashboard
              actor={profile}
              partnerProfile={partnerProfile}
              requests={requests}
              confirmations={confirmations}
              zones={zones}
              locations={locations}
              isAdminPreview={canAccessAdmin}
              initialBanner={partnerRegistrationBanner}
              initialError={authError}
              onPartnerProfileUpdated={refreshPartnerProfile}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  useEffect(() => {
    const handler = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handler);
    return () => window.removeEventListener('gmp-quota-exceeded', handler);
  }, []);

  return (
    <ErrorBoundary>
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}
      <FirebaseProvider>
        <WorkspaceShell />
      </FirebaseProvider>
    </ErrorBoundary>
  );
}
