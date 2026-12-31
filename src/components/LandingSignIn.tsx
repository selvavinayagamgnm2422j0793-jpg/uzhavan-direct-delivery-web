import { useState, type FormEvent } from 'react';
import { ArrowRight, MapPin, ShieldCheck, Truck, UserPlus } from 'lucide-react';
import { Button, Input, Select } from './ui/Button';
import { getStatusLabel } from '../lib/utils';
import { AGRIMART_URL } from '../lib/firebase';
import type { PartnerRegistrationInput } from '../context/AuthContext';
import type { VehicleType } from '../types/delivery';

interface TrackingLookupResult {
  orderId: string;
  orderNumber: string;
  status: string;
  etaMinutes: number;
  zoneName: string;
  partnerName: string | null;
  partnerVehicle: string | null;
}

type AuthPanelMode = 'signin' | 'partner_register';

export function LandingSignIn({
  onSignIn,
  onEmailSignIn,
  onRegisterPartner,
  loading,
  error,
}: {
  onSignIn: () => Promise<void>;
  onEmailSignIn: (email: string, password: string) => Promise<void>;
  onRegisterPartner: (input: PartnerRegistrationInput) => Promise<void>;
  loading: boolean;
  error: string | null;
}) {
  const [heroError, setHeroError] = useState(false);
  const [authMode, setAuthMode] = useState<AuthPanelMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const [partnerForm, setPartnerForm] = useState<PartnerRegistrationInput>({
    fullName: '',
    email: '',
    password: '',
    phone: '',
    vehicleType: 'bike',
    vehicleNumber: '',
    district: '',
    state: 'Tamil Nadu',
    licenseNumber: '',
  });

  const [lookupId, setLookupId] = useState('');
  const [tracking, setTracking] = useState<TrackingLookupResult | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

  const handleEmailSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!email.trim() || !password) {
      setLocalError('Enter your email and password.');
      return;
    }
    try {
      await onEmailSignIn(email, password);
    } catch {
      // Error surfaced via authError prop
    }
  };

  const handlePartnerRegister = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (
      !partnerForm.fullName.trim() ||
      !partnerForm.email.trim() ||
      partnerForm.password.length < 6 ||
      !partnerForm.phone.trim() ||
      !partnerForm.vehicleNumber.trim() ||
      !partnerForm.district.trim() ||
      !partnerForm.state.trim()
    ) {
      setLocalError('Complete all required partner fields (password min. 6 characters).');
      return;
    }
    try {
      await onRegisterPartner(partnerForm);
    } catch {
      // Error surfaced via authError prop
    }
  };

  const handleLookup = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = lookupId.trim();
    if (!trimmed) return;
    setLookingUp(true);
    setLookupError(null);
    setTracking(null);
    try {
      const res = await fetch(`/api/tracking/${encodeURIComponent(trimmed)}`);
      if (!res.ok) {
        setLookupError('Order not yet dispatched or ID not found. Sign in to view live order status.');
        return;
      }
      const data = (await res.json()) as { tracking: TrackingLookupResult };
      setTracking(data.tracking);
    } catch {
      setLookupError('Unable to reach the tracking service right now.');
    } finally {
      setLookingUp(false);
    }
  };

  const displayedError = localError || error;

  return (
    <div className="min-h-screen bg-[#F6F7F6] text-[#111816] flex flex-col">
      <header className="w-full border-b border-[#E0E5E2] bg-white">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-8 px-6 py-4">
          <a href="#top" className="text-lg font-semibold tracking-tight text-[#111816] whitespace-nowrap shrink-0">
            Uzhavan Direct Delivery
          </a>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#52605B]">
            <a href="#operations" className="hover:text-[#111816] transition-colors whitespace-nowrap shrink-0">
              Operations
            </a>
            <a href="#tracking" className="hover:text-[#111816] transition-colors whitespace-nowrap shrink-0">
              Track Order
            </a>
            <a
              href={AGRIMART_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-[#111816] transition-colors whitespace-nowrap shrink-0"
            >
              AgriMart Storefront
            </a>
          </nav>
          <div className="shrink-0">
            <Button onClick={onSignIn} disabled={loading} size="sm">
              {loading ? 'Signing in…' : 'Sign in with Google'}
            </Button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        <section className="mx-auto max-w-[1280px] px-6 py-10 lg:py-14">
          <div className="grid gap-10 lg:grid-cols-12 items-start">
            <div className="lg:col-span-5 space-y-6">
              <div>
                <p className="text-xs font-medium text-[#1B5E3F]">
                  Integrated Delivery Platform · AgriMart
                </p>
                <h1 className="mt-3 text-3xl lg:text-4xl font-semibold tracking-tight text-[#111816] leading-[1.12]">
                  Farm-to-doorstep dispatch built for fresh produce.
                </h1>
                <p className="mt-4 text-sm text-[#52605B] leading-relaxed max-w-[48ch]">
                  Connected directly to AgriMart&apos;s live order database. Manage approved delivery partners,
                  assign farmer shipments, and synchronize real-time delivery status updates.
                </p>
              </div>

              <div className="rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-4">
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#EEF1EF] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('signin');
                      setLocalError(null);
                    }}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      authMode === 'signin'
                        ? 'bg-white text-[#111816] shadow-xs'
                        : 'text-[#52605B] hover:text-[#111816]'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('partner_register');
                      setLocalError(null);
                    }}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      authMode === 'partner_register'
                        ? 'bg-white text-[#111816] shadow-xs'
                        : 'text-[#52605B] hover:text-[#111816]'
                    }`}
                  >
                    Register Partner
                  </button>
                </div>

                {authMode === 'signin' ? (
                  <div className="space-y-3">
                    <Button onClick={onSignIn} disabled={loading} className="w-full">
                      {loading ? 'Signing in…' : 'Continue with Google'}
                      <ArrowRight className="h-4 w-4" />
                    </Button>

                    <div className="relative py-1">
                      <div className="border-t border-[#E0E5E2]" />
                      <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-white px-2 text-[11px] text-[#7A8782]">
                        or email login
                      </span>
                    </div>

                    <form onSubmit={handleEmailSignIn} className="space-y-2.5">
                      <Input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Email address"
                        autoComplete="email"
                        required
                      />
                      <Input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Password"
                        autoComplete="current-password"
                        required
                      />
                      <Button type="submit" variant="secondary" className="w-full" disabled={loading}>
                        Sign In with Email
                      </Button>
                    </form>
                  </div>
                ) : (
                  <form onSubmit={handlePartnerRegister} className="space-y-2.5">
                    <p className="text-[11px] text-[#52605B]">
                      New delivery partners require administrator approval before accepting shipments.
                    </p>
                    <Input
                      value={partnerForm.fullName}
                      onChange={(e) => setPartnerForm({ ...partnerForm, fullName: e.target.value })}
                      placeholder="Full name"
                      required
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        type="email"
                        value={partnerForm.email}
                        onChange={(e) => setPartnerForm({ ...partnerForm, email: e.target.value })}
                        placeholder="Email address"
                        required
                      />
                      <Input
                        value={partnerForm.phone}
                        onChange={(e) => setPartnerForm({ ...partnerForm, phone: e.target.value })}
                        placeholder="Phone number"
                        required
                      />
                    </div>
                    <Input
                      type="password"
                      value={partnerForm.password}
                      onChange={(e) => setPartnerForm({ ...partnerForm, password: e.target.value })}
                      placeholder="Password (min. 6 characters)"
                      minLength={6}
                      required
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <Select
                        value={partnerForm.vehicleType}
                        onChange={(e) =>
                          setPartnerForm({ ...partnerForm, vehicleType: e.target.value as VehicleType })
                        }
                      >
                        <option value="bike">Bike / Two-Wheeler</option>
                        <option value="ev_scooter">EV Scooter</option>
                        <option value="ev_van">EV Cargo Van</option>
                        <option value="van">Delivery Van</option>
                        <option value="mini_truck">Mini Truck</option>
                        <option value="cold_van">Cold-Chain Van</option>
                      </Select>
                      <Input
                        value={partnerForm.vehicleNumber}
                        onChange={(e) => setPartnerForm({ ...partnerForm, vehicleNumber: e.target.value })}
                        placeholder="Vehicle number"
                        required
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        value={partnerForm.district}
                        onChange={(e) => setPartnerForm({ ...partnerForm, district: e.target.value })}
                        placeholder="District (required)"
                        required
                      />
                      <Input
                        value={partnerForm.state}
                        onChange={(e) => setPartnerForm({ ...partnerForm, state: e.target.value })}
                        placeholder="State (required)"
                        required
                      />
                    </div>
                    <Input
                      value={partnerForm.licenseNumber || ''}
                      onChange={(e) => setPartnerForm({ ...partnerForm, licenseNumber: e.target.value })}
                      placeholder="Driving license number (optional)"
                    />
                    <Button type="submit" className="w-full" disabled={loading}>
                      <UserPlus className="h-4 w-4" />
                      {loading ? 'Submitting…' : 'Submit Partner Application'}
                    </Button>
                  </form>
                )}

                {displayedError && <p className="text-xs text-red-700 leading-relaxed">{displayedError}</p>}
              </div>

              <div className="border-t border-[#E0E5E2] pt-4 grid grid-cols-3 gap-4 text-xs">
                <div>
                  <p className="font-mono font-semibold text-[#111816] tabular-nums">Real-Time</p>
                  <p className="mt-0.5 text-[#52605B]">Firestore listeners</p>
                </div>
                <div>
                  <p className="font-mono font-semibold text-[#111816] tabular-nums">Atomic Tx</p>
                  <p className="mt-0.5 text-[#52605B]">Zero double-claims</p>
                </div>
                <div>
                  <p className="font-mono font-semibold text-[#111816] tabular-nums">Approved</p>
                  <p className="mt-0.5 text-[#52605B]">Verified partners only</p>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7 overflow-hidden rounded-xl border border-[#E0E5E2] bg-[#E8ECE9] min-h-[340px] lg:min-h-[520px]">
              {!heroError ? (
                <img
                  src="/src/assets/images/hero_farm_dispatch_1797739182926.jpg"
                  alt="Uzhavan Direct organic farm produce loaded into an electric delivery van at a morning dispatch hub"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroError(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="h-full w-full flex flex-col items-center justify-center p-8 text-center">
                  <Truck className="h-10 w-10 text-[#1B5E3F]" />
                  <p className="mt-3 text-sm font-medium text-[#111816]">Uzhavan Direct Delivery Operations</p>
                </div>
              )}
            </div>
          </div>
        </section>

        <section id="operations" className="border-t border-[#E0E5E2] bg-white">
          <div className="mx-auto max-w-[1280px] px-6 py-12 grid gap-8 md:grid-cols-3">
            <div>
              <h2 className="text-base font-semibold text-[#111816]">01. Admin Command</h2>
              <p className="mt-2 text-sm text-[#52605B] leading-relaxed">
                Approve registered delivery partners, reconcile confirmed AgriMart shipments, assign orders,
                and monitor genuine delivery metrics and audit logs.
              </p>
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#111816]">02. Manager Dispatch</h2>
              <p className="mt-2 text-sm text-[#52605B] leading-relaxed">
                Triage payment-eligible farmer shipments, assign verified partners atomically, and review
                live delivery stage transitions.
              </p>
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#111816]">03. Partner Field View</h2>
              <p className="mt-2 text-sm text-[#52605B] leading-relaxed">
                Accept available shipments without race conditions, confirm farmer pickup, update out-for-delivery
                status, and verify 6-digit OTPs on handover.
              </p>
            </div>
          </div>
        </section>

        <section id="tracking" className="border-t border-[#E0E5E2] bg-[#F6F7F6]">
          <div className="mx-auto max-w-[1280px] px-6 py-12 flex flex-col md:flex-row md:items-start md:justify-between gap-8">
            <div className="max-w-md">
              <div className="flex items-center gap-2 text-xs font-medium text-[#1B5E3F]">
                <MapPin className="h-3.5 w-3.5" />
                <span>Customer Tracking</span>
              </div>
              <h2 className="mt-2 text-xl font-semibold text-[#111816]">Track an active delivery</h2>
              <p className="mt-2 text-sm text-[#52605B]">
                Enter an AgriMart order ID or order number to check the latest synced delivery status.
              </p>
            </div>

            <div className="w-full max-w-md">
              <form onSubmit={handleLookup} className="flex items-center gap-2">
                <Input
                  value={lookupId}
                  onChange={(e) => setLookupId(e.target.value)}
                  placeholder="Enter order ID or order number"
                />
                <Button type="submit" variant="secondary" disabled={lookingUp}>
                  {lookingUp ? 'Checking…' : 'Track'}
                </Button>
              </form>
              {lookupError && <p className="mt-3 text-xs text-[#52605B]">{lookupError}</p>}
              {tracking && (
                <div className="mt-4 rounded-xl border border-[#E0E5E2] bg-white p-4 text-sm">
                  <div className="flex items-baseline justify-between">
                    <span className="font-mono font-semibold text-[#111816]">{tracking.orderNumber}</span>
                    <span className="text-xs font-medium text-[#1B5E3F]">
                      {getStatusLabel(tracking.status)}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-[#52605B]">{tracking.zoneName}</p>
                  {tracking.partnerName && (
                    <p className="mt-1 text-xs text-[#52605B]">Partner: {tracking.partnerName}</p>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E0E5E2] bg-white">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-6 py-4 text-xs text-[#52605B]">
          <span>Uzhavan Direct Delivery Management</span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[#1B5E3F]" />
            Shared Firebase Auth &amp; Cloud Firestore with AgriMart
          </span>
        </div>
      </footer>
    </div>
  );
}
