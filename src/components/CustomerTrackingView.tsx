import { useState, type FormEvent } from 'react';
import { CheckCircle2, Clock, MapPin, Search, Truck } from 'lucide-react';
import type { DeliveryLocation, DeliveryRequest, DeliveryZone, TrackingEvent } from '../types/delivery';
import {
  formatAddress,
  formatINR,
  formatItemsSummary,
  formatTimestamp,
  getStatusLabel,
  getStatusTextColor,
} from '../lib/utils';
import { LiveDispatchMap } from './LiveDispatchMap';
import { Button, Input } from './ui/Button';

const FLOW_STEPS: Array<{ keys: string[]; label: string }> = [
  { keys: ['order_confirmed', 'order_placed', 'payment_confirmed'], label: 'Order Confirmed' },
  { keys: ['pending'], label: 'Pending Assignment' },
  { keys: ['partner_assigned'], label: 'Partner Assigned' },
  { keys: ['accepted'], label: 'Accepted' },
  { keys: ['pickup_confirmed', 'picked_up'], label: 'Picked Up' },
  { keys: ['out_for_delivery'], label: 'Out for Delivery' },
  { keys: ['delivered'], label: 'Delivered' },
];

export function CustomerTrackingView({
  requests,
  trackingEvents,
  zones,
  locations,
}: {
  requests: DeliveryRequest[];
  trackingEvents: TrackingEvent[];
  zones: DeliveryZone[];
  locations: DeliveryLocation[];
}) {
  const [search, setSearch] = useState('');
  const [selectedRequestId, setSelectedRequestId] = useState<string>('');
  const [apiFeedback, setApiFeedback] = useState<string | null>(null);

  const selectedRequest =
    requests.find((r) => r.id === selectedRequestId) ||
    requests.find(
      (r) =>
        r.orderId.toLowerCase() === search.trim().toLowerCase() ||
        r.orderNumber.toLowerCase() === search.trim().toLowerCase() ||
        r.sellerOrderNumber.toLowerCase() === search.trim().toLowerCase(),
    ) ||
    requests[0] ||
    null;

  const requestEvents = selectedRequest
    ? trackingEvents
        .filter((e) => e.requestId === selectedRequest.id || e.sellerOrderId === selectedRequest.sellerOrderId)
        .sort((a, b) => (b.timestamp?.seconds || 0) - (a.timestamp?.seconds || 0))
    : [];

  const handleLookup = async (e: FormEvent) => {
    e.preventDefault();
    const id = search.trim();
    if (!id) return;
    const match = requests.find(
      (r) =>
        r.id.toLowerCase() === id.toLowerCase() ||
        r.orderId.toLowerCase() === id.toLowerCase() ||
        r.orderNumber.toLowerCase() === id.toLowerCase() ||
        r.sellerOrderNumber.toLowerCase() === id.toLowerCase(),
    );
    if (match) {
      setSelectedRequestId(match.id);
      setApiFeedback(`Showing live Firestore tracking for ${match.orderNumber} (${match.sellerOrderNumber}).`);
      return;
    }
    try {
      const res = await fetch(`/api/tracking/${encodeURIComponent(id)}`);
      if (!res.ok) {
        setApiFeedback(`No tracking record found for "${id}".`);
        return;
      }
      setApiFeedback(`Found order "${id}" via tracking API.`);
    } catch {
      setApiFeedback('Unable to contact tracking API.');
    }
  };

  const activeStepIndex = selectedRequest
    ? FLOW_STEPS.findIndex((s) => s.keys.includes(selectedRequest.status))
    : -1;

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#111816]">Customer Order Tracking</h1>
          <p className="mt-1 text-sm text-[#52605B]">
            Real-time delivery status synced directly with AgriMart customer order history.
          </p>
        </div>
        <form onSubmit={handleLookup} className="flex items-center gap-2 w-full md:w-auto">
          <div className="relative flex-1 md:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#7A8782]" />
            <Input
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search order or shipment ID"
            />
          </div>
          <Button type="submit" variant="secondary">
            Find
          </Button>
        </form>
      </div>

      {apiFeedback && <p className="text-xs text-[#1B5E3F]">{apiFeedback}</p>}

      {!selectedRequest ? (
        <div className="rounded-xl border border-[#E0E5E2] bg-white p-10 text-center">
          <MapPin className="mx-auto h-6 w-6 text-[#7A8782]" />
          <p className="mt-3 text-sm font-medium text-[#111816]">No real deliveries to track yet</p>
          <p className="mt-1 text-xs text-[#52605B]">
            When an AgriMart customer places a confirmed order linked to your account, live status updates appear here.
          </p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5 space-y-6">
            <div className="rounded-xl border border-[#E0E5E2] bg-white p-5">
              <div className="flex items-baseline justify-between gap-4 border-b border-[#E0E5E2] pb-4">
                <div>
                  <p className="font-mono text-xs text-[#52605B]">
                    Order {selectedRequest.orderNumber} · {selectedRequest.sellerOrderNumber}
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-[#111816]">{selectedRequest.storeName}</h2>
                </div>
                <span className={`text-xs font-semibold ${getStatusTextColor(selectedRequest.status)}`}>
                  {getStatusLabel(selectedRequest.status)}
                </span>
              </div>

              <div className="mt-4 space-y-3 text-xs">
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Delivery partner</span>
                  <span className="text-right text-[#111816]">
                    {selectedRequest.assignedPartnerName || 'Awaiting assignment'}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Pickup address</span>
                  <span className="text-right text-[#111816] max-w-[60%]">
                    {formatAddress(selectedRequest.pickupAddress)}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Delivery address</span>
                  <span className="text-right text-[#111816] max-w-[60%]">
                    {formatAddress(selectedRequest.deliveryAddress)}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Items</span>
                  <span className="text-right text-[#111816] max-w-[60%]">
                    {formatItemsSummary(selectedRequest.items)}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Amount</span>
                  <span className="font-mono font-medium text-[#111816] tabular-nums">
                    {formatINR(selectedRequest.orderTotal)}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Payment (separate)</span>
                  <span className="font-mono text-[#111816] uppercase">
                    {selectedRequest.paymentMethod} · {selectedRequest.paymentStatus}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-[#52605B]">Last updated</span>
                  <span className="font-mono text-[#52605B] tabular-nums">
                    {formatTimestamp(selectedRequest.updatedAt)}
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[#E0E5E2] bg-white p-5">
              <h3 className="text-sm font-semibold text-[#111816]">Delivery Timeline</h3>
              {selectedRequest.status === 'cancelled' ? (
                <p className="mt-3 text-xs font-medium text-red-700">This shipment was cancelled.</p>
              ) : (
                <ol className="mt-4 space-y-3">
                  {FLOW_STEPS.map((step, idx) => {
                    const completed = activeStepIndex >= idx || selectedRequest.status === 'delivered';
                    return (
                      <li key={step.label} className="flex items-center gap-3 text-sm">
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
              )}

              {requestEvents.length > 0 && (
                <div className="mt-5 border-t border-[#EEF1EF] pt-4 space-y-2">
                  <h4 className="text-xs font-semibold text-[#111816]">Tracking Events</h4>
                  {requestEvents.slice(0, 6).map((ev) => (
                    <div key={ev.id || `${ev.status}-${ev.note}`} className="text-xs flex items-baseline justify-between gap-3">
                      <span className="text-[#52605B]">{ev.note}</span>
                      <span className="font-mono text-[11px] text-[#7A8782] whitespace-nowrap">
                        {formatTimestamp(ev.timestamp)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-7 space-y-4">
            <LiveDispatchMap
              zones={zones}
              requests={[selectedRequest]}
              locations={locations.filter(
                (l) => l.requestId === selectedRequest.id || l.partnerId === selectedRequest.assignedPartnerId,
              )}
              selectedRequest={selectedRequest}
              heightClassName="h-[420px]"
            />

            {requests.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                {requests.map((req) => (
                  <button
                    key={req.id}
                    type="button"
                    onClick={() => setSelectedRequestId(req.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      req.id === selectedRequest.id
                        ? 'border-[#1B5E3F] bg-[#EAF3EE] text-[#1B5E3F]'
                        : 'border-[#E0E5E2] bg-white text-[#52605B] hover:text-[#111816]'
                    }`}
                  >
                    <Truck className="h-3.5 w-3.5" />
                    <span className="font-mono">{req.sellerOrderNumber || req.orderNumber}</span>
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
