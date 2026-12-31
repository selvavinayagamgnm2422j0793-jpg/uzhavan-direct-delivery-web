import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Clock,
  MapPin,
  Navigation,
  PackageCheck,
  ShieldAlert,
  Truck,
  XCircle,
} from 'lucide-react';
import type {
  DeliveryConfirmation,
  DeliveryLocation,
  DeliveryPartner,
  DeliveryRequest,
  DeliveryZone,
  PartnerAvailability,
  UserProfile,
  VehicleType,
} from '../../types/delivery';
import {
  VEHICLE_LABELS,
  formatAddress,
  formatINR,
  formatItemsSummary,
  formatTimestamp,
  getStatusLabel,
  getStatusTextColor,
  getUserDisplayName,
} from '../../lib/utils';
import {
  acceptDeliveryRequestAtomic,
  rejectDeliveryRequestAtomic,
  requestDeliveryConfirmation,
  submitPartnerApplication,
  transitionDeliveryRequestStatus,
  updatePartnerAvailability,
  updatePartnerLiveLocation,
} from '../../lib/operationsApi';
import { LiveDispatchMap } from '../LiveDispatchMap';
import { Button, Input, Select } from '../ui/Button';
import { useAuth } from '../../context/AuthContext';

export function PartnerDashboard({
  actor,
  partnerProfile,
  requests,
  confirmations,
  zones,
  locations,
  isAdminPreview,
  initialBanner,
  initialError,
  onPartnerProfileUpdated,
}: {
  actor: UserProfile;
  partnerProfile: DeliveryPartner | null;
  requests: DeliveryRequest[];
  confirmations: Record<string, DeliveryConfirmation>;
  zones: DeliveryZone[];
  locations: DeliveryLocation[];
  isAdminPreview: boolean;
  initialBanner?: string | null;
  initialError?: string | null;
  onPartnerProfileUpdated: () => Promise<void>;
}) {
  const [selectedRequestId, setSelectedRequestId] = useState<string>('');
  const prevStatusesRef = useRef<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    initialBanner
      ? { kind: 'ok', text: initialBanner }
      : initialError
        ? { kind: 'error', text: initialError }
        : null,
  );
  const [avatarError, setAvatarError] = useState(false);

  useEffect(() => {
    if (initialBanner) {
      setFeedback({ kind: 'ok', text: initialBanner });
    } else if (initialError) {
      setFeedback({ kind: 'error', text: initialError });
    } else {
      setFeedback((prev) => (prev?.kind === 'error' ? null : prev));
    }
  }, [initialBanner, initialError]);

  // Notify partner in real time when a customer confirms receipt and marks an order Delivered.
  useEffect(() => {
    const prev = prevStatusesRef.current;
    const next: Record<string, string> = {};
    for (const req of requests) {
      const confStatus = confirmations[req.id]?.status;
      const effectiveKey = `${req.status}:${confStatus || ''}`;
      next[req.id] = effectiveKey;
      const old = prev[req.id];
      const wasActive = old && !old.startsWith('delivered:') && !old.endsWith(':confirmed');
      const isNowDelivered = req.status === 'delivered' || confStatus === 'confirmed';
      if (wasActive && isNowDelivered && (isAdminPreview || req.assignedPartnerId === actor.uid)) {
        setFeedback({
          kind: 'ok',
          text: `Customer confirmed receipt for ${req.sellerOrderNumber || req.orderNumber}. Status updated to Delivered.`,
        });
      }
    }
    prevStatusesRef.current = next;
  }, [requests, confirmations, actor.uid, isAdminPreview]);

  const {
    emailVerified,
    pendingPartnerDraft,
    clearPendingPartnerDraft,
    resendVerificationEmail,
    refreshEmailVerification,
  } = useAuth();

  const [applyForm, setApplyForm] = useState({
    fullName: pendingPartnerDraft?.fullName || partnerProfile?.fullName || getUserDisplayName(actor),
    phone: pendingPartnerDraft?.phone || partnerProfile?.phone || actor.phone || '',
    vehicleType: (pendingPartnerDraft?.vehicleType || partnerProfile?.vehicleType || 'bike') as VehicleType,
    vehicleNumber: pendingPartnerDraft?.vehicleNumber || partnerProfile?.vehicleNumber || '',
    district: pendingPartnerDraft?.district || partnerProfile?.district || '',
    state: pendingPartnerDraft?.state || partnerProfile?.state || 'Tamil Nadu',
    licenseNumber: pendingPartnerDraft?.licenseNumber || partnerProfile?.licenseNumber || '',
  });
  const [verifying, setVerifying] = useState(false);

  const isApproved = partnerProfile?.verificationStatus === 'approved';
  const canOperate = isAdminPreview || isApproved;

  const handleSendVerification = async () => {
    setVerifying(true);
    setFeedback(null);
    try {
      await resendVerificationEmail();
      setFeedback({
        kind: 'ok',
        text: `Verification email sent to ${actor.email}. Open the link in your inbox, then click "I've Verified My Email".`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not send verification email.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleCheckVerification = async () => {
    setVerifying(true);
    setFeedback(null);
    try {
      const ok = await refreshEmailVerification();
      setFeedback(
        ok
          ? { kind: 'ok', text: 'Email verified and login token refreshed. You can submit your application now.' }
          : { kind: 'error', text: 'Email is not verified yet. Please open the link sent to your inbox first.' },
      );
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to refresh verification status.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleApply = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const result = await submitPartnerApplication({
        userId: actor.uid,
        email: actor.email,
        fullName: applyForm.fullName,
        phone: applyForm.phone,
        vehicleType: applyForm.vehicleType,
        vehicleNumber: applyForm.vehicleNumber,
        district: applyForm.district,
        state: applyForm.state,
        licenseNumber: applyForm.licenseNumber,
      });
      clearPendingPartnerDraft();
      await onPartnerProfileUpdated();
      setFeedback({
        kind: 'ok',
        text: result.extendedFieldsSynced
          ? 'Application submitted successfully. Please wait for administrator approval.'
          : 'Application submitted to AgriMart Delivery Partner Approvals (pending admin review). Optional extended fields (email, vehicle number, license number) require publishing the updated Firestore rule.',
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to submit application.' });
    } finally {
      setBusy(false);
    }
  };

  const validStatuses = ['pending', 'approved', 'rejected', 'suspended'];
  const isIncompletePartnerDoc =
    Boolean(partnerProfile) && !validStatuses.includes(String(partnerProfile?.verificationStatus || ''));

  if (!isAdminPreview && (!partnerProfile || isIncompletePartnerDoc)) {
    return (
      <div className="max-w-lg mx-auto space-y-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#111816]">Delivery Partner Application</h1>
          <p className="mt-1 text-sm text-[#52605B]">
            {isIncompletePartnerDoc
              ? 'Your previous partner application is incomplete. Complete the required fields below and resubmit — your existing customer account and order history remain preserved.'
              : 'Submit your vehicle details to join the AgriMart delivery network. Your existing customer account and order history remain preserved, and admin approval is required before accepting shipments.'}
          </p>
        </div>
        {!emailVerified && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 space-y-2.5">
            <p className="font-medium">
              Email verification required before submitting to AgriMart ({actor.email}).
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="secondary" disabled={verifying} onClick={handleSendVerification}>
                Send Verification Email
              </Button>
              <Button type="button" size="sm" disabled={verifying} onClick={handleCheckVerification}>
                {verifying ? 'Checking…' : "I've Verified My Email"}
              </Button>
            </div>
          </div>
        )}
        {feedback && (
          <div
            className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
              feedback.kind === 'ok'
                ? 'border-[#BBD7C7] bg-[#EAF3EE] text-[#144930]'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {feedback.text}
          </div>
        )}
        <form onSubmit={handleApply} className="rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-3">
          <Input
            value={applyForm.fullName}
            onChange={(e) => setApplyForm({ ...applyForm, fullName: e.target.value })}
            placeholder="Full name"
            required
          />
          <Input
            type="email"
            value={actor.email}
            disabled
            className="bg-[#F6F7F6] text-[#52605B]"
            aria-label="Email address"
          />
          <Input
            value={applyForm.phone}
            onChange={(e) => setApplyForm({ ...applyForm, phone: e.target.value })}
            placeholder="Mobile number"
            required
          />
          <div className="grid grid-cols-2 gap-2">
            <Select
              value={applyForm.vehicleType}
              onChange={(e) => setApplyForm({ ...applyForm, vehicleType: e.target.value as VehicleType })}
            >
              <option value="bike">Bike / Two-Wheeler</option>
              <option value="ev_scooter">EV Scooter</option>
              <option value="ev_van">EV Cargo Van</option>
              <option value="van">Delivery Van</option>
              <option value="mini_truck">Mini Truck</option>
              <option value="cold_van">Cold-Chain Van</option>
            </Select>
            <Input
              value={applyForm.vehicleNumber}
              onChange={(e) => setApplyForm({ ...applyForm, vehicleNumber: e.target.value })}
              placeholder="Vehicle registration number"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Input
              value={applyForm.district}
              onChange={(e) => setApplyForm({ ...applyForm, district: e.target.value })}
              placeholder="District"
              required
            />
            <Input
              value={applyForm.state}
              onChange={(e) => setApplyForm({ ...applyForm, state: e.target.value })}
              placeholder="State"
              required
            />
          </div>
          <Input
            value={applyForm.licenseNumber}
            onChange={(e) => setApplyForm({ ...applyForm, licenseNumber: e.target.value })}
            placeholder="Driving license number (optional)"
          />
          <Button type="submit" disabled={busy || !emailVerified} className="w-full">
            {busy ? 'Submitting…' : 'Submit Application for Approval'}
          </Button>
        </form>
      </div>
    );
  }

  if (!isAdminPreview && partnerProfile && !isApproved) {
    const isPending = partnerProfile.verificationStatus === 'pending';
    return (
      <div className="max-w-lg mx-auto rounded-xl border border-[#E0E5E2] bg-white p-8 text-center space-y-3">
        {isPending ? (
          <Clock className="mx-auto h-8 w-8 text-amber-600" />
        ) : (
          <ShieldAlert className="mx-auto h-8 w-8 text-red-600" />
        )}
        <h1 className="text-lg font-semibold text-[#111816]">
          {isPending
            ? 'Application submitted successfully. Please wait for administrator approval.'
            : `Partner Account ${partnerProfile.verificationStatus}`}
        </h1>
        <p className="text-xs text-[#52605B] leading-relaxed">
          {isPending
            ? 'Your delivery partner application is saved in AgriMart and visible under Delivery Partner Approvals. You will be able to accept shipments once approved.'
            : 'Your account is currently not permitted to accept delivery orders. Please contact the administrator.'}
        </p>
        <div className="pt-2 text-xs text-[#52605B] font-mono">
          {partnerProfile.fullName} ·{' '}
          {partnerProfile.vehicleNumber ||
            (partnerProfile.vehicleType ? VEHICLE_LABELS[partnerProfile.vehicleType] : '—')}{' '}
          · {[partnerProfile.district, partnerProfile.state].filter(Boolean).join(', ') || partnerProfile.serviceArea || '—'}
        </div>
        <Button variant="secondary" size="sm" onClick={() => onPartnerProfileUpdated()}>
          Refresh Status
        </Button>
      </div>
    );
  }

  const availablePool = requests.filter(
    (r) => r.status === 'pending' && !r.assignedPartnerId && !(r.rejectedBy || []).includes(actor.uid),
  );
  const myActive = requests.filter(
    (r) =>
      (isAdminPreview || r.assignedPartnerId === actor.uid) &&
      r.status !== 'delivered' &&
      r.status !== 'cancelled' &&
      confirmations[r.id]?.status !== 'confirmed' &&
      r.assignedPartnerId !== null,
  );
  const myHistory = requests.filter(
    (r) =>
      (isAdminPreview || r.assignedPartnerId === actor.uid) &&
      (r.status === 'delivered' || r.status === 'cancelled' || confirmations[r.id]?.status === 'confirmed'),
  );

  const selectedRequest =
    myActive.find((r) => r.id === selectedRequestId) ||
    availablePool.find((r) => r.id === selectedRequestId) ||
    myActive[0] ||
    availablePool[0] ||
    myHistory[0] ||
    null;
  const selectedConfirmation = selectedRequest ? confirmations[selectedRequest.id] : undefined;

  const runAction = async (fn: () => Promise<void>, successMessage: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await fn();
      setFeedback({ kind: 'ok', text: successMessage });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update delivery status.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAvailability = async (next: PartnerAvailability) => {
    if (!partnerProfile) return;
    await runAction(
      () => updatePartnerAvailability(partnerProfile.userId, next),
      `Availability updated to ${next}.`,
    );
  };

  const handleRequestDeliveryConfirmation = async () => {
    if (!selectedRequest) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await requestDeliveryConfirmation(actor, selectedRequest);
      setFeedback({
        kind: 'ok',
        text:
          res.status === 'confirmed'
            ? `Customer already confirmed ${selectedRequest.sellerOrderNumber || selectedRequest.orderNumber}. Marked Delivered.`
            : res.alreadyRequested
              ? 'Waiting for Customer Confirmation.'
              : 'Delivery confirmation requested. Waiting for Customer Confirmation.',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to request delivery confirmation.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePublishGps = async () => {
    if (!selectedRequest) return;
    if (!('geolocation' in navigator)) {
      setFeedback({ kind: 'error', text: 'Browser geolocation is not available on this device.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await updatePartnerLiveLocation(
            actor.uid,
            selectedRequest.id,
            pos.coords.latitude,
            pos.coords.longitude,
            pos.coords.speed ? Math.round(pos.coords.speed * 3.6) : undefined,
            pos.coords.heading ?? undefined,
            { isAdmin: isAdminPreview },
          );
          setFeedback({
            kind: 'ok',
            text: `Live GPS published: ${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}`,
          });
        } catch (err) {
          setFeedback({ kind: 'error', text: err instanceof Error ? err.message : 'GPS update failed.' });
        } finally {
          setBusy(false);
        }
      },
      () => {
        setFeedback({
          kind: 'error',
          text: 'Location permission denied. Enable browser location services to share live GPS coordinates.',
        });
        setBusy(false);
      },
      { timeout: 6000 },
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-11 w-11 overflow-hidden rounded-full border border-[#E0E5E2] bg-[#EAF3EE] shrink-0">
            {!avatarError ? (
              <img
                src="/src/assets/images/avatar_partner_1797739183274.jpg"
                alt="Delivery partner profile"
                referrerPolicy="no-referrer"
                onError={() => setAvatarError(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[#1B5E3F]">
                <Truck className="h-5 w-5" />
              </div>
            )}
          </div>
          <div>
            <h1 className="text-xl font-semibold text-[#111816]">
              {partnerProfile ? partnerProfile.fullName : getUserDisplayName(actor)}
            </h1>
            <p className="text-xs text-[#52605B]">
              {partnerProfile
                ? `${partnerProfile.vehicleType ? VEHICLE_LABELS[partnerProfile.vehicleType] || partnerProfile.vehicleType : 'Partner'} · ${partnerProfile.vehicleNumber || 'Approved'} · ${[partnerProfile.district, partnerProfile.state].filter(Boolean).join(', ') || partnerProfile.serviceArea || 'Active'}`
                : 'Partner Dispatch Preview (Admin)'}
            </p>
          </div>
        </div>

        {partnerProfile && isApproved && (
          <div className="inline-flex items-center gap-1 rounded-lg bg-[#EEF1EF] p-1 self-start md:self-auto">
            {(['available', 'busy', 'offline'] as PartnerAvailability[]).map((state) => (
              <button
                key={state}
                type="button"
                disabled={busy}
                onClick={() => handleAvailability(state)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize whitespace-nowrap transition-colors cursor-pointer ${
                  partnerProfile.availability === state
                    ? 'bg-white text-[#111816] shadow-xs'
                    : 'text-[#52605B] hover:text-[#111816]'
                }`}
              >
                {state}
              </button>
            ))}
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.kind === 'ok'
              ? 'border-[#BBD7C7] bg-[#EAF3EE] text-[#144930]'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#111816]">Available Shipments</h2>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">{availablePool.length}</span>
            </div>
            {availablePool.length === 0 ? (
              <p className="p-5 text-xs text-[#52605B]">No open shipments waiting for pickup.</p>
            ) : (
              <div className="divide-y divide-[#EEF1EF]">
                {availablePool.map((req) => (
                  <div key={req.id} className="px-4 py-3 space-y-2 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono font-semibold text-[#111816]">
                        {req.sellerOrderNumber || req.orderNumber}
                      </span>
                      <span className="font-mono text-[#1B5E3F] tabular-nums">{formatINR(req.orderTotal)}</span>
                    </div>
                    <p className="text-[#52605B]">
                      {req.storeName} → {req.customerName}
                    </p>
                    <p className="text-[11px] text-[#7A8782]">{formatAddress(req.deliveryAddress)}</p>
                    {partnerProfile && canOperate && (
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => acceptDeliveryRequestAtomic(actor, partnerProfile, req),
                            `Accepted shipment ${req.sellerOrderNumber || req.orderNumber}.`,
                          )
                        }
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Accept Shipment
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#111816]">Active Assignments</h2>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">{myActive.length}</span>
            </div>
            {myActive.length === 0 ? (
              <div className="p-5 text-xs text-[#52605B]">No active shipments assigned right now.</div>
            ) : (
              <div className="divide-y divide-[#EEF1EF]">
                {myActive.map((req) => (
                  <button
                    key={req.id}
                    type="button"
                    onClick={() => {
                      setSelectedRequestId(req.id);
                      setFeedback((prev) => (prev?.kind === 'error' ? null : prev));
                    }}
                    className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                      selectedRequest?.id === req.id ? 'bg-[#EAF3EE]/60' : 'hover:bg-[#F8FAF9]'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-[#111816]">
                        {req.sellerOrderNumber || req.orderNumber}
                      </span>
                      <span className={`text-xs font-medium ${getStatusTextColor(req.status)}`}>
                        {confirmations[req.id]?.status === 'awaiting_customer'
                          ? 'Awaiting Confirmation'
                          : getStatusLabel(req.status)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#52605B] truncate">
                      {req.storeName} → {req.customerName}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedRequest &&
            selectedRequest.assignedPartnerId &&
            selectedRequest.status !== 'delivered' &&
            selectedRequest.status !== 'cancelled' && (
              <div className="rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-4">
                <div className="flex items-baseline justify-between border-b border-[#E0E5E2] pb-3">
                  <div>
                    <h3 className="text-base font-semibold text-[#111816]">
                      {selectedRequest.sellerOrderNumber || selectedRequest.orderNumber}
                    </h3>
                    <p className="text-xs text-[#52605B]">{formatItemsSummary(selectedRequest.items)}</p>
                  </div>
                  <span className={`text-xs font-semibold ${getStatusTextColor(selectedRequest.status)}`}>
                    {getStatusLabel(selectedRequest.status)}
                  </span>
                </div>

                <div className="space-y-2 text-xs text-[#52605B]">
                  <p>
                    <strong className="text-[#111816]">Pickup:</strong> {selectedRequest.storeName} ·{' '}
                    {formatAddress(selectedRequest.pickupAddress)}
                  </p>
                  <p>
                    <strong className="text-[#111816]">Drop-off:</strong> {selectedRequest.customerName} ·{' '}
                    {formatAddress(selectedRequest.deliveryAddress)}
                  </p>
                  <p>
                    <strong className="text-[#111816]">Payment:</strong>{' '}
                    <span className="uppercase font-mono">
                      {selectedRequest.paymentMethod} · {selectedRequest.paymentStatus}
                    </span>{' '}
                    ({formatINR(selectedRequest.orderTotal)})
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium text-[#7A8782]">
                  {(
                    [
                      ['accepted', 'Accepted'],
                      ['pickup_confirmed', 'Pickup Confirmed'],
                      ['picked_up', 'Picked Up'],
                      ['out_for_delivery', 'Out for Delivery'],
                      ['delivered', 'Delivered'],
                    ] as const
                  ).map(([stepKey, label], idx) => {
                    const order = ['pending', 'accepted', 'pickup_confirmed', 'picked_up', 'out_for_delivery', 'delivered'];
                    const curIdx = order.indexOf(selectedRequest.status);
                    const stepIdx = order.indexOf(stepKey);
                    const isCurrent = curIdx === stepIdx;
                    const isDone = curIdx > stepIdx;
                    return (
                      <span key={stepKey} className="inline-flex items-center gap-1.5">
                        {idx > 0 && <span className="text-[#C8D0CC]">→</span>}
                        <span
                          className={
                            isCurrent
                              ? 'text-[#1B5E3F] font-semibold'
                              : isDone
                                ? 'text-[#3F6E58]'
                                : 'text-[#9AA6A1]'
                          }
                        >
                          {label}
                        </span>
                      </span>
                    );
                  })}
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  {selectedRequest.status === 'partner_assigned' && partnerProfile && (
                    <>
                      <Button
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => acceptDeliveryRequestAtomic(actor, partnerProfile, selectedRequest),
                            'Shipment accepted.',
                          )
                        }
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Accept
                      </Button>
                      <Button
                        variant="danger"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () =>
                              rejectDeliveryRequestAtomic(
                                actor,
                                selectedRequest,
                                'Partner declined assignment; returned to queue.',
                              ),
                            'Shipment returned to pending assignment queue.',
                          )
                        }
                      >
                        <XCircle className="h-4 w-4" />
                        Decline
                      </Button>
                    </>
                  )}

                  {selectedRequest.status === 'accepted' && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () =>
                            transitionDeliveryRequestStatus(
                              actor,
                              selectedRequest,
                              'pickup_confirmed',
                              'Pickup confirmed at farmer location.',
                            ),
                          'Pickup confirmed.',
                        )
                      }
                    >
                      <PackageCheck className="h-4 w-4" />
                      Confirm Pickup
                    </Button>
                  )}

                  {selectedRequest.status === 'pickup_confirmed' && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () =>
                            transitionDeliveryRequestStatus(
                              actor,
                              selectedRequest,
                              'picked_up',
                              'Produce picked up from farmer.',
                            ),
                          'Marked Picked Up.',
                        )
                      }
                    >
                      <PackageCheck className="h-4 w-4" />
                      Mark Picked Up
                    </Button>
                  )}

                  {selectedRequest.status === 'picked_up' && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () =>
                            transitionDeliveryRequestStatus(
                              actor,
                              selectedRequest,
                              'out_for_delivery',
                              'Departed pickup location; out for delivery to customer.',
                            ),
                          'Marked Out for Delivery.',
                        )
                      }
                    >
                      <Truck className="h-4 w-4" />
                      Out for Delivery
                    </Button>
                  )}

                  {['accepted', 'pickup_confirmed', 'picked_up', 'out_for_delivery'].includes(
                    selectedRequest.status,
                  ) && (
                    <Button variant="secondary" disabled={busy} onClick={handlePublishGps}>
                      <Navigation className="h-4 w-4" />
                      Share Live GPS
                    </Button>
                  )}
                </div>

                {selectedRequest.status === 'out_for_delivery' && (
                  <div className="border-t border-[#E0E5E2] pt-4 space-y-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#111816]">
                      <CheckCircle2 className="h-4 w-4 text-[#1B5E3F]" />
                      <span>Customer Delivery Confirmation</span>
                    </div>
                    {selectedConfirmation?.status === 'awaiting_customer' ? (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2.5">
                        <Clock className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                        <div className="space-y-0.5">
                          <p className="font-semibold">Waiting for Customer Confirmation</p>
                          <p className="text-[11px] text-amber-800">
                            Requested {formatTimestamp(selectedConfirmation.requestedAt)}. This order will automatically move to Delivered once the customer confirms receipt in AgriMart.
                          </p>
                        </div>
                      </div>
                    ) : selectedConfirmation?.status === 'confirmed' ? (
                      <div className="rounded-lg border border-[#BBD7C7] bg-[#EAF3EE] px-3.5 py-2.5 text-xs text-[#144930] font-medium flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>Delivered — customer confirmed receipt.</span>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <p className="text-xs text-[#52605B]">
                          After handing over the order, request confirmation from the customer. Only the customer can confirm receipt to mark the order Delivered.
                        </p>
                        {isApproved && selectedRequest.assignedPartnerId === actor.uid && (
                          <Button disabled={busy} onClick={handleRequestDeliveryConfirmation}>
                            <CheckCircle2 className="h-4 w-4" />
                            Request Delivery Confirmation
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
        </div>

        <div className="lg:col-span-7 space-y-6">
          <LiveDispatchMap
            zones={zones}
            requests={selectedRequest ? [selectedRequest] : myActive}
            locations={locations}
            selectedRequest={selectedRequest}
            heightClassName="h-[360px]"
          />

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#111816]">Delivery History</h2>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">{myHistory.length}</span>
            </div>
            {myHistory.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#52605B]">
                <MapPin className="mx-auto h-5 w-5 text-[#9AA6A1]" />
                <p className="mt-2">Completed and cancelled shipments appear here.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F8FAF9] text-[#52605B] border-b border-[#E0E5E2]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Shipment</th>
                      <th className="px-4 py-2.5 font-medium">Customer</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium text-right">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF1EF]">
                    {myHistory.map((req) => {
                      const displayStatus =
                        confirmations[req.id]?.status === 'confirmed' ? 'delivered' : req.status;
                      return (
                        <tr key={req.id} className="hover:bg-[#F8FAF9]">
                          <td className="px-4 py-2.5 font-mono font-medium text-[#111816]">
                            {req.sellerOrderNumber || req.orderNumber}
                          </td>
                          <td className="px-4 py-2.5 text-[#111816]">{req.customerName}</td>
                          <td className={`px-4 py-2.5 font-medium ${getStatusTextColor(displayStatus)}`}>
                            {getStatusLabel(displayStatus)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-[#52605B] tabular-nums">
                            {formatTimestamp(confirmations[req.id]?.confirmedAt || req.updatedAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
