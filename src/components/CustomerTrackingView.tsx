import { useState, type FormEvent } from 'react';
import { CheckCircle2, Clock, MapPin, Search, Truck } from 'lucide-react';
import type { DeliveryJob, DeliveryLocation, DeliveryZone } from '../types/delivery';
import { JOB_STATUS_LABELS, JOB_STATUS_TEXT_COLOR, formatINR, formatTimestamp } from '../lib/utils';
import { LiveDispatchMap } from './LiveDispatchMap';
import { Button, Input } from './ui/Button';

const FLOW_STEPS: Array<{ key: DeliveryJob['status']; label: string }> = [
  { key: 'pending_assignment', label: 'Order verified' },
  { key: 'assigned', label: 'Partner assigned' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'pickup_confirmed', label: 'Picked up from farm' },
  { key: 'out_for_delivery', label: 'Out for delivery' },
  { key: 'delivered', label: 'Delivered (OTP)' },
];

export function CustomerTrackingView({
  jobs,
  zones,
  locations,
}: {
  jobs: DeliveryJob[];
  zones: DeliveryZone[];
  locations: DeliveryLocation[];
}) {
  const [search, setSearch] = useState('');
  const [selectedOrderId, setSelectedOrderId] = useState<string>(jobs[0]?.orderId || '');
  const [apiFeedback, setApiFeedback] = useState<string | null>(null);

  const selectedJob =
    jobs.find((j) => j.orderId === selectedOrderId) ||
    jobs.find((j) => j.orderNumber.toLowerCase() === search.trim().toLowerCase()) ||
    jobs[0] ||
    null;

  const handleApiLookup = async (e: FormEvent) => {
    e.preventDefault();
    const id = search.trim();
    if (!id) return;
    const match = jobs.find(
      (j) =>
        j.orderId.toLowerCase() === id.toLowerCase() ||
        j.orderNumber.toLowerCase() === id.toLowerCase(),
    );
    if (match) {
      setSelectedOrderId(match.orderId);
      setApiFeedback(`Showing live Firestore tracking for ${match.orderNumber}.`);
      return;
    }
    try {
      const res = await fetch(`/api/tracking/${encodeURIComponent(id)}`);
      if (!res.ok) {
        setApiFeedback(`No tracking record found for "${id}".`);
        return;
      }
      setApiFeedback(`Found order "${id}" via public tracking API.`);
    } catch {
      setApiFeedback('Unable to contact tracking API.');
    }
  };

  const activeStepIndex = selectedJob
    ? FLOW_STEPS.findIndex((s) => s.key === selectedJob.status)
    : -1;

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#111816]">Customer Order Tracking</h1>
          <p className="mt-1 text-sm text-[#52605B]">
            Live preview of the customer-facing tracking endpoint powering Uzhavan Direct.
          </p>
        </div>
        <form onSubmit={handleApiLookup} className="flex items-center gap-2 w-full md:w-auto">
          <div className="relative flex-1 md:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#7A8782]" />
            <Input
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Order ID (e.g. UD-9041)"
            />
          </div>
          <Button type="submit" variant="secondary">
            Find
          </Button>
        </form>
      </div>

      {apiFeedback && <p className="text-xs text-[#1B5E3F]">{apiFeedback}</p>}

      {!selectedJob ? (
        <div className="rounded-xl border border-[#E0E5E2] bg-white p-10 text-center">
          <MapPin className="mx-auto h-6 w-6 text-[#7A8782]" />
          <p className="mt-3 text-sm font-medium text-[#111816]">No active delivery jobs to track</p>
          <p className="mt-1 text-xs text-[#52605B]">
            Once a delivery job is assigned or linked to your account, live status and route telemetry appear here.
          </p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5 space-y-6">
            <div className="rounded-xl border border-[#E0E5E2] bg-white p-5">
              <div className="flex items-baseline justify-between gap-4 border-b border-[#E0E5E2] pb-4">
                <div>
                  <p className="font-mono text-xs text-[#52605B]">Order {selectedJob.orderId}</p>
                  <h2 className="mt-1 text-lg font-semibold text-[#111816]">{selectedJob.orderNumber}</h2>
                </div>
                <span className={`text-xs font-semibold ${JOB_STATUS_TEXT_COLOR[selectedJob.status]}`}>
                  {JOB_STATUS_LABELS[selectedJob.status]}
                </span>
              </div>

              <div className="mt-4 space-y-3 text-sm">
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Estimated arrival</span>
                  <span className="font-mono font-medium text-[#111816] tabular-nums">
                    {selectedJob.status === 'delivered' ? 'Delivered' : `${selectedJob.etaMinutes} min`}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Delivery partner</span>
                  <span className="text-right text-[#111816]">
                    {selectedJob.assignedPartnerName || 'Awaiting assignment'}
                  </span>
                </div>
                {selectedJob.assignedPartnerVehicle && (
                  <div className="flex items-start justify-between gap-4">
                    <span className="text-[#52605B]">Vehicle</span>
                    <span className="font-mono text-xs text-[#111816]">{selectedJob.assignedPartnerVehicle}</span>
                  </div>
                )}
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Farm pickup</span>
                  <span className="text-right text-[#111816]">{selectedJob.pickupName}</span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Order total</span>
                  <span className="font-mono font-medium text-[#111816] tabular-nums">
                    {formatINR(selectedJob.totalAmount)} · {selectedJob.paymentMethod.toUpperCase()}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Last updated</span>
                  <span className="font-mono text-xs text-[#52605B] tabular-nums">
                    {formatTimestamp(selectedJob.updatedAt)}
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[#E0E5E2] bg-white p-5">
              <h3 className="text-sm font-semibold text-[#111816]">Delivery Timeline</h3>
              <ol className="mt-4 space-y-3">
                {FLOW_STEPS.map((step, idx) => {
                  const completed = activeStepIndex >= idx || selectedJob.status === 'delivered';
                  return (
                    <li key={step.key} className="flex items-center gap-3 text-sm">
                      {completed ? (
                        <CheckCircle2 className="h-4 w-4 text-[#1B5E3F] shrink-0" />
                      ) : (
                        <Clock className="h-4 w-4 text-[#B4BEBA] shrink-0" />
                      )}
                      <span className={completed ? 'text-[#111816] font-medium' : 'text-[#7A8782]'}>
                        {step.label}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>

          <div className="lg:col-span-7 space-y-4">
            <LiveDispatchMap
              zones={zones}
              jobs={[selectedJob]}
              locations={locations.filter((l) => l.jobId === selectedJob.orderId || l.partnerId === selectedJob.assignedPartnerId)}
              selectedJob={selectedJob}
              heightClassName="h-[440px]"
            />

            {jobs.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                {jobs.map((job) => (
                  <button
                    key={job.orderId}
                    type="button"
                    onClick={() => setSelectedOrderId(job.orderId)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      job.orderId === selectedJob.orderId
                        ? 'border-[#1B5E3F] bg-[#EAF3EE] text-[#1B5E3F]'
                        : 'border-[#E0E5E2] bg-white text-[#52605B] hover:text-[#111816]'
                    }`}
                  >
                    <Truck className="h-3.5 w-3.5" />
                    <span className="font-mono">{job.orderNumber}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
