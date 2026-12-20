import { useState, type FormEvent } from 'react';
import { ArrowRight, MapPin, ShieldCheck, Truck } from 'lucide-react';
import { Button, Input } from './ui/Button';
import { JOB_STATUS_LABELS } from '../lib/utils';
import type { JobStatus } from '../types/delivery';

interface TrackingLookupResult {
  orderId: string;
  orderNumber: string;
  status: JobStatus;
  etaMinutes: number;
  zoneName: string;
  partnerName: string | null;
  partnerVehicle: string | null;
}

export function LandingSignIn({
  onSignIn,
  loading,
  error,
}: {
  onSignIn: () => Promise<void>;
  loading: boolean;
  error: string | null;
}) {
  const [heroError, setHeroError] = useState(false);
  const [lookupId, setLookupId] = useState('');
  const [tracking, setTracking] = useState<TrackingLookupResult | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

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
        setLookupError('Order not yet dispatched or ID not found. Sign in for live database tracking.');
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
              href="https://uzhavan-direct-psi.vercel.app/"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-[#111816] transition-colors whitespace-nowrap shrink-0"
            >
              Storefront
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
        <section className="mx-auto max-w-[1280px] px-6 py-12 lg:py-16">
          <div className="grid gap-10 lg:grid-cols-12 items-stretch">
            <div className="lg:col-span-5 flex flex-col justify-between py-2">
              <div>
                <p className="text-xs font-medium text-[#1B5E3F]">
                  Standalone Logistics Platform · Uzhavan Direct
                </p>
                <h1 className="mt-4 text-4xl font-semibold tracking-tight text-[#111816] leading-[1.12]">
                  Farm-to-doorstep dispatch built for fresh produce.
                </h1>
                <p className="mt-5 text-base text-[#52605B] leading-relaxed max-w-[46ch]">
                  Coordinate Delivery Admins, Zone Managers, and field partners across pickup confirmation,
                  live Google Maps tracking, salted OTP handover verification, and E-Commerce order sync.
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-3">
                  <Button onClick={onSignIn} disabled={loading}>
                    {loading ? 'Signing in…' : 'Continue with Google'}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </div>

                {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
              </div>

              <div className="mt-10 border-t border-[#E0E5E2] pt-5 grid grid-cols-3 gap-4 text-xs">
                <div>
                  <p className="font-mono font-semibold text-[#111816] tabular-nums">3 Roles</p>
                  <p className="mt-0.5 text-[#52605B]">Admin, Manager, Partner</p>
                </div>
                <div>
                  <p className="font-mono font-semibold text-[#111816] tabular-nums">scrypt OTP</p>
                  <p className="mt-0.5 text-[#52605B]">Hashed handover check</p>
                </div>
                <div>
                  <p className="font-mono font-semibold text-[#111816] tabular-nums">0 Edits</p>
                  <p className="mt-0.5 text-[#52605B]">Existing store untouched</p>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7 overflow-hidden rounded-xl border border-[#E0E5E2] bg-[#E8ECE9] min-h-[320px]">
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
                  <p className="mt-3 text-sm font-medium text-[#111816]">Uzhavan Direct Cold-Chain Dispatch</p>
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
                Manage regional delivery zones, partner rosters, role assignments, audit logs, webhook sync, and downloadable Cloud Functions triggers.
              </p>
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#111816]">02. Manager Dispatch</h2>
              <p className="mt-2 text-sm text-[#52605B] leading-relaxed">
                Triage payment-eligible orders keyed by original order ID, manually assign or reassign fleet partners, and monitor active routes.
              </p>
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#111816]">03. Partner Field View</h2>
              <p className="mt-2 text-sm text-[#52605B] leading-relaxed">
                Accept or reject assignments, confirm farm pickup, publish live GPS updates, and verify customer 6-digit OTPs before completing drop-off.
              </p>
            </div>
          </div>
        </section>

        <section id="tracking" className="border-t border-[#E0E5E2] bg-[#F6F7F6]">
          <div className="mx-auto max-w-[1280px] px-6 py-12 flex flex-col md:flex-row md:items-start md:justify-between gap-8">
            <div className="max-w-md">
              <div className="flex items-center gap-2 text-xs font-medium text-[#1B5E3F]">
                <MapPin className="h-3.5 w-3.5" />
                <span>Customer Tracking API</span>
              </div>
              <h2 className="mt-2 text-xl font-semibold text-[#111816]">Track an active delivery</h2>
              <p className="mt-2 text-sm text-[#52605B]">
                Check the latest dispatch status, ETA, and assigned partner using the public non-PII tracking endpoint.
              </p>
            </div>

            <div className="w-full max-w-md">
              <form onSubmit={handleLookup} className="flex items-center gap-2">
                <Input
                  value={lookupId}
                  onChange={(e) => setLookupId(e.target.value)}
                  placeholder="Enter order ID (e.g., UD-ORD-9041)"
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
                      {JOB_STATUS_LABELS[tracking.status] || tracking.status}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-[#52605B]">
                    {tracking.zoneName} · ETA <span className="font-mono tabular-nums">{tracking.etaMinutes} min</span>
                  </p>
                  {tracking.partnerName && (
                    <p className="mt-1 text-xs text-[#52605B]">
                      Partner: {tracking.partnerName} · {tracking.partnerVehicle || 'EV Fleet'}
                    </p>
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
            Role-based Firebase Auth & Cloud Firestore
          </span>
        </div>
      </footer>
    </div>
  );
}
