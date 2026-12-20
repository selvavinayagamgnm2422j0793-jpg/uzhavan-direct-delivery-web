import { useState } from 'react';
import { Truck, UserCheck } from 'lucide-react';
import type {
  DeliveryJob,
  DeliveryLocation,
  DeliveryPartner,
  DeliveryStatusHistory,
  DeliveryZone,
  UserProfile,
} from '../../types/delivery';
import {
  JOB_STATUS_LABELS,
  JOB_STATUS_TEXT_COLOR,
  VEHICLE_LABELS,
  formatINR,
  formatTimestamp,
} from '../../lib/utils';
import { assignPartnerToJob } from '../../lib/operationsApi';
import { LiveDispatchMap } from '../LiveDispatchMap';
import { Button, Input, Select } from '../ui/Button';

export function ManagerDashboard({
  actor,
  jobs,
  partners,
  zones,
  locations,
  history,
}: {
  actor: UserProfile;
  jobs: DeliveryJob[];
  partners: DeliveryPartner[];
  zones: DeliveryZone[];
  locations: DeliveryLocation[];
  history: DeliveryStatusHistory[];
}) {
  const [zoneFilter, setZoneFilter] = useState<string>('all');
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [partnerChoice, setPartnerChoice] = useState<string>('');
  const [assignNote, setAssignNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const filteredJobs =
    zoneFilter === 'all' ? jobs : jobs.filter((j) => j.zoneId === zoneFilter);
  const queueJobs = filteredJobs.filter(
    (j) => j.status === 'pending_assignment' || j.status === 'rejected' || j.status === 'failed',
  );
  const activeJob =
    filteredJobs.find((j) => j.orderId === selectedJobId) || queueJobs[0] || filteredJobs[0] || null;

  const handleAssign = async () => {
    if (!activeJob || !partnerChoice) return;
    const partner = partners.find((p) => p.uid === partnerChoice);
    if (!partner) return;
    setBusy(true);
    setMessage(null);
    try {
      await assignPartnerToJob(actor, activeJob, partner, assignNote);
      setMessage(`Assigned ${activeJob.orderNumber} to ${partner.displayName}.`);
      setAssignNote('');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Assignment failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#111816]">Delivery Manager Dispatch</h1>
          <p className="mt-1 text-sm text-[#52605B]">
            Allocate pending or rejected orders to zone partners and track active routes.
          </p>
        </div>
        <div className="w-full md:w-56">
          <Select value={zoneFilter} onChange={(e) => setZoneFilter(e.target.value)}>
            <option value="all">All Delivery Zones</option>
            {zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#E0E5E2] rounded-xl bg-white divide-y lg:divide-y-0 lg:divide-x divide-[#E0E5E2]">
        <div className="p-4">
          <p className="text-xs text-[#52605B]">Awaiting Dispatch</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
            {queueJobs.length}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#52605B]">In Transit</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#1B5E3F] tabular-nums">
            {filteredJobs.filter((j) => j.status === 'out_for_delivery' || j.status === 'pickup_confirmed').length}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#52605B]">Available Partners</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#111816] tabular-nums">
            {partners.filter((p) => p.availability === 'available').length}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#52605B]">Delivered</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {filteredJobs.filter((j) => j.status === 'delivered').length}
          </p>
        </div>
      </div>

      {message && (
        <div className="rounded-lg border border-[#BBD7C7] bg-[#EAF3EE] px-4 py-2 text-xs font-medium text-[#144930]">
          {message}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#111816]">
              <UserCheck className="h-4 w-4 text-[#1B5E3F]" />
              <span>Manual Partner Assignment</span>
            </div>

            {!activeJob ? (
              <p className="text-xs text-[#52605B]">Select a delivery job from the queue below.</p>
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg bg-[#F6F7F6] p-3 text-xs space-y-1">
                  <div className="flex items-baseline justify-between">
                    <span className="font-mono font-semibold text-[#111816]">{activeJob.orderNumber}</span>
                    <span className={`font-medium ${JOB_STATUS_TEXT_COLOR[activeJob.status]}`}>
                      {JOB_STATUS_LABELS[activeJob.status]}
                    </span>
                  </div>
                  <p className="text-[#52605B]">{activeJob.pickupName} → {activeJob.dropoffName}</p>
                  <p className="font-mono text-[#52605B] tabular-nums">
                    {formatINR(activeJob.totalAmount)} · {activeJob.paymentMethod.toUpperCase()}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#52605B] mb-1">
                    Assign Delivery Partner
                  </label>
                  <Select value={partnerChoice} onChange={(e) => setPartnerChoice(e.target.value)}>
                    <option value="">Choose partner…</option>
                    {partners.map((p) => (
                      <option key={p.uid} value={p.uid}>
                        {p.displayName} ({p.availability}) · {p.vehicleNumber}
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
                  disabled={busy || !partnerChoice || activeJob.status === 'delivered'}
                  onClick={handleAssign}
                >
                  {activeJob.assignedPartnerId ? 'Reassign Partner' : 'Assign Partner'}
                </Button>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#111816]">Zone Partners</h2>
            </div>
            <div className="divide-y divide-[#EEF1EF]">
              {partners.map((partner) => (
                <div key={partner.uid} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-medium text-[#111816]">{partner.displayName}</p>
                    <p className="text-[#52605B]">
                      {VEHICLE_LABELS[partner.vehicleType]} · {partner.vehicleNumber}
                    </p>
                  </div>
                  <span
                    className={`font-medium capitalize ${
                      partner.availability === 'available'
                        ? 'text-emerald-700'
                        : partner.availability === 'busy'
                          ? 'text-amber-700'
                          : 'text-[#7A8782]'
                    }`}
                  >
                    {partner.availability}
                  </span>
                </div>
              ))}
              {partners.length === 0 && (
                <p className="p-4 text-xs text-[#52605B]">No partners registered yet.</p>
              )}
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 space-y-6">
          <LiveDispatchMap
            zones={zoneFilter === 'all' ? zones : zones.filter((z) => z.id === zoneFilter)}
            jobs={filteredJobs}
            locations={locations}
            selectedJob={activeJob}
            heightClassName="h-[340px]"
          />

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#111816]">Dispatch Queue</h2>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">{filteredJobs.length}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F8FAF9] text-[#52605B] border-b border-[#E0E5E2]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Order</th>
                    <th className="px-4 py-2.5 font-medium">Route</th>
                    <th className="px-4 py-2.5 font-medium">Partner</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium text-right">Select</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF1EF]">
                  {filteredJobs.map((job) => (
                    <tr key={job.orderId} className="hover:bg-[#F8FAF9]">
                      <td className="px-4 py-2.5 font-mono font-medium text-[#111816]">{job.orderNumber}</td>
                      <td className="px-4 py-2.5 text-[#52605B] max-w-[200px] truncate">
                        {job.pickupName} → {job.dropoffName}
                      </td>
                      <td className="px-4 py-2.5 text-[#111816]">{job.assignedPartnerName || 'Unassigned'}</td>
                      <td className={`px-4 py-2.5 font-medium ${JOB_STATUS_TEXT_COLOR[job.status]}`}>
                        {JOB_STATUS_LABELS[job.status]}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Button
                          size="sm"
                          variant={activeJob?.orderId === job.orderId ? 'primary' : 'ghost'}
                          onClick={() => setSelectedJobId(job.orderId)}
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
          </div>

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#111816]">Recent Status Transitions</h2>
            </div>
            <div className="divide-y divide-[#EEF1EF]">
              {history.slice(0, 6).map((item) => (
                <div key={item.id || `${item.jobId}-${item.toStatus}`} className="px-4 py-2.5 flex items-baseline justify-between gap-4 text-xs">
                  <div className="min-w-0">
                    <span className="font-mono font-medium text-[#111816]">{item.orderNumber || item.jobId}</span>
                    <span className="mx-2 text-[#9AA6A1]">→</span>
                    <span className="font-medium text-[#1B5E3F]">{item.toStatus.replace(/_/g, ' ')}</span>
                    {item.note && <span className="ml-2 text-[#52605B] truncate">· {item.note}</span>}
                  </div>
                  <span className="font-mono text-[#7A8782] whitespace-nowrap tabular-nums">
                    {formatTimestamp(item.createdAt)}
                  </span>
                </div>
              ))}
              {history.length === 0 && (
                <p className="p-4 text-xs text-[#52605B]">No status transitions recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
