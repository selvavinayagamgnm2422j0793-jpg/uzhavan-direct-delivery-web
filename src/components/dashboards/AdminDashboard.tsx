import { useEffect, useState, type FormEvent } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Bell,
  Code2,
  Download,
  Plus,
  Search,
  Shield,
  Webhook,
} from 'lucide-react';
import type {
  DeliveryAuditLog,
  DeliveryJob,
  DeliveryLocation,
  DeliveryNotification,
  DeliveryPartner,
  DeliveryZone,
  UserProfile,
  UserRole,
  VehicleType,
} from '../../types/delivery';
import {
  JOB_STATUS_LABELS,
  JOB_STATUS_TEXT_COLOR,
  ROLE_LABELS,
  VEHICLE_LABELS,
  formatINR,
  formatTimestamp,
} from '../../lib/utils';
import {
  assignPartnerToJob,
  createDeliveryJobRecord,
  createDeliveryPartnerRecord,
  createDeliveryZone,
  markNotificationRead,
  updateUserRoleByAdmin,
} from '../../lib/operationsApi';
import { seedInitialOperationsData } from '../../lib/seedData';
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from '../../lib/firebase';
import { LiveDispatchMap } from '../LiveDispatchMap';
import { Button, Input, Select } from '../ui/Button';

type AdminTab = 'overview' | 'orders' | 'fleet' | 'rbac' | 'integration';

interface IntegrationArtifacts {
  cloudFunctions: string;
  trackingWidget: string;
  firestoreRules: string;
  firestoreIndexes: string;
  vercelConfig: string;
}

export function AdminDashboard({
  actor,
  jobs,
  partners,
  zones,
  locations,
  users,
  notifications,
  auditLogs,
}: {
  actor: UserProfile;
  jobs: DeliveryJob[];
  partners: DeliveryPartner[];
  zones: DeliveryZone[];
  locations: DeliveryLocation[];
  users: UserProfile[];
  notifications: DeliveryNotification[];
  auditLogs: DeliveryAuditLog[];
}) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedJob, setSelectedJob] = useState<DeliveryJob | null>(null);
  const [assignPartnerId, setAssignPartnerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  // Forms
  const [zoneForm, setZoneForm] = useState({
    name: '',
    district: 'Madurai',
    hubAddress: '',
    centerLat: '9.9252',
    centerLng: '78.1198',
    radiusKm: '20',
    slaMinutes: '50',
  });
  const [partnerForm, setPartnerForm] = useState({
    displayName: '',
    email: '',
    phone: '+91 ',
    vehicleType: 'ev_van' as VehicleType,
    vehicleNumber: '',
    zoneId: zones[0]?.id || '',
  });
  const [orderForm, setOrderForm] = useState({
    orderId: `UD-ORD-${Math.floor(1000 + Math.random() * 9000)}`,
    orderNumber: `UD-${Math.floor(1000 + Math.random() * 9000)}`,
    paymentMethod: 'upi' as 'prepaid' | 'upi' | 'card' | 'cod',
    pickupName: 'Green Valley Farm',
    pickupAddress: 'Tambaram Farm Road, Chennai',
    dropoffName: 'Priya Subramanian',
    dropoffAddress: '15 Besant Nagar Beach Rd, Chennai',
    itemsSummary: 'Organic mangoes 2kg, Curry leaves, Shallots 1kg',
    totalAmount: '780',
  });

  // Integration artifacts
  const [artifacts, setArtifacts] = useState<IntegrationArtifacts | null>(null);
  const [artifactView, setArtifactView] = useState<keyof IntegrationArtifacts>('cloudFunctions');
  const [syncEvents, setSyncEvents] = useState<
    Array<{ eventId: string; orderNumber: string; direction: string; status: string; deliveryState: string; timestamp: string; summary: string }>
  >([]);

  useEffect(() => {
    if (tab !== 'integration') return;
    fetch('/api/integration/artifacts')
      .then((r) => r.json())
      .then((d: IntegrationArtifacts) => setArtifacts(d))
      .catch(() => {});
    fetch('/api/ecommerce/sync-events')
      .then((r) => r.json())
      .then((d: { events: typeof syncEvents }) => setSyncEvents(d.events || []))
      .catch(() => {});
  }, [tab]);

  const filteredJobs = jobs.filter((job) => {
    const matchesStatus = statusFilter === 'all' || job.status === statusFilter;
    const q = search.trim().toLowerCase();
    const matchesQuery =
      !q ||
      job.orderId.toLowerCase().includes(q) ||
      job.orderNumber.toLowerCase().includes(q) ||
      job.dropoffName.toLowerCase().includes(q) ||
      job.pickupName.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  const statusChartData = [
    { name: 'Pending', count: jobs.filter((j) => j.status === 'pending_assignment').length },
    { name: 'Assigned', count: jobs.filter((j) => j.status === 'assigned' || j.status === 'accepted').length },
    { name: 'Picked Up', count: jobs.filter((j) => j.status === 'pickup_confirmed').length },
    { name: 'Transit', count: jobs.filter((j) => j.status === 'out_for_delivery').length },
    { name: 'Delivered', count: jobs.filter((j) => j.status === 'delivered').length },
    { name: 'Failed', count: jobs.filter((j) => j.status === 'failed' || j.status === 'rejected').length },
  ];

  const handleSeedData = async () => {
    setBusy(true);
    setBanner(null);
    try {
      await seedInitialOperationsData(actor.uid, actor.email);
      setBanner({
        kind: 'ok',
        text: 'Starter operations data initialized (2 zones, 2 partners, 3 jobs, live GPS).',
      });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Seeding failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateOrder = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setBanner(null);
    try {
      const targetZone = zones[0] || { id: 'zone-chennai-central', name: 'Chennai Central Hub' };
      const paymentStatus = orderForm.paymentMethod === 'cod' ? 'pending_cod' : 'paid';

      // Validate through backend webhook normalizer first
      const webhookRes = await fetch('/api/webhooks/order-created', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: orderForm.orderId,
          orderNumber: orderForm.orderNumber,
          paymentMethod: orderForm.paymentMethod,
          paymentStatus,
          totalAmount: Number(orderForm.totalAmount),
          farmerName: orderForm.pickupName,
          pickupAddress: orderForm.pickupAddress,
          customerName: orderForm.dropoffName,
          deliveryAddress: orderForm.dropoffAddress,
          itemsSummary: orderForm.itemsSummary,
          zoneId: targetZone.id,
        }),
      });
      if (!webhookRes.ok) {
        const body = (await webhookRes.json()) as { error?: string };
        throw new Error(body.error || 'Webhook validation failed.');
      }

      await createDeliveryJobRecord(actor, {
        orderId: orderForm.orderId,
        orderNumber: orderForm.orderNumber,
        paymentMethod: orderForm.paymentMethod,
        paymentStatus,
        zoneId: targetZone.id,
        zoneName: targetZone.name,
        pickupName: orderForm.pickupName,
        pickupAddress: orderForm.pickupAddress,
        pickupLat: 12.9249,
        pickupLng: 80.1,
        dropoffName: orderForm.dropoffName,
        dropoffAddress: orderForm.dropoffAddress,
        dropoffLat: 13.0002,
        dropoffLng: 80.2667,
        itemsSummary: orderForm.itemsSummary,
        totalAmount: Number(orderForm.totalAmount),
        etaMinutes: 40,
      });

      setBanner({
        kind: 'ok',
        text: `Ingested & validated ${orderForm.orderNumber} into deliveryJobs/${orderForm.orderId}.`,
      });
      setOrderForm((prev) => ({
        ...prev,
        orderId: `UD-ORD-${Math.floor(1000 + Math.random() * 9000)}`,
        orderNumber: `UD-${Math.floor(1000 + Math.random() * 9000)}`,
      }));
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to create job.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAssignModal = async () => {
    if (!selectedJob || !assignPartnerId) return;
    const partner = partners.find((p) => p.uid === assignPartnerId);
    if (!partner) return;
    setBusy(true);
    try {
      await assignPartnerToJob(actor, selectedJob, partner, 'Assigned by Delivery Admin.');
      setBanner({ kind: 'ok', text: `Assigned ${selectedJob.orderNumber} to ${partner.displayName}.` });
      setSelectedJob(null);
      setAssignPartnerId('');
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Assignment failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateZone = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await createDeliveryZone(actor, {
        name: zoneForm.name,
        district: zoneForm.district,
        hubAddress: zoneForm.hubAddress,
        centerLat: Number(zoneForm.centerLat),
        centerLng: Number(zoneForm.centerLng),
        radiusKm: Number(zoneForm.radiusKm),
        slaMinutes: Number(zoneForm.slaMinutes),
      });
      setZoneForm({ ...zoneForm, name: '', hubAddress: '' });
      setBanner({ kind: 'ok', text: 'Delivery zone created.' });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to create zone.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePartner = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const z = zones.find((item) => item.id === partnerForm.zoneId) || zones[0];
      await createDeliveryPartnerRecord(actor, {
        ...partnerForm,
        zoneId: z?.id || 'zone-chennai-central',
        zoneName: z?.name || 'Chennai Central Hub',
      });
      setPartnerForm({
        displayName: '',
        email: '',
        phone: '+91 ',
        vehicleType: 'ev_van',
        vehicleNumber: '',
        zoneId: z?.id || '',
      });
      setBanner({ kind: 'ok', text: 'Delivery partner onboarded.' });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to add partner.' });
    } finally {
      setBusy(false);
    }
  };

  const downloadFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#111816]">Delivery Admin Command</h1>
          <p className="mt-1 text-sm text-[#52605B]">
            Project <span className="font-mono text-xs text-[#111816]">{FIREBASE_PROJECT_ID}</span> ·
            Database <span className="font-mono text-xs text-[#111816]">{FIRESTORE_DATABASE_ID.slice(0, 18)}…</span>
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {jobs.length === 0 && (
            <Button variant="secondary" disabled={busy} onClick={handleSeedData}>
              <Plus className="h-4 w-4" />
              Initialize Sample Data
            </Button>
          )}
        </div>
      </div>

      {/* Interactive segmented section switcher */}
      <div className="inline-flex items-center gap-1 rounded-lg bg-[#EEF1EF] p-1 overflow-x-auto max-w-full">
        {(
          [
            ['overview', 'Overview'],
            ['orders', 'Orders & Dispatch'],
            ['fleet', 'Zones & Fleet'],
            ['rbac', 'Roles & Audit'],
            ['integration', 'Cloud Integration'],
          ] as Array<[AdminTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              tab === key
                ? 'bg-white text-[#111816] shadow-xs'
                : 'text-[#52605B] hover:text-[#111816]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {banner && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            banner.kind === 'ok'
              ? 'border-[#BBD7C7] bg-[#EAF3EE] text-[#144930]'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {banner.text}
        </div>
      )}

      {tab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#E0E5E2] rounded-xl bg-white divide-y lg:divide-y-0 lg:divide-x divide-[#E0E5E2]">
            <div className="p-5">
              <p className="text-xs text-[#52605B]">Total Jobs</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#111816] tabular-nums">{jobs.length}</p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#52605B]">Pending Assignment</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
                {jobs.filter((j) => j.status === 'pending_assignment').length}
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#52605B]">Active Partners</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#1B5E3F] tabular-nums">
                {partners.filter((p) => p.active).length}
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#52605B]">Delivered Value</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#111816] tabular-nums">
                {formatINR(
                  jobs
                    .filter((j) => j.status === 'delivered')
                    .reduce((sum, j) => sum + j.totalAmount, 0),
                )}
              </p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <LiveDispatchMap
                zones={zones}
                jobs={jobs}
                locations={locations}
                heightClassName="h-[380px]"
              />
            </div>

            <div className="lg:col-span-5 rounded-xl border border-[#E0E5E2] bg-white p-5 flex flex-col">
              <h2 className="text-sm font-semibold text-[#111816]">Jobs by Delivery Stage</h2>
              <div className="mt-4 flex-1 min-h-[260px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={statusChartData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#EEF1EF" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#52605B' }} axisLine={false} tickLine={false} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#52605B' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        border: '1px solid #E0E5E2',
                        borderRadius: 8,
                        fontSize: 12,
                      }}
                    />
                    <Bar dataKey="count" fill="#1B5E3F" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-[#1B5E3F]" />
                <h2 className="text-sm font-semibold text-[#111816]">Operational Notifications</h2>
              </div>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">
                {notifications.filter((n) => !n.read).length} unread
              </span>
            </div>
            <div className="divide-y divide-[#EEF1EF]">
              {notifications.slice(0, 6).map((n) => (
                <div key={n.id} className="px-4 py-3 flex items-start justify-between gap-4 text-xs">
                  <div>
                    <p className={`font-medium ${n.read ? 'text-[#52605B]' : 'text-[#111816]'}`}>{n.title}</p>
                    <p className="mt-0.5 text-[#52605B]">{n.message}</p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono text-[#7A8782] tabular-nums">{formatTimestamp(n.createdAt)}</span>
                    {!n.read && n.id && (
                      <button
                        type="button"
                        onClick={() => markNotificationRead(n.id!)}
                        className="text-[#1B5E3F] font-medium hover:underline cursor-pointer"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {notifications.length === 0 && (
                <p className="p-4 text-xs text-[#52605B]">No notifications yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'orders' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-8 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#7A8782]" />
                <Input
                  className="pl-9"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search order ID, farmer, or customer…"
                />
              </div>
              <div className="sm:w-48">
                <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="all">All Statuses</option>
                  {Object.entries(JOB_STATUS_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F8FAF9] text-[#52605B] border-b border-[#E0E5E2]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Order ID</th>
                      <th className="px-4 py-2.5 font-medium">Pickup → Drop-off</th>
                      <th className="px-4 py-2.5 font-medium">Payment</th>
                      <th className="px-4 py-2.5 font-medium">Partner</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF1EF]">
                    {filteredJobs.map((job) => (
                      <tr key={job.orderId} className="hover:bg-[#F8FAF9]">
                        <td className="px-4 py-3 font-mono font-semibold text-[#111816]">{job.orderNumber}</td>
                        <td className="px-4 py-3 text-[#52605B] max-w-[200px] truncate">
                          {job.pickupName} → {job.dropoffName}
                        </td>
                        <td className="px-4 py-3 font-mono text-[#111816] tabular-nums">
                          {formatINR(job.totalAmount)} · {job.paymentMethod.toUpperCase()}
                        </td>
                        <td className="px-4 py-3 text-[#111816]">{job.assignedPartnerName || 'Unassigned'}</td>
                        <td className={`px-4 py-3 font-medium ${JOB_STATUS_TEXT_COLOR[job.status]}`}>
                          {JOB_STATUS_LABELS[job.status]}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {job.status !== 'delivered' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setSelectedJob(job);
                                setAssignPartnerId(job.assignedPartnerId || partners[0]?.uid || '');
                              }}
                            >
                              Assign
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filteredJobs.length === 0 && (
                <div className="p-8 text-center text-xs text-[#52605B]">
                  No delivery jobs match the current filter.
                </div>
              )}
            </div>

            {selectedJob && (
              <div className="rounded-xl border border-[#1B5E3F]/40 bg-[#EAF3EE]/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs">
                  <p className="font-semibold text-[#111816]">Assign partner for {selectedJob.orderNumber}</p>
                  <p className="text-[#52605B]">{selectedJob.pickupName} → {selectedJob.dropoffName}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Select
                    className="w-52"
                    value={assignPartnerId}
                    onChange={(e) => setAssignPartnerId(e.target.value)}
                  >
                    <option value="">Select partner…</option>
                    {partners.map((p) => (
                      <option key={p.uid} value={p.uid}>
                        {p.displayName} ({p.availability})
                      </option>
                    ))}
                  </Select>
                  <Button size="sm" disabled={busy || !assignPartnerId} onClick={handleAssignModal}>
                    Confirm
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setSelectedJob(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>

          <form
            onSubmit={handleCreateOrder}
            className="lg:col-span-4 rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-3 self-start"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-[#111816]">
              <Webhook className="h-4 w-4 text-[#1B5E3F]" />
              <span>Simulate E-Commerce Order</span>
            </div>
            <p className="text-xs text-[#52605B]">
              Passes through <span className="font-mono">/api/webhooks/order-created</span> validation before writing an idempotent delivery job.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <Input
                value={orderForm.orderId}
                onChange={(e) => setOrderForm({ ...orderForm, orderId: e.target.value })}
                placeholder="Order ID"
                required
              />
              <Input
                value={orderForm.orderNumber}
                onChange={(e) => setOrderForm({ ...orderForm, orderNumber: e.target.value })}
                placeholder="Order No."
                required
              />
            </div>
            <Select
              value={orderForm.paymentMethod}
              onChange={(e) =>
                setOrderForm({
                  ...orderForm,
                  paymentMethod: e.target.value as 'prepaid' | 'upi' | 'card' | 'cod',
                })
              }
            >
              <option value="upi">UPI (Paid)</option>
              <option value="prepaid">Prepaid (Paid)</option>
              <option value="card">Card (Paid)</option>
              <option value="cod">Cash on Delivery</option>
            </Select>
            <Input
              value={orderForm.pickupName}
              onChange={(e) => setOrderForm({ ...orderForm, pickupName: e.target.value })}
              placeholder="Farmer / Pickup Name"
              required
            />
            <Input
              value={orderForm.dropoffName}
              onChange={(e) => setOrderForm({ ...orderForm, dropoffName: e.target.value })}
              placeholder="Customer Name"
              required
            />
            <Input
              value={orderForm.itemsSummary}
              onChange={(e) => setOrderForm({ ...orderForm, itemsSummary: e.target.value })}
              placeholder="Items summary"
              required
            />
            <Input
              type="number"
              min="1"
              value={orderForm.totalAmount}
              onChange={(e) => setOrderForm({ ...orderForm, totalAmount: e.target.value })}
              placeholder="Total INR"
              required
            />
            <Button type="submit" className="w-full" disabled={busy}>
              Validate & Create Job
            </Button>
          </form>
        </div>
      )}

      {tab === 'fleet' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
              <div className="border-b border-[#E0E5E2] px-4 py-3">
                <h2 className="text-sm font-semibold text-[#111816]">Delivery Zones</h2>
              </div>
              <div className="divide-y divide-[#EEF1EF]">
                {zones.map((z) => (
                  <div key={z.id} className="px-4 py-3 flex items-baseline justify-between gap-4 text-xs">
                    <div>
                      <p className="font-medium text-[#111816]">{z.name}</p>
                      <p className="text-[#52605B]">{z.hubAddress}</p>
                    </div>
                    <span className="font-mono text-[#52605B] whitespace-nowrap tabular-nums">
                      {z.radiusKm} km · {z.slaMinutes}m
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <form onSubmit={handleCreateZone} className="rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-3">
              <h3 className="text-sm font-semibold text-[#111816]">Add Delivery Zone</h3>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  value={zoneForm.name}
                  onChange={(e) => setZoneForm({ ...zoneForm, name: e.target.value })}
                  placeholder="Zone name"
                  required
                />
                <Input
                  value={zoneForm.district}
                  onChange={(e) => setZoneForm({ ...zoneForm, district: e.target.value })}
                  placeholder="District"
                  required
                />
              </div>
              <Input
                value={zoneForm.hubAddress}
                onChange={(e) => setZoneForm({ ...zoneForm, hubAddress: e.target.value })}
                placeholder="Cold-chain hub address"
                required
              />
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="number"
                  step="any"
                  value={zoneForm.centerLat}
                  onChange={(e) => setZoneForm({ ...zoneForm, centerLat: e.target.value })}
                  placeholder="Latitude"
                  required
                />
                <Input
                  type="number"
                  step="any"
                  value={zoneForm.centerLng}
                  onChange={(e) => setZoneForm({ ...zoneForm, centerLng: e.target.value })}
                  placeholder="Longitude"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="number"
                  min="1"
                  max="200"
                  value={zoneForm.radiusKm}
                  onChange={(e) => setZoneForm({ ...zoneForm, radiusKm: e.target.value })}
                  placeholder="Radius (km)"
                  required
                />
                <Input
                  type="number"
                  min="15"
                  max="1440"
                  value={zoneForm.slaMinutes}
                  onChange={(e) => setZoneForm({ ...zoneForm, slaMinutes: e.target.value })}
                  placeholder="SLA (min)"
                  required
                />
              </div>
              <Button type="submit" disabled={busy}>
                Save Zone
              </Button>
            </form>
          </div>

          <div className="space-y-4">
            <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
              <div className="border-b border-[#E0E5E2] px-4 py-3">
                <h2 className="text-sm font-semibold text-[#111816]">Fleet Partners</h2>
              </div>
              <div className="divide-y divide-[#EEF1EF]">
                {partners.map((p) => (
                  <div key={p.uid} className="px-4 py-3 flex items-baseline justify-between gap-4 text-xs">
                    <div>
                      <p className="font-medium text-[#111816]">{p.displayName}</p>
                      <p className="text-[#52605B]">
                        {VEHICLE_LABELS[p.vehicleType]} · {p.vehicleNumber} · {p.zoneName || p.zoneId}
                      </p>
                    </div>
                    <span className="font-mono text-[#52605B] capitalize tabular-nums">
                      {p.availability} · {p.completedDeliveries} done
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <form onSubmit={handleCreatePartner} className="rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-3">
              <h3 className="text-sm font-semibold text-[#111816]">Onboard Delivery Partner</h3>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  value={partnerForm.displayName}
                  onChange={(e) => setPartnerForm({ ...partnerForm, displayName: e.target.value })}
                  placeholder="Full name"
                  required
                />
                <Input
                  type="email"
                  value={partnerForm.email}
                  onChange={(e) => setPartnerForm({ ...partnerForm, email: e.target.value })}
                  placeholder="Email address"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  value={partnerForm.phone}
                  onChange={(e) => setPartnerForm({ ...partnerForm, phone: e.target.value })}
                  placeholder="Phone"
                />
                <Input
                  value={partnerForm.vehicleNumber}
                  onChange={(e) => setPartnerForm({ ...partnerForm, vehicleNumber: e.target.value })}
                  placeholder="TN 09 EV 1234"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Select
                  value={partnerForm.vehicleType}
                  onChange={(e) => setPartnerForm({ ...partnerForm, vehicleType: e.target.value as VehicleType })}
                >
                  <option value="ev_van">EV Cargo Van</option>
                  <option value="cold_van">Cold-Chain Van</option>
                  <option value="mini_truck">Mini Truck</option>
                  <option value="ev_scooter">EV Scooter</option>
                </Select>
                <Select
                  value={partnerForm.zoneId}
                  onChange={(e) => setPartnerForm({ ...partnerForm, zoneId: e.target.value })}
                >
                  {zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </Select>
              </div>
              <Button type="submit" disabled={busy}>
                Add Partner
              </Button>
            </form>
          </div>
        </div>
      )}

      {tab === 'rbac' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center gap-2">
              <Shield className="h-4 w-4 text-[#1B5E3F]" />
              <h2 className="text-sm font-semibold text-[#111816]">Role-Based Access Control</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F8FAF9] text-[#52605B] border-b border-[#E0E5E2]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">User</th>
                    <th className="px-4 py-2.5 font-medium">Current Role</th>
                    <th className="px-4 py-2.5 font-medium text-right">Assign Role</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF1EF]">
                  {users.map((u) => (
                    <tr key={u.uid}>
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#111816]">{u.displayName}</p>
                        <p className="text-[#52605B]">{u.email}</p>
                      </td>
                      <td className="px-4 py-3 font-medium text-[#1B5E3F]">{ROLE_LABELS[u.role]}</td>
                      <td className="px-4 py-3 text-right">
                        <Select
                          className="w-44 inline-block"
                          value={u.role}
                          disabled={busy || u.uid === actor.uid}
                          onChange={(e) => {
                            const nextRole = e.target.value as UserRole;
                            setBusy(true);
                            updateUserRoleByAdmin(actor, u, nextRole)
                              .then(() => setBanner({ kind: 'ok', text: `Updated role for ${u.email}.` }))
                              .catch((err: unknown) =>
                                setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Role update failed.' }),
                              )
                              .finally(() => setBusy(false));
                          }}
                        >
                          {Object.entries(ROLE_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </Select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#111816]">Security Audit Logs</h2>
            </div>
            <div className="divide-y divide-[#EEF1EF] max-h-[420px] overflow-y-auto">
              {auditLogs.map((log) => (
                <div key={log.id} className="px-4 py-3 text-xs space-y-0.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono font-semibold text-[#111816]">{log.action}</span>
                    <span className="font-mono text-[#7A8782] tabular-nums">{formatTimestamp(log.createdAt)}</span>
                  </div>
                  <p className="text-[#52605B]">{log.details || `${log.targetType}/${log.targetId}`}</p>
                </div>
              ))}
              {auditLogs.length === 0 && (
                <p className="p-4 text-xs text-[#52605B]">No audit entries recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'integration' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#E0E5E2] bg-white p-5">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-[#111816]">
                  Production Uzhavan Direct Integration Kit
                </h2>
                <p className="mt-1 text-xs text-[#52605B]">
                  Deploy these standalone artifacts to connect your live E-Commerce Firebase project (
                  <span className="font-mono">uzhavan-direct-psi.vercel.app</span>) without modifying existing customer or farmer collections.
                </p>
              </div>
              {artifacts && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const filenameMap: Record<keyof IntegrationArtifacts, string> = {
                      cloudFunctions: 'index.ts',
                      trackingWidget: 'CustomerTrackingWidget.tsx',
                      firestoreRules: 'firestore.rules',
                      firestoreIndexes: 'firestore.indexes.json',
                      vercelConfig: 'vercel.json',
                    };
                    downloadFile(filenameMap[artifactView], artifacts[artifactView] || '');
                  }}
                >
                  <Download className="h-3.5 w-3.5" />
                  Download File
                </Button>
              )}
            </div>

            <div className="mt-4 flex flex-wrap gap-1 rounded-lg bg-[#EEF1EF] p-1">
              {(
                [
                  ['cloudFunctions', 'functions/src/index.ts'],
                  ['trackingWidget', 'CustomerTrackingWidget.tsx'],
                  ['firestoreRules', 'firestore.rules'],
                  ['firestoreIndexes', 'firestore.indexes.json'],
                  ['vercelConfig', 'vercel.json'],
                ] as Array<[keyof IntegrationArtifacts, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setArtifactView(key)}
                  className={`rounded-md px-3 py-1.5 font-mono text-xs whitespace-nowrap transition-colors cursor-pointer ${
                    artifactView === key
                      ? 'bg-white text-[#111816] shadow-xs'
                      : 'text-[#52605B] hover:text-[#111816]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="mt-4 rounded-lg border border-[#E0E5E2] bg-[#0F1715] p-4 overflow-x-auto max-h-[380px]">
              <div className="mb-2 flex items-center gap-2 text-xs text-[#9BB0A7]">
                <Code2 className="h-3.5 w-3.5" />
                <span>{artifactView}</span>
              </div>
              <pre className="font-mono text-xs leading-relaxed text-[#E7EFEA]">
                {artifacts?.[artifactView] || 'Loading artifact…'}
              </pre>
            </div>
          </div>

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3">
              <h3 className="text-sm font-semibold text-[#111816]">Recent Webhook & Order Sync Events</h3>
            </div>
            <div className="divide-y divide-[#EEF1EF]">
              {syncEvents.map((ev) => (
                <div key={ev.eventId} className="px-4 py-3 flex items-baseline justify-between gap-4 text-xs">
                  <div>
                    <span className="font-mono font-semibold text-[#111816]">{ev.orderNumber}</span>
                    <span className="mx-2 text-[#9AA6A1]">·</span>
                    <span className="text-[#1B5E3F] font-medium">{ev.direction.replace('_', ' ')}</span>
                    <span className="mx-2 text-[#9AA6A1]">·</span>
                    <span className="text-[#52605B]">{ev.summary}</span>
                  </div>
                  <span className="font-mono text-[#7A8782] tabular-nums whitespace-nowrap">
                    {ev.deliveryState}
                  </span>
                </div>
              ))}
              {syncEvents.length === 0 && (
                <p className="p-4 text-xs text-[#52605B]">
                  No webhook sync events yet in this server session. Create or update an order to test sync.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
