import { useEffect, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  Compass,
  LayoutDashboard,
  LogOut,
  Menu,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FirebaseProvider, useAuth, type DashboardView } from './context/AuthContext';
import { db, handleFirestoreError, OperationType } from './lib/firebase';
import { ROLE_LABELS } from './lib/utils';
import { LandingSignIn } from './components/LandingSignIn';
import { AdminDashboard } from './components/dashboards/AdminDashboard';
import { ManagerDashboard } from './components/dashboards/ManagerDashboard';
import { PartnerDashboard } from './components/dashboards/PartnerDashboard';
import { CustomerTrackingView } from './components/CustomerTrackingView';
import type {
  DeliveryAuditLog,
  DeliveryJob,
  DeliveryLocation,
  DeliveryNotification,
  DeliveryPartner,
  DeliveryStatusHistory,
  DeliveryZone,
  UserProfile,
} from './types/delivery';

function WorkspaceShell() {
  const {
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
  } = useAuth();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [adminAvatarError, setAdminAvatarError] = useState(false);
  const [zones, setZones] = useState<DeliveryZone[]>([]);
  const [jobs, setJobs] = useState<DeliveryJob[]>([]);
  const [partners, setPartners] = useState<DeliveryPartner[]>([]);
  const [locations, setLocations] = useState<DeliveryLocation[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [history, setHistory] = useState<DeliveryStatusHistory[]>([]);
  const [notifications, setNotifications] = useState<DeliveryNotification[]>([]);
  const [auditLogs, setAuditLogs] = useState<DeliveryAuditLog[]>([]);

  const uid = user?.uid || '';
  const role = profile?.role || 'customer';

  // Scoped, bounded real-time Firestore listeners (strictly gated on authReady && uid)
  useEffect(() => {
    if (!authReady || !uid || !profile) return;
    const unsubs: Array<() => void> = [];

    // Delivery zones (all signed-in users may read zones)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'deliveryZones'), limit(50)),
        (snap) => setZones(snap.docs.map((d) => d.data() as DeliveryZone)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'deliveryZones'),
      ),
    );

    // Jobs query strictly scoped to role to satisfy Firestore Security Rules
    const jobsQuery =
      role === 'super_admin' || role === 'delivery_admin' || role === 'delivery_manager'
        ? query(collection(db, 'deliveryJobs'), limit(100))
        : role === 'delivery_partner'
          ? query(collection(db, 'deliveryJobs'), where('assignedPartnerId', '==', uid), limit(50))
          : query(collection(db, 'deliveryJobs'), where('dropoffCustomerId', '==', uid), limit(50));

    unsubs.push(
      onSnapshot(
        jobsQuery,
        (snap) => setJobs(snap.docs.map((d) => d.data() as DeliveryJob)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'deliveryJobs'),
      ),
    );

    // Live locations
    const locQuery =
      role === 'super_admin' || role === 'delivery_admin' || role === 'delivery_manager'
        ? query(collection(db, 'deliveryLocations'), limit(50))
        : query(collection(db, 'deliveryLocations'), where('partnerId', '==', uid), limit(10));

    unsubs.push(
      onSnapshot(
        locQuery,
        (snap) => setLocations(snap.docs.map((d) => d.data() as DeliveryLocation)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'deliveryLocations'),
      ),
    );

    if (role === 'super_admin' || role === 'delivery_admin' || role === 'delivery_manager') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveryPartners'), limit(100)),
          (snap) => setPartners(snap.docs.map((d) => d.data() as DeliveryPartner)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'deliveryPartners'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveryStatusHistory'), limit(60)),
          (snap) => setHistory(snap.docs.map((d) => ({ id: d.id, ...(d.data() as DeliveryStatusHistory) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'deliveryStatusHistory'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(100)),
          (snap) => setUsers(snap.docs.map((d) => d.data() as UserProfile)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'users'),
        ),
      );
    }

    if (role === 'super_admin' || role === 'delivery_admin') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveryNotifications'), limit(50)),
          (snap) => setNotifications(snap.docs.map((d) => ({ id: d.id, ...(d.data() as DeliveryNotification) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'deliveryNotifications'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveryAuditLogs'), limit(50)),
          (snap) => setAuditLogs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as DeliveryAuditLog) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'deliveryAuditLogs'),
        ),
      );
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [authReady, uid, role, profile]);

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F6] text-sm text-[#52605B]">
        Initializing Uzhavan Direct Delivery…
      </div>
    );
  }

  if (!user || !profile) {
    return <LandingSignIn onSignIn={signInWithGoogle} loading={loadingAuth} error={authError} />;
  }

  const navItems: Array<{ id: DashboardView; label: string; icon: typeof LayoutDashboard; show: boolean }> = [
    { id: 'admin', label: 'Admin Command', icon: ShieldCheck, show: canAccessAdmin },
    { id: 'manager', label: 'Manager Dispatch', icon: LayoutDashboard, show: canAccessManager },
    { id: 'partner', label: 'Partner Field', icon: Truck, show: canAccessPartner },
    { id: 'tracking', label: 'Customer Tracking', icon: Compass, show: true },
  ];

  const activeTitle = navItems.find((item) => item.id === activeDashboard)?.label || 'Operations';

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-white border-r border-[#E0E5E2] p-4">
      <div>
        <div className="px-2 py-2 border-b border-[#EEF1EF] pb-4">
          <p className="text-base font-semibold tracking-tight text-[#111816]">Uzhavan Direct</p>
          <p className="text-xs text-[#52605B]">Delivery Operations</p>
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
                alt={profile.displayName}
                referrerPolicy="no-referrer"
                onError={() => setAdminAvatarError(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-[#1B5E3F]">
                {profile.displayName.slice(0, 1).toUpperCase()}
              </div>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#111816] truncate">{profile.displayName}</p>
            <p className="text-[11px] text-[#52605B] truncate">{ROLE_LABELS[profile.role]}</p>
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
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-[248px] shrink-0 fixed inset-y-0 left-0 z-30">
        {sidebarContent}
      </aside>

      {/* Mobile drawer */}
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
            href="https://uzhavan-direct-psi.vercel.app/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-[#1B5E3F] hover:underline whitespace-nowrap shrink-0"
          >
            Open Storefront
          </a>
        </header>

        <main className="flex-1 p-5 lg:p-8 max-w-[1360px] w-full mx-auto">
          {activeDashboard === 'admin' && canAccessAdmin && (
            <AdminDashboard
              actor={profile}
              jobs={jobs}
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
              jobs={jobs}
              partners={partners}
              zones={zones}
              locations={locations}
              history={history}
            />
          )}
          {activeDashboard === 'partner' && canAccessPartner && (
            <PartnerDashboard
              actor={profile}
              jobs={jobs}
              partners={partners}
              zones={zones}
              locations={locations}
              isAdminPreview={canAccessAdmin}
            />
          )}
          {activeDashboard === 'tracking' && (
            <CustomerTrackingView jobs={jobs} zones={zones} locations={locations} />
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
