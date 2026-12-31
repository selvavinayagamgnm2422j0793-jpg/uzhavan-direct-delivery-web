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
  CheckCircle2,
  Code2,
  Download,
  RefreshCw,
  Search,
  Shield,
  XCircle,
} from 'lucide-react';
import type {
  AppNotification,
  AuditLog,
  DeliveryLocation,
  DeliveryPartner,
  DeliveryRequest,
  DeliveryZone,
  UserProfile,
  UserRole,
} from '../../types/delivery';
import {
  DELIVERY_STATUS_LABELS,
  ROLE_LABELS,
  VEHICLE_LABELS,
  VERIFICATION_LABELS,
  VERIFICATION_TEXT_COLOR,
  formatAddress,
  formatINR,
  formatItemsSummary,
  formatTimestamp,
  getStatusLabel,
  getStatusTextColor,
  getUserDisplayName,
} from '../../lib/utils';
import {
  assignPartnerToRequest,
  createDeliveryZone,
  markNotificationRead,
  reconcileConfirmedOrders,
  updatePartnerVerificationStatus,
  updateUserRoleByAdmin,
} from '../../lib/operationsApi';
import {
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID,
  getAuthBearerHeaders,
} from '../../lib/firebase';
import { LiveDispatchMap } from '../LiveDispatchMap';
import { Button, Input, Select } from '../ui/Button';

type AdminTab = 'overview' | 'orders' | 'partners' | 'zones' | 'rbac' | 'integration';

interface IntegrationArtifacts {
  cloudFunctions: string;
  trackingWidget: string;
  firestoreRules: string;
  firestoreIndexes: string;
  vercelConfig: string;
}

export function AdminDashboard({
  actor,
  requests,
  partners,
  zones,
  locations,
  users,
  notifications,
  auditLogs,
}: {
  actor: UserProfile;
  requests: DeliveryRequest[];
  partners: DeliveryPartner[];
  zones: DeliveryZone[];
  locations: DeliveryLocation[];
  users: UserProfile[];
  notifications: AppNotification[];
  auditLogs: AuditLog[];
}) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedRequest, setSelectedRequest] = useState<DeliveryRequest | null>(null);
  const [assignPartnerId, setAssignPartnerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [zoneForm, setZoneForm] = useState({
    name: '',
    district: '',
    hubAddress: '',
    centerLat: '',
    centerLng: '',
    radiusKm: '20',
    slaMinutes: '60',
  });

  const [artifacts, setArtifacts] = useState<IntegrationArtifacts | null>(null);
  const [artifactView, setArtifactView] = useState<keyof IntegrationArtifacts>('firestoreRules');
  const [syncEvents, setSyncEvents] = useState<
    Array<{ eventId: string; orderNumber: string; direction: string; status: string; deliveryState: string; timestamp: string; summary: string }>
  >([]);

  useEffect(() => {
    if (tab !== 'integration') return;
    let active = true;
    (async () => {
      const headers = await getAuthBearerHeaders();
      fetch('/api/integration/artifacts', { headers })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: IntegrationArtifacts | null) => {
          if (active && d) setArtifacts(d);
        })
        .catch(() => {});
      fetch('/api/ecommerce/sync-events', { headers })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { events?: typeof syncEvents } | null) => {
          if (active && d?.events) setSyncEvents(d.events);
        })
        .catch(() => {});
    })();
    return () => {
      active = false;
    };
  }, [tab]);

  const approvedPartners = partners.filter((p) => p.verificationStatus === 'approved');
  const pendingPartners = partners.filter((p) => p.verificationStatus === 'pending');

  const filteredRequests = requests.filter((req) => {
    const matchesStatus =
      statusFilter === 'all' ||
      req.status === statusFilter ||
      (statusFilter === 'picked_up' && req.status === 'pickup_confirmed');
    const q = search.trim().toLowerCase();
    const matchesQuery =
      !q ||
      req.orderId.toLowerCase().includes(q) ||
      (req.orderNumber || '').toLowerCase().includes(q) ||
      (req.sellerOrderNumber || '').toLowerCase().includes(q) ||
      (req.customerName || '').toLowerCase().includes(q) ||
      (req.storeName || '').toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  const completedDeliveries = requests.filter((r) => r.status === 'delivered');
  const deliveredOrderValue = completedDeliveries.reduce((sum, r) => sum + Number(r.orderTotal || 0), 0);

  const statusChartData = [
    { name: 'Confirmed', count: requests.filter((r) => r.status === 'order_confirmed').length },
    { name: 'Pending', count: requests.filter((r) => r.status === 'pending').length },
    { name: 'Assigned', count: requests.filter((r) => r.status === 'partner_assigned').length },
    { name: 'Accepted', count: requests.filter((r) => r.status === 'accepted').length },
    { name: 'Picked Up', count: requests.filter((r) => r.status === 'picked_up' || r.status === 'pickup_confirmed').length },
    { name: 'Transit', count: requests.filter((r) => r.status === 'out_for_delivery').length },
    { name: 'Delivered', count: completedDeliveries.length },
    { name: 'Cancelled', count: requests.filter((r) => r.status === 'cancelled').length },
  ];

  const handleReconcile = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const result = await reconcileConfirmedOrders(actor);
      setBanner({
        kind: 'ok',
        text: `Reconciliation complete: checked ${result.checked} seller orders, created ${result.created} missing delivery requests, backfilled ${result.assignmentsBackfilled} accepted assignments, ${result.alreadySynced} already synced, ${result.skippedIneligible} ineligible/cancelled.`,
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to reconcile confirmed orders.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAssignModal = async () => {
    if (!selectedRequest || !assignPartnerId) return;
    const partner = approvedPartners.find((p) => (p.userId || p.id) === assignPartnerId);
    if (!partner) {
      setBanner({ kind: 'error', text: 'Select an approved delivery partner.' });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      await assignPartnerToRequest(actor, selectedRequest, partner);
      setBanner({
        kind: 'ok',
        text: `Assigned ${selectedRequest.sellerOrderNumber || selectedRequest.orderNumber} to ${partner.fullName}.`,
      });
      setSelectedRequest(null);
      setAssignPartnerId('');
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Assignment failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePartnerStatus = async (partner: DeliveryPartner, nextStatus: 'approved' | 'rejected' | 'suspended') => {
    setBusy(true);
    setBanner(null);
    try {
      await updatePartnerVerificationStatus(actor, partner, nextStatus);
      setBanner({
        kind: 'ok',
        text: `Updated ${partner.fullName} verification status to ${VERIFICATION_LABELS[nextStatus]}.`,
      });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to update partner status.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateZone = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setBanner(null);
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
      setZoneForm({
        name: '',
        district: '',
        hubAddress: '',
        centerLat: '',
        centerLng: '',
        radiusKm: '20',
        slaMinutes: '60',
      });
      setBanner({ kind: 'ok', text: 'Delivery zone created.' });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to create zone.' });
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
            Database <span className="font-mono text-xs text-[#111816]">{FIRESTORE_DATABASE_ID}</span>
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="secondary" disabled={busy} onClick={handleReconcile}>
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            Reconcile AgriMart Orders
          </Button>
        </div>
      </div>

      <div className="inline-flex items-center gap-1 rounded-lg bg-[#EEF1EF] p-1 overflow-x-auto max-w-full">
        {(
          [
            ['overview', 'Overview'],
            ['orders', `Shipments (${requests.length})`],
            ['partners', `Partners (${pendingPartners.length} pending)`],
            ['zones', 'Delivery Zones'],
            ['rbac', 'Roles & Audit'],
            ['integration', 'AgriMart Integration'],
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
          <div className="grid grid-cols-2 lg:grid-cols-5 border border-[#E0E5E2] rounded-xl bg-white divide-y lg:divide-y-0 lg:divide-x divide-[#E0E5E2]">
            <div className="p-5">
              <p className="text-xs text-[#52605B]">Total Jobs</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#111816] tabular-nums">{requests.length}</p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#52605B]">Pending Assignment</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
                {requests.filter((r) => r.status === 'pending' || r.status === 'order_confirmed').length}
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#52605B]">Active Partners</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#1B5E3F] tabular-nums">
                {approvedPartners.length}
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#52605B]">Completed Deliveries</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                {completedDeliveries.length}
              </p>
            </div>
            <div className="p-5 col-span-2 lg:col-span-1">
              <p className="text-xs text-[#52605B]">Delivered Order Value</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#111816] tabular-nums">
                {formatINR(deliveredOrderValue)}
              </p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <LiveDispatchMap
                zones={zones}
                requests={requests}
                locations={locations}
                heightClassName="h-[360px]"
              />
            </div>

            <div className="lg:col-span-5 rounded-xl border border-[#E0E5E2] bg-white p-5 flex flex-col">
              <h2 className="text-sm font-semibold text-[#111816]">Delivery Status Distribution</h2>
              <div className="mt-4 flex-1 min-h-[260px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={statusChartData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#EEF1EF" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#52605B' }} axisLine={false} tickLine={false} />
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
                <h2 className="text-sm font-semibold text-[#111816]">Real-Time Notifications</h2>
              </div>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">
                {notifications.filter((n) => !n.read).length} unread
              </span>
            </div>
            <div className="divide-y divide-[#EEF1EF]">
              {notifications.slice(0, 8).map((n) => (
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
                <p className="p-5 text-xs text-[#52605B]">No notifications recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'orders' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#7A8782]" />
              <Input
                className="pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search order ID, shipment ID, farmer, or customer…"
              />
            </div>
            <div className="sm:w-52">
              <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">All Delivery Statuses</option>
                <option value="order_confirmed">{DELIVERY_STATUS_LABELS.order_confirmed}</option>
                <option value="pending">{DELIVERY_STATUS_LABELS.pending}</option>
                <option value="partner_assigned">{DELIVERY_STATUS_LABELS.partner_assigned}</option>
                <option value="accepted">{DELIVERY_STATUS_LABELS.accepted}</option>
                <option value="picked_up">{DELIVERY_STATUS_LABELS.picked_up}</option>
                <option value="out_for_delivery">{DELIVERY_STATUS_LABELS.out_for_delivery}</option>
                <option value="delivered">{DELIVERY_STATUS_LABELS.delivered}</option>
                <option value="cancelled">{DELIVERY_STATUS_LABELS.cancelled}</option>
              </Select>
            </div>
          </div>

          {selectedRequest && (
            <div className="rounded-xl border border-[#1B5E3F]/40 bg-[#EAF3EE]/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs">
                <p className="font-semibold text-[#111816]">
                  Assign approved partner for {selectedRequest.orderNumber} ({selectedRequest.sellerOrderNumber})
                </p>
                <p className="text-[#52605B]">
                  {selectedRequest.storeName} → {selectedRequest.customerName}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Select
                  className="w-60"
                  value={assignPartnerId}
                  onChange={(e) => setAssignPartnerId(e.target.value)}
                >
                  <option value="">Select approved partner…</option>
                  {approvedPartners.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      {p.fullName} ({p.phone || p.serviceArea || 'Approved'})
                    </option>
                  ))}
                </Select>
                <Button size="sm" disabled={busy || !assignPartnerId} onClick={handleAssignModal}>
                  Confirm
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelectedRequest(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F8FAF9] text-[#52605B] border-b border-[#E0E5E2]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Order / Shipment</th>
                    <th className="px-4 py-2.5 font-medium">Farmer Pickup</th>
                    <th className="px-4 py-2.5 font-medium">Customer Delivery</th>
                    <th className="px-4 py-2.5 font-medium">Products</th>
                    <th className="px-4 py-2.5 font-medium">Amount &amp; Payment</th>
                    <th className="px-4 py-2.5 font-medium">Partner</th>
                    <th className="px-4 py-2.5 font-medium">Delivery Status</th>
                    <th className="px-4 py-2.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF1EF]">
                  {filteredRequests.map((req) => (
                    <tr key={req.id} className="hover:bg-[#F8FAF9] align-top">
                      <td className="px-4 py-3 font-mono whitespace-nowrap">
                        <p className="font-semibold text-[#111816]">{req.orderNumber || req.orderId}</p>
                        <p className="text-[11px] text-[#52605B]">{req.sellerOrderNumber || req.sellerOrderId}</p>
                        {req.shipmentId && <p className="text-[10px] text-[#7A8782]">{req.shipmentId}</p>}
                      </td>
                      <td className="px-4 py-3 max-w-[190px]">
                        <p className="font-medium text-[#111816]">{req.storeName || '—'}</p>
                        <p className="text-[11px] text-[#52605B]">{formatAddress(req.pickupAddress)}</p>
                      </td>
                      <td className="px-4 py-3 max-w-[190px]">
                        <p className="font-medium text-[#111816]">{req.customerName || '—'}</p>
                        <p className="text-[11px] text-[#52605B]">{formatAddress(req.deliveryAddress)}</p>
                      </td>
                      <td className="px-4 py-3 text-[#52605B] max-w-[200px]">
                        {formatItemsSummary(req.items)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <p className="font-mono font-semibold text-[#111816] tabular-nums">
                          {formatINR(req.orderTotal)}
                        </p>
                        <p className="text-[11px] text-[#52605B] uppercase">
                          {req.paymentMethod} · {req.paymentStatus}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-[#111816] whitespace-nowrap">
                        {req.assignedPartnerName || 'Unassigned'}
                      </td>
                      <td className={`px-4 py-3 font-medium whitespace-nowrap ${getStatusTextColor(req.status)}`}>
                        {getStatusLabel(req.status)}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {req.status !== 'delivered' && req.status !== 'cancelled' && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={approvedPartners.length === 0}
                            onClick={() => {
                              setSelectedRequest(req);
                              setAssignPartnerId(req.assignedPartnerId || approvedPartners[0]?.userId || '');
                            }}
                          >
                            {req.assignedPartnerId ? 'Reassign' : 'Assign'}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {filteredRequests.length === 0 && (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-[#111816]">No real delivery requests found</p>
                <p className="text-xs text-[#52605B]">
                  New confirmed AgriMart orders appear here automatically. Click &ldquo;Reconcile AgriMart Orders&rdquo; above
                  to import any confirmed seller orders missing a delivery request.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'partners' && (
        <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
          <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#111816]">Registered Delivery Partners</h2>
              <p className="text-xs text-[#52605B]">
                Only genuine Firestore records synced with AgriMart&apos;s Admin Dashboard.
              </p>
            </div>
            <span className="font-mono text-xs text-[#52605B] tabular-nums">
              {approvedPartners.length} approved · {pendingPartners.length} pending
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F8FAF9] text-[#52605B] border-b border-[#E0E5E2]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Partner</th>
                  <th className="px-4 py-2.5 font-medium">Contact</th>
                  <th className="px-4 py-2.5 font-medium">Vehicle</th>
                  <th className="px-4 py-2.5 font-medium">Service Area</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">Approval Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF1EF]">
                {partners.map((p) => (
                  <tr key={p.id || p.userId} className="hover:bg-[#F8FAF9]">
                    <td className="px-4 py-3">
                      <p className="font-medium text-[#111816]">{p.fullName}</p>
                      <p className="font-mono text-[11px] text-[#7A8782]">{p.userId}</p>
                    </td>
                    <td className="px-4 py-3 text-[#52605B]">
                      <p>{p.phone || '—'}</p>
                      {p.email && <p className="text-[11px]">{p.email}</p>}
                    </td>
                    <td className="px-4 py-3 text-[#52605B]">
                      {p.vehicleType ? VEHICLE_LABELS[p.vehicleType] || p.vehicleType : '—'}
                      {p.vehicleNumber ? ` · ${p.vehicleNumber}` : ''}
                    </td>
                    <td className="px-4 py-3 text-[#52605B]">
                      {[p.district, p.state].filter(Boolean).join(', ') || p.serviceArea || p.zoneName || '—'}
                    </td>
                    <td className={`px-4 py-3 font-medium ${VERIFICATION_TEXT_COLOR[p.verificationStatus] || 'text-[#52605B]'}`}>
                      {VERIFICATION_LABELS[p.verificationStatus] || p.verificationStatus}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      {p.verificationStatus !== 'approved' && (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handlePartnerStatus(p, 'approved')}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve
                        </Button>
                      )}
                      {p.verificationStatus === 'pending' && (
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={() => handlePartnerStatus(p, 'rejected')}
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Reject
                        </Button>
                      )}
                      {p.verificationStatus === 'approved' && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => handlePartnerStatus(p, 'suspended')}
                        >
                          Suspend
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {partners.length === 0 && (
            <div className="p-10 text-center space-y-1">
              <p className="text-sm font-medium text-[#111816]">No registered delivery partners yet</p>
              <p className="text-xs text-[#52605B]">
                Delivery partners register via the &ldquo;Register Partner&rdquo; tab on the sign-in screen and appear here for approval.
              </p>
            </div>
          )}
        </div>
      )}

      {tab === 'zones' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#111816]">Delivery Zones (Optional)</h2>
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
              {zones.length === 0 && (
                <p className="p-5 text-xs text-[#52605B]">No delivery zones configured yet.</p>
              )}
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
              placeholder="Hub address"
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
                        <p className="font-medium text-[#111816]">{getUserDisplayName(u)}</p>
                        <p className="text-[#52605B]">{u.email}</p>
                      </td>
                      <td className="px-4 py-3 font-medium text-[#1B5E3F]">
                        {ROLE_LABELS[u.role] || u.role}
                      </td>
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
                                setBanner({
                                  kind: 'error',
                                  text: err instanceof Error ? err.message : 'Role update failed.',
                                }),
                              )
                              .finally(() => setBusy(false));
                          }}
                        >
                          <option value="admin">Admin</option>
                          <option value="delivery_manager">Delivery Manager</option>
                          <option value="delivery">Delivery Partner</option>
                          <option value="farmer">Farmer</option>
                          <option value="customer">Customer</option>
                        </Select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {users.length === 0 && (
              <p className="p-5 text-xs text-[#52605B]">No users loaded.</p>
            )}
          </div>

          <div className="lg:col-span-5 rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#111816]">Audit Logs</h2>
            </div>
            <div className="divide-y divide-[#EEF1EF] max-h-[420px] overflow-y-auto">
              {auditLogs.map((log) => (
                <div key={log.id} className="px-4 py-3 text-xs space-y-0.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono font-semibold text-[#111816]">{log.action}</span>
                    <span className="font-mono text-[#7A8782] tabular-nums">{formatTimestamp(log.createdAt)}</span>
                  </div>
                  <p className="text-[#52605B]">{log.summary || `${log.entityType}/${log.entityId}`}</p>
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
                <h2 className="text-base font-semibold text-[#111816]">AgriMart Shared Integration Artifacts</h2>
                <p className="mt-1 text-xs text-[#52605B]">
                  Review and deploy these artifacts to project <span className="font-mono">{FIREBASE_PROJECT_ID}</span>{' '}
                  (database <span className="font-mono">{FIRESTORE_DATABASE_ID}</span>, region <span className="font-mono">asia-south1</span>).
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
                  ['firestoreRules', 'firestore.rules'],
                  ['cloudFunctions', 'functions/src/index.ts'],
                  ['firestoreIndexes', 'firestore.indexes.json'],
                  ['trackingWidget', 'CustomerTrackingWidget.tsx'],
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
              <h3 className="text-sm font-semibold text-[#111816]">Recent Sync Events</h3>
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
                <p className="p-4 text-xs text-[#52605B]">No webhook sync events recorded in this session.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
