import { useState } from 'react';
import { Truck, UserCheck } from 'lucide-react';
import type {
  DeliveryLocation,
  DeliveryPartner,
  DeliveryRequest,
  DeliveryZone,
  TrackingEvent,
  UserProfile,
} from '../../types/delivery';
import {
  formatAddress,
  formatINR,
  formatTimestamp,
  getStatusLabel,
  getStatusTextColor,
} from '../../lib/utils';
import { assignPartnerToRequest } from '../../lib/operationsApi';
import { LiveDispatchMap } from '../LiveDispatchMap';
import { Button, Input, Select } from '../ui/Button';

export function ManagerDashboard({
  actor,
  requests,
  partners,
  zones,
  locations,
  trackingEvents,
}: {
  actor: UserProfile;
  requests: DeliveryRequest[];
  partners: DeliveryPartner[];
  zones: DeliveryZone[];
  locations: DeliveryLocation[];
  trackingEvents: TrackingEvent[];
}) {
  const [selectedRequestId, setSelectedRequestId] = useState<string>('');
  const [partnerChoice, setPartnerChoice] = useState<string>('');
  const [assignNote, setAssignNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const approvedPartners = partners.filter((p) => p.verificationStatus === 'approved');
  const queueRequests = requests.filter((r) => r.status === 'pending' || r.status === 'order_confirmed');
  const activeRequest =
    requests.find((r) => r.id === selectedRequestId) || queueRequests[0] || requests[0] || null;

  const handleAssign = async () => {
    if (!activeRequest || !partnerChoice) return;
    const partner = approvedPartners.find((p) => p.userId === partnerChoice);
    if (!partner) return;
    setBusy(true);
    setMessage(null);
    try {
      await assignPartnerToRequest(actor, activeRequest, partner, assignNote);
      setMessage({
        kind: 'ok',
        text: `Assigned ${activeRequest.sellerOrderNumber || activeRequest.orderNumber} to ${partner.fullName}.`,
      });
      setAssignNote('');
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Assignment failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#111816]">Delivery Manager Dispatch</h1>
        <p className="mt-1 text-sm text-[#52605B]">
          Assign pending AgriMart shipments to approved delivery partners and monitor real-time status updates.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#E0E5E2] rounded-xl bg-white divide-y lg:divide-y-0 lg:divide-x divide-[#E0E5E2]">
        <div className="p-4">
          <p className="text-xs text-[#52605B]">Pending Assignment</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
            {queueRequests.length}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#52605B]">In Transit</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#1B5E3F] tabular-nums">
            {requests.filter((r) => r.status === 'out_for_delivery' || r.status === 'picked_up' || r.status === 'pickup_confirmed').length}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#52605B]">Approved Partners</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#111816] tabular-nums">
            {approvedPartners.length}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#52605B]">Delivered</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {requests.filter((r) => r.status === 'delivered').length}
          </p>
        </div>
      </div>

      {message && (
        <div
          className={`rounded-lg border px-4 py-2 text-xs font-medium ${
            message.kind === 'ok'
              ? 'border-[#BBD7C7] bg-[#EAF3EE] text-[#144930]'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#111816]">
              <UserCheck className="h-4 w-4 text-[#1B5E3F]" />
              <span>Assign Approved Partner</span>
            </div>

            {!activeRequest ? (
              <p className="text-xs text-[#52605B]">No delivery requests available yet.</p>
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg bg-[#F6F7F6] p-3 text-xs space-y-1">
                  <div className="flex items-baseline justify-between">
                    <span className="font-mono font-semibold text-[#111816]">
                      {activeRequest.sellerOrderNumber || activeRequest.orderNumber}
                    </span>
                    <span className={`font-medium ${getStatusTextColor(activeRequest.status)}`}>
                      {getStatusLabel(activeRequest.status)}
                    </span>
                  </div>
                  <p className="text-[#52605B]">
                    {activeRequest.storeName} → {activeRequest.customerName}
                  </p>
                  <p className="text-[#52605B]">{formatAddress(activeRequest.deliveryAddress)}</p>
                  <p className="font-mono text-[#52605B] tabular-nums">
                    {formatINR(activeRequest.orderTotal)} · {activeRequest.paymentMethod.toUpperCase()} ({activeRequest.paymentStatus})
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#52605B] mb-1">
                    Approved Delivery Partner
                  </label>
                  <Select value={partnerChoice} onChange={(e) => setPartnerChoice(e.target.value)}>
                    <option value="">Choose approved partner…</option>
                    {approvedPartners.map((p) => (
                      <option key={p.userId} value={p.userId}>
                        {p.fullName} ({p.phone || p.serviceArea || 'Approved'})
                      </option>
                    ))}
                  </Select>
                </div>

                <Input
                  value={assignNote}
                  onChange={(e) => setAssignNote(e.target.value)}
                  placeholder="Optional dispatch note"
                />

                <Button
                  className="w-full"
                  disabled={
                    busy ||
                    !partnerChoice ||
                    activeRequest.status === 'delivered' ||
                    activeRequest.status === 'cancelled'
                  }
                  onClick={handleAssign}
                >
                  {activeRequest.assignedPartnerId ? 'Reassign Partner' : 'Assign Partner'}
                </Button>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#111816]">Approved Partners</h2>
            </div>
            <div className="divide-y divide-[#EEF1EF]">
              {approvedPartners.map((partner) => (
                <div key={partner.userId} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-medium text-[#111816]">{partner.fullName}</p>
                    <p className="text-[#52605B]">{partner.phone || partner.serviceArea || 'Verified'}</p>
                  </div>
                  <span className="font-medium capitalize text-emerald-700">
                    {partner.availability || 'approved'}
                  </span>
                </div>
              ))}
              {approvedPartners.length === 0 && (
                <p className="p-4 text-xs text-[#52605B]">No approved delivery partners yet.</p>
              )}
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 space-y-6">
          <LiveDispatchMap
            zones={zones}
            requests={requests}
            locations={locations}
            selectedRequest={activeRequest}
            heightClassName="h-[320px]"
          />

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#111816]">Shipment Queue</h2>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">{requests.length}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F8FAF9] text-[#52605B] border-b border-[#E0E5E2]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Shipment</th>
                    <th className="px-4 py-2.5 font-medium">Route</th>
                    <th className="px-4 py-2.5 font-medium">Partner</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium text-right">Select</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF1EF]">
                  {requests.map((req) => (
                    <tr key={req.id} className="hover:bg-[#F8FAF9]">
                      <td className="px-4 py-2.5 font-mono font-medium text-[#111816]">
                        {req.sellerOrderNumber || req.orderNumber}
                      </td>
                      <td className="px-4 py-2.5 text-[#52605B] max-w-[200px] truncate">
                        {req.storeName} → {req.customerName}
                      </td>
                      <td className="px-4 py-2.5 text-[#111816]">{req.assignedPartnerName || 'Unassigned'}</td>
                      <td className={`px-4 py-2.5 font-medium ${getStatusTextColor(req.status)}`}>
                        {getStatusLabel(req.status)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Button
                          size="sm"
                          variant={activeRequest?.id === req.id ? 'primary' : 'ghost'}
                          onClick={() => setSelectedRequestId(req.id)}
                        >
                          <Truck className="h-3.5 w-3.5" />
                          Manage
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {requests.length === 0 && (
              <p className="p-6 text-center text-xs text-[#52605B]">No shipments awaiting dispatch.</p>
            )}
          </div>

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#111816]">Recent Tracking Events</h2>
            </div>
            <div className="divide-y divide-[#EEF1EF]">
              {trackingEvents.slice(0, 6).map((item) => (
                <div
                  key={item.id || `${item.requestId}-${item.status}`}
                  className="px-4 py-2.5 flex items-baseline justify-between gap-4 text-xs"
                >
                  <div className="min-w-0 truncate">
                    <span className="font-medium text-[#1B5E3F]">{getStatusLabel(item.status)}</span>
                    <span className="ml-2 text-[#52605B]">· {item.note}</span>
                  </div>
                  <span className="font-mono text-[#7A8782] whitespace-nowrap tabular-nums">
                    {formatTimestamp(item.timestamp)}
                  </span>
                </div>
              ))}
              {trackingEvents.length === 0 && (
                <p className="p-4 text-xs text-[#52605B]">No tracking events recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
