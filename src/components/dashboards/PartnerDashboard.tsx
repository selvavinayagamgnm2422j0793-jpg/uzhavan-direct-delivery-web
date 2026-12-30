import { useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  MapPin,
  Navigation,
  PackageCheck,
  Truck,
  XCircle,
} from 'lucide-react';
import type {
  DeliveryJob,
  DeliveryLocation,
  DeliveryPartner,
  DeliveryZone,
  PartnerAvailability,
  UserProfile,
} from '../../types/delivery';
import {
  JOB_STATUS_LABELS,
  JOB_STATUS_TEXT_COLOR,
  VEHICLE_LABELS,
  formatINR,
  formatTimestamp,
} from '../../lib/utils';
import {
  generateJobOtp,
  transitionJobStatus,
  updatePartnerAvailability,
  updatePartnerLiveLocation,
  verifyJobOtp,
} from '../../lib/operationsApi';
import { LiveDispatchMap } from '../LiveDispatchMap';
import { Button, Input } from '../ui/Button';
import { AgriMartOrders } from './AgriMartOrders';

export function PartnerDashboard({
  actor,
  jobs,
  partners,
  zones,
  locations,
  isAdminPreview,
}: {
  actor: UserProfile;
  jobs: DeliveryJob[];
  partners: DeliveryPartner[];
  zones: DeliveryZone[];
  locations: DeliveryLocation[];
  isAdminPreview: boolean;
}) {
  const activePartner =
    partners.find((p) => p.uid === actor.uid) || (isAdminPreview ? partners[0] : undefined);

  const visibleJobs = isAdminPreview
    ? jobs
    : jobs.filter((j) => j.assignedPartnerId === actor.uid);

  const activeJobs = visibleJobs.filter((j) => j.status !== 'delivered' && j.status !== 'failed');
  const historyJobs = visibleJobs.filter((j) => j.status === 'delivered' || j.status === 'failed');

  const [selectedJobId, setSelectedJobId] = useState<string>(activeJobs[0]?.orderId || '');
  const selectedJob =
    activeJobs.find((j) => j.orderId === selectedJobId) || activeJobs[0] || historyJobs[0] || null;

  const [otpInput, setOtpInput] = useState('');
  const [generatedOtpPreview, setGeneratedOtpPreview] = useState<string | null>(null);
  const [failReason, setFailReason] = useState('');
  const [showFailForm, setShowFailForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [avatarError, setAvatarError] = useState(false);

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
    if (!activePartner) return;
    await runAction(
      () => updatePartnerAvailability(activePartner.uid, next),
      `Availability updated to ${next}.`,
    );
  };

  const handleGenerateOtp = async () => {
    if (!selectedJob) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await generateJobOtp(selectedJob);
      setGeneratedOtpPreview(res.previewOtp);
      setFeedback({
        kind: 'ok',
        text: '6-digit OTP generated and hashed (scrypt). Share with customer for handover.',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'OTP generation failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyAndComplete = async () => {
    if (!selectedJob) return;
    if (!/^\d{6}$/.test(otpInput.trim())) {
      setFeedback({ kind: 'error', text: 'Enter the 6-digit OTP provided by the customer.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const result = await verifyJobOtp(selectedJob, otpInput.trim());
      if (!result.verified) {
        setFeedback({ kind: 'error', text: result.error || 'OTP does not match.' });
        return;
      }
      await transitionJobStatus(
        actor,
        selectedJob,
        'delivered',
        'Delivery completed with verified 6-digit customer OTP.',
        { otpVerified: true, etaMinutes: 0 },
      );
      setOtpInput('');
      setGeneratedOtpPreview(null);
      setFeedback({ kind: 'ok', text: `Order ${selectedJob.orderNumber} completed and synced.` });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePublishGps = async () => {
    if (!selectedJob) return;
    const partnerId = selectedJob.assignedPartnerId || activePartner?.uid || actor.uid;
    setBusy(true);
    setFeedback(null);

    const publishCoords = async (lat: number, lng: number, label: string) => {
      await updatePartnerLiveLocation(partnerId, selectedJob.orderId, lat, lng, 32, 112);
      setFeedback({ kind: 'ok', text: `${label}: ${lat.toFixed(4)}, ${lng.toFixed(4)}` });
      setBusy(false);
    };

    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          void publishCoords(pos.coords.latitude, pos.coords.longitude, 'Live GPS published');
        },
        () => {
          // Move midpoint closer to customer drop-off if browser geolocation is denied in preview
          const lat = selectedJob.pickupLat + (selectedJob.dropoffLat - selectedJob.pickupLat) * 0.65;
          const lng = selectedJob.pickupLng + (selectedJob.dropoffLng - selectedJob.pickupLng) * 0.65;
          void publishCoords(lat, lng, 'Simulated route ping published');
        },
        { timeout: 4000 },
      );
    } else {
      const lat = (selectedJob.pickupLat + selectedJob.dropoffLat) / 2;
      const lng = (selectedJob.pickupLng + selectedJob.dropoffLng) / 2;
      await publishCoords(lat, lng, 'Route ping published');
    }
  };

  return (
    <div className="space-y-6">
      {actor.role === 'delivery_partner' && !isAdminPreview && <AgriMartOrders key={actor.uid} />}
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
              {activePartner ? activePartner.displayName : actor.displayName}
            </h1>
            <p className="text-xs text-[#52605B]">
              {activePartner
                ? `${VEHICLE_LABELS[activePartner.vehicleType] || activePartner.vehicleType} · ${activePartner.vehicleNumber} · ${activePartner.zoneName || activePartner.zoneId}`
                : 'Delivery Partner Field Console'}
            </p>
          </div>
        </div>

        {activePartner && (
          <div className="inline-flex items-center gap-1 rounded-lg bg-[#EEF1EF] p-1 self-start md:self-auto">
            {(['available', 'busy', 'offline'] as PartnerAvailability[]).map((state) => (
              <button
                key={state}
                type="button"
                disabled={busy}
                onClick={() => handleAvailability(state)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize whitespace-nowrap transition-colors cursor-pointer ${
                  activePartner.availability === state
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
              <h2 className="text-sm font-semibold text-[#111816]">Active Assignments</h2>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">{activeJobs.length}</span>
            </div>
            {activeJobs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#52605B]">
                No active jobs assigned right now.
              </div>
            ) : (
              <div className="divide-y divide-[#EEF1EF]">
                {activeJobs.map((job) => (
                  <button
                    key={job.orderId}
                    type="button"
                    onClick={() => {
                      setSelectedJobId(job.orderId);
                      setShowFailForm(false);
                      setGeneratedOtpPreview(null);
                    }}
                    className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                      selectedJob?.orderId === job.orderId ? 'bg-[#EAF3EE]/60' : 'hover:bg-[#F8FAF9]'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-[#111816]">{job.orderNumber}</span>
                      <span className={`text-xs font-medium ${JOB_STATUS_TEXT_COLOR[job.status]}`}>
                        {JOB_STATUS_LABELS[job.status]}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#52605B] truncate">
                      {job.pickupName} → {job.dropoffName}
                    </p>
                    <p className="mt-0.5 text-[11px] font-mono text-[#7A8782] tabular-nums">
                      {formatINR(job.totalAmount)} · ETA {job.etaMinutes} min
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedJob && selectedJob.status !== 'delivered' && selectedJob.status !== 'failed' && (
            <div className="rounded-xl border border-[#E0E5E2] bg-white p-5 space-y-4">
              <div className="flex items-baseline justify-between border-b border-[#E0E5E2] pb-3">
                <div>
                  <h3 className="text-base font-semibold text-[#111816]">{selectedJob.orderNumber}</h3>
                  <p className="text-xs text-[#52605B]">{selectedJob.itemsSummary}</p>
                </div>
                <span className={`text-xs font-semibold ${JOB_STATUS_TEXT_COLOR[selectedJob.status]}`}>
                  {JOB_STATUS_LABELS[selectedJob.status]}
                </span>
              </div>

              <div className="space-y-2 text-xs text-[#52605B]">
                <p>
                  <strong className="text-[#111816]">Pickup:</strong> {selectedJob.pickupName} ·{' '}
                  {selectedJob.pickupAddress}
                </p>
                <p>
                  <strong className="text-[#111816]">Drop-off:</strong> {selectedJob.dropoffName} ·{' '}
                  {selectedJob.dropoffAddress}
                </p>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                {selectedJob.status === 'assigned' && (
                  <>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => transitionJobStatus(actor, selectedJob, 'accepted', 'Partner accepted the job.'),
                          'Job accepted.',
                        )
                      }
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Accept Job
                    </Button>
                    <Button
                      variant="danger"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () =>
                            transitionJobStatus(
                              actor,
                              selectedJob,
                              'rejected',
                              'Partner unavailable; returned to queue.',
                            ),
                          'Job rejected and returned to manager queue.',
                        )
                      }
                    >
                      <XCircle className="h-4 w-4" />
                      Reject
                    </Button>
                  </>
                )}

                {selectedJob.status === 'accepted' && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        () =>
                          transitionJobStatus(
                            actor,
                            selectedJob,
                            'pickup_confirmed',
                            'Produce inspected and picked up from farm.',
                          ),
                        'Pickup confirmed.',
                      )
                    }
                  >
                    <PackageCheck className="h-4 w-4" />
                    Confirm Pickup
                  </Button>
                )}

                {selectedJob.status === 'pickup_confirmed' && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        () =>
                          transitionJobStatus(
                            actor,
                            selectedJob,
                            'out_for_delivery',
                            'Departed farm hub; en route to customer.',
                            { etaMinutes: 22 },
                          ),
                        'Order marked Out for Delivery.',
                      )
                    }
                  >
                    <Truck className="h-4 w-4" />
                    Start Delivery
                  </Button>
                )}

                <Button variant="secondary" disabled={busy} onClick={handlePublishGps}>
                  <Navigation className="h-4 w-4" />
                  Publish Live GPS
                </Button>
              </div>

              {(selectedJob.status === 'out_for_delivery' || selectedJob.status === 'pickup_confirmed') && (
                <div className="border-t border-[#E0E5E2] pt-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#111816]">
                      <KeyRound className="h-4 w-4 text-[#1B5E3F]" />
                      <span>Delivery OTP Verification</span>
                    </div>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={handleGenerateOtp}>
                      Generate OTP
                    </Button>
                  </div>
                  {generatedOtpPreview && (
                    <p className="rounded-lg bg-[#EAF3EE] px-3 py-2 text-xs text-[#144930]">
                      Dispatch preview OTP:{' '}
                      <strong className="font-mono tracking-widest">{generatedOtpPreview}</strong>{' '}
                      (stored only as salted scrypt hash in Firestore).
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <Input
                      value={otpInput}
                      onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="6-digit customer OTP"
                      className="font-mono tracking-widest"
                    />
                    <Button disabled={busy} onClick={handleVerifyAndComplete}>
                      Complete
                    </Button>
                  </div>
                </div>
              )}

              <div className="border-t border-[#E0E5E2] pt-3">
                {!showFailForm ? (
                  <button
                    type="button"
                    onClick={() => setShowFailForm(true)}
                    className="text-xs font-medium text-red-700 hover:underline cursor-pointer"
                  >
                    Report delivery failure
                  </button>
                ) : (
                  <div className="space-y-2">
                    <Input
                      value={failReason}
                      onChange={(e) => setFailReason(e.target.value)}
                      placeholder="Reason (e.g., Customer unreachable)"
                    />
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busy || !failReason.trim()}
                        onClick={() =>
                          runAction(async () => {
                            await transitionJobStatus(actor, selectedJob, 'failed', failReason, {
                              failureReason: failReason,
                            });
                            setFailReason('');
                            setShowFailForm(false);
                          }, 'Delivery failure recorded and manager notified.')
                        }
                      >
                        Confirm Failed
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setShowFailForm(false)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-7 space-y-6">
          <LiveDispatchMap
            zones={zones}
            jobs={selectedJob ? [selectedJob] : activeJobs}
            locations={locations}
            selectedJob={selectedJob}
            heightClassName="h-[380px]"
          />

          <div className="rounded-xl border border-[#E0E5E2] bg-white overflow-hidden">
            <div className="border-b border-[#E0E5E2] px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#111816]">Delivery History</h2>
              <span className="font-mono text-xs text-[#52605B] tabular-nums">{historyJobs.length}</span>
            </div>
            {historyJobs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#52605B]">
                <MapPin className="mx-auto h-5 w-5 text-[#9AA6A1]" />
                <p className="mt-2">Completed and failed deliveries appear here.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F8FAF9] text-[#52605B] border-b border-[#E0E5E2]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Order</th>
                      <th className="px-4 py-2.5 font-medium">Customer</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">OTP</th>
                      <th className="px-4 py-2.5 font-medium text-right">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF1EF]">
                    {historyJobs.map((job) => (
                      <tr key={job.orderId} className="hover:bg-[#F8FAF9]">
                        <td className="px-4 py-2.5 font-mono font-medium text-[#111816]">{job.orderNumber}</td>
                        <td className="px-4 py-2.5 text-[#111816]">{job.dropoffName}</td>
                        <td className={`px-4 py-2.5 font-medium ${JOB_STATUS_TEXT_COLOR[job.status]}`}>
                          {JOB_STATUS_LABELS[job.status]}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#52605B]">
                          {job.otpVerified ? 'Verified' : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-[#52605B] tabular-nums">
                          {formatTimestamp(job.updatedAt)}
                        </td>
                      </tr>
                    ))}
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
