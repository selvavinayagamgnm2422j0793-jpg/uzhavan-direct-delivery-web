import {
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { sanitizeId } from './utils';
import type {
  DeliveryJob,
  DeliveryPartner,
  JobStatus,
  PartnerAvailability,
  UserProfile,
  UserRole,
  VehicleType,
} from '../types/delivery';

function makeEventId(prefix: string): string {
  return sanitizeId(`${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
}

async function publishTrackingSnapshot(job: {
  orderId: string;
  orderNumber: string;
  status: JobStatus;
  etaMinutes: number;
  zoneName: string;
  partnerName?: string;
  partnerVehicle?: string;
  lastLocation?: { lat: number; lng: number; updatedAt: string } | null;
}): Promise<void> {
  try {
    await fetch('/api/tracking/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderId: job.orderId,
        orderNumber: job.orderNumber,
        status: job.status,
        etaMinutes: job.etaMinutes,
        zoneName: job.zoneName,
        partnerName: job.partnerName || null,
        partnerVehicle: job.partnerVehicle || null,
        lastLocation: job.lastLocation || null,
      }),
    });
  } catch {
    // Non-blocking sync
  }
}

async function notifyEcommerceSync(
  orderId: string,
  orderNumber: string,
  status: string,
  note: string,
): Promise<'synced' | 'pending'> {
  try {
    const res = await fetch('/api/ecommerce/sync-order-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, orderNumber, status, note }),
    });
    if (!res.ok) return 'pending';
    return 'synced';
  } catch {
    return 'pending';
  }
}

export async function createDeliveryJobRecord(
  actor: UserProfile,
  payload: {
    orderId: string;
    orderNumber: string;
    paymentMethod: 'prepaid' | 'upi' | 'card' | 'cod';
    paymentStatus: 'paid' | 'pending_cod' | 'authorized';
    zoneId: string;
    zoneName: string;
    pickupName: string;
    pickupAddress: string;
    pickupLat: number;
    pickupLng: number;
    dropoffName: string;
    dropoffAddress: string;
    dropoffLat: number;
    dropoffLng: number;
    itemsSummary: string;
    totalAmount: number;
    etaMinutes: number;
  },
): Promise<void> {
  const safeOrderId = sanitizeId(payload.orderId);
  const now = serverTimestamp();
  const batch = writeBatch(db);

  batch.set(doc(db, 'deliveryJobs', safeOrderId), {
    orderId: safeOrderId,
    orderNumber: payload.orderNumber.trim().slice(0, 40),
    status: 'pending_assignment',
    paymentMethod: payload.paymentMethod,
    paymentStatus: payload.paymentStatus,
    paymentEligible: true,
    zoneId: payload.zoneId,
    zoneName: payload.zoneName.slice(0, 100),
    managerId: actor.uid,
    pickupName: payload.pickupName.trim().slice(0, 120),
    pickupAddress: payload.pickupAddress.trim().slice(0, 260),
    pickupLat: payload.pickupLat,
    pickupLng: payload.pickupLng,
    dropoffCustomerId: '',
    dropoffName: payload.dropoffName.trim().slice(0, 120),
    dropoffAddress: payload.dropoffAddress.trim().slice(0, 260),
    dropoffLat: payload.dropoffLat,
    dropoffLng: payload.dropoffLng,
    itemsSummary: payload.itemsSummary.trim().slice(0, 300),
    totalAmount: Number(payload.totalAmount),
    etaMinutes: Number(payload.etaMinutes),
    otpVerified: false,
    sourceSystem: 'uzhavan-direct-ecommerce',
    ecommerceSyncStatus: 'synced',
    createdAt: now,
    updatedAt: now,
  });

  batch.set(doc(db, 'deliveryStatusHistory', makeEventId('hist')), {
    jobId: safeOrderId,
    orderNumber: payload.orderNumber.slice(0, 40),
    fromStatus: 'order_created',
    toStatus: 'pending_assignment',
    actorUid: actor.uid,
    actorName: actor.displayName.slice(0, 120),
    actorRole: actor.role,
    note: 'Order validated and delivery job created.',
    syncStatus: 'synced',
    createdAt: now,
  });

  batch.set(doc(db, 'deliveryNotifications', makeEventId('notif')), {
    recipientRole: 'delivery_admin',
    jobId: safeOrderId,
    title: `New Job ${payload.orderNumber}`,
    message: `${payload.pickupName} to ${payload.dropoffName} ready for assignment.`,
    read: false,
    createdAt: now,
  });

  try {
    await batch.commit();
    await publishTrackingSnapshot({
      orderId: safeOrderId,
      orderNumber: payload.orderNumber,
      status: 'pending_assignment',
      etaMinutes: payload.etaMinutes,
      zoneName: payload.zoneName,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `deliveryJobs/${safeOrderId}`);
  }
}

export async function assignPartnerToJob(
  actor: UserProfile,
  job: DeliveryJob,
  partner: DeliveryPartner,
  note: string,
): Promise<void> {
  const now = serverTimestamp();
  const isReassign = Boolean(job.assignedPartnerId && job.assignedPartnerId !== partner.uid);
  const batch = writeBatch(db);

  batch.update(doc(db, 'deliveryJobs', job.orderId), {
    status: 'assigned',
    assignedPartnerId: partner.uid,
    assignedPartnerName: partner.displayName.slice(0, 120),
    assignedPartnerVehicle: partner.vehicleNumber.slice(0, 48),
    managerId: actor.uid,
    ecommerceSyncStatus: 'synced',
    updatedAt: now,
  });

  batch.set(doc(db, 'deliveryAssignments', makeEventId('asgn')), {
    jobId: job.orderId,
    orderNumber: job.orderNumber,
    partnerId: partner.uid,
    partnerName: partner.displayName.slice(0, 120),
    assignedByUid: actor.uid,
    action: isReassign ? 'reassigned' : 'assigned',
    note: note.trim().slice(0, 240) || 'Manually assigned from dispatch console.',
    createdAt: now,
  });

  batch.set(doc(db, 'deliveryStatusHistory', makeEventId('hist')), {
    jobId: job.orderId,
    orderNumber: job.orderNumber,
    fromStatus: job.status,
    toStatus: 'assigned',
    actorUid: actor.uid,
    actorName: actor.displayName.slice(0, 120),
    actorRole: actor.role,
    note: `Assigned to ${partner.displayName} (${partner.vehicleNumber}).`,
    syncStatus: 'synced',
    createdAt: now,
  });

  batch.set(doc(db, 'deliveryNotifications', makeEventId('notif')), {
    recipientUid: partner.uid,
    recipientRole: 'delivery_partner',
    jobId: job.orderId,
    title: `Assigned Order ${job.orderNumber}`,
    message: `Pickup at ${job.pickupName} (${job.zoneName || job.zoneId}).`,
    read: false,
    createdAt: now,
  });

  try {
    await batch.commit();
    await notifyEcommerceSync(job.orderId, job.orderNumber, 'assigned', `Assigned to ${partner.displayName}`);
    await publishTrackingSnapshot({
      orderId: job.orderId,
      orderNumber: job.orderNumber,
      status: 'assigned',
      etaMinutes: job.etaMinutes,
      zoneName: job.zoneName || job.zoneId,
      partnerName: partner.displayName,
      partnerVehicle: partner.vehicleNumber,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `deliveryJobs/${job.orderId}`);
  }
}

export async function transitionJobStatus(
  actor: UserProfile,
  job: DeliveryJob,
  nextStatus: JobStatus,
  note: string,
  extra?: { failureReason?: string; etaMinutes?: number; otpVerified?: boolean },
): Promise<void> {
  const now = serverTimestamp();
  const syncStatus = await notifyEcommerceSync(job.orderId, job.orderNumber, nextStatus, note);
  const batch = writeBatch(db);

  const jobUpdates: Record<string, unknown> = {
    status: nextStatus,
    ecommerceSyncStatus: syncStatus,
    updatedAt: now,
  };
  if (extra?.failureReason !== undefined) {
    jobUpdates.failureReason = extra.failureReason.trim().slice(0, 260);
  }
  if (extra?.etaMinutes !== undefined) {
    jobUpdates.etaMinutes = extra.etaMinutes;
  }
  if (extra?.otpVerified !== undefined) {
    jobUpdates.otpVerified = extra.otpVerified;
  }

  batch.update(doc(db, 'deliveryJobs', job.orderId), jobUpdates);

  batch.set(doc(db, 'deliveryStatusHistory', makeEventId('hist')), {
    jobId: job.orderId,
    orderNumber: job.orderNumber,
    fromStatus: job.status,
    toStatus: nextStatus,
    actorUid: actor.uid,
    actorName: actor.displayName.slice(0, 120),
    actorRole: actor.role,
    note: note.trim().slice(0, 260) || `Status updated to ${nextStatus}.`,
    syncStatus,
    createdAt: now,
  });

  if (nextStatus === 'accepted' || nextStatus === 'rejected') {
    batch.set(doc(db, 'deliveryAssignments', makeEventId('asgn')), {
      jobId: job.orderId,
      orderNumber: job.orderNumber,
      partnerId: job.assignedPartnerId || actor.uid,
      partnerName: job.assignedPartnerName || actor.displayName,
      assignedByUid: actor.uid,
      action: nextStatus,
      note: note.trim().slice(0, 240) || `Partner ${nextStatus} the delivery job.`,
      createdAt: now,
    });
  }

  batch.set(doc(db, 'deliveryNotifications', makeEventId('notif')), {
    recipientRole: nextStatus === 'rejected' || nextStatus === 'failed' ? 'delivery_manager' : 'customer',
    recipientUid: job.dropoffCustomerId || '',
    jobId: job.orderId,
    title: `Order ${job.orderNumber}: ${nextStatus.replace(/_/g, ' ')}`,
    message: note.trim().slice(0, 280) || `Delivery status moved to ${nextStatus.replace(/_/g, ' ')}.`,
    read: false,
    createdAt: now,
  });

  try {
    await batch.commit();
    await publishTrackingSnapshot({
      orderId: job.orderId,
      orderNumber: job.orderNumber,
      status: nextStatus,
      etaMinutes: extra?.etaMinutes ?? job.etaMinutes,
      zoneName: job.zoneName || job.zoneId,
      partnerName: job.assignedPartnerName,
      partnerVehicle: job.assignedPartnerVehicle,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `deliveryJobs/${job.orderId}`);
  }
}

export async function generateJobOtp(job: DeliveryJob): Promise<{ previewOtp: string; expiresAt: string }> {
  const res = await fetch('/api/otp/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId: job.orderId }),
  });
  if (!res.ok) throw new Error('Unable to generate OTP code.');
  const data = (await res.json()) as {
    otpHash: string;
    otpSalt: string;
    expiresAt: string;
    previewOtp: string;
  };
  // Persist ONLY salted scrypt hash in Firestore, never plaintext OTP
  try {
    await updateDoc(doc(db, 'deliveryJobs', job.orderId), {
      otpHash: data.otpHash,
      otpSalt: data.otpSalt,
      otpVerified: false,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `deliveryJobs/${job.orderId}`);
  }
  return { previewOtp: data.previewOtp, expiresAt: data.expiresAt };
}

export async function verifyJobOtp(
  job: DeliveryJob,
  otp: string,
): Promise<{ verified: boolean; error?: string }> {
  const res = await fetch('/api/otp/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      orderId: job.orderId,
      otp,
      otpHash: job.otpHash,
      otpSalt: job.otpSalt,
    }),
  });
  const data = (await res.json()) as { verified?: boolean; error?: string };
  if (!res.ok || !data.verified) {
    return { verified: false, error: data.error || 'OTP verification failed.' };
  }
  return { verified: true };
}

export async function updatePartnerLiveLocation(
  partnerId: string,
  jobId: string,
  lat: number,
  lng: number,
  speedKmh = 28,
  heading = 90,
): Promise<void> {
  const safeId = sanitizeId(partnerId);
  try {
    await setDoc(doc(db, 'deliveryLocations', safeId), {
      partnerId: safeId,
      jobId,
      lat,
      lng,
      heading,
      speedKmh,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `deliveryLocations/${safeId}`);
  }
}

export async function updatePartnerAvailability(
  partnerId: string,
  availability: PartnerAvailability,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'deliveryPartners', partnerId), {
      availability,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `deliveryPartners/${partnerId}`);
  }
}

export async function createDeliveryZone(
  actor: UserProfile,
  payload: {
    name: string;
    district: string;
    hubAddress: string;
    centerLat: number;
    centerLng: number;
    radiusKm: number;
    slaMinutes: number;
  },
): Promise<void> {
  const id = sanitizeId(`zone-${payload.district.toLowerCase()}-${Date.now().toString(36)}`);
  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.set(doc(db, 'deliveryZones', id), {
    id,
    name: payload.name.trim().slice(0, 100),
    district: payload.district.trim().slice(0, 80),
    hubAddress: payload.hubAddress.trim().slice(0, 240),
    centerLat: payload.centerLat,
    centerLng: payload.centerLng,
    radiusKm: payload.radiusKm,
    slaMinutes: payload.slaMinutes,
    managerId: actor.uid,
    managerName: actor.displayName.slice(0, 120),
    active: true,
    createdAt: now,
    updatedAt: now,
  });
  batch.set(doc(db, 'deliveryAuditLogs', makeEventId('audit')), {
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'ZONE_CREATED',
    targetType: 'deliveryZones',
    targetId: id,
    details: `Created delivery zone ${payload.name}.`,
    createdAt: now,
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `deliveryZones/${id}`);
  }
}

export async function createDeliveryPartnerRecord(
  actor: UserProfile,
  payload: {
    displayName: string;
    email: string;
    phone: string;
    vehicleType: VehicleType;
    vehicleNumber: string;
    zoneId: string;
    zoneName: string;
  },
): Promise<void> {
  const uid = sanitizeId(`partner-${Date.now().toString(36)}`);
  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.set(doc(db, 'deliveryPartners', uid), {
    uid,
    displayName: payload.displayName.trim().slice(0, 120),
    email: payload.email.trim().toLowerCase().slice(0, 200),
    phone: payload.phone.trim().slice(0, 24),
    vehicleType: payload.vehicleType,
    vehicleNumber: payload.vehicleNumber.trim().toUpperCase().slice(0, 24),
    zoneId: payload.zoneId,
    zoneName: payload.zoneName.slice(0, 100),
    availability: 'available',
    activeJobsCount: 0,
    completedDeliveries: 0,
    rating: 5,
    active: true,
    createdAt: now,
    updatedAt: now,
  });
  batch.set(doc(db, 'deliveryAuditLogs', makeEventId('audit')), {
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'PARTNER_ONBOARDED',
    targetType: 'deliveryPartners',
    targetId: uid,
    details: `Added ${payload.displayName} (${payload.vehicleNumber}).`,
    createdAt: now,
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `deliveryPartners/${uid}`);
  }
}

export async function updateUserRoleByAdmin(
  actor: UserProfile,
  targetUser: UserProfile,
  nextRole: UserRole,
): Promise<void> {
  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.update(doc(db, 'users', targetUser.uid), {
    role: nextRole,
    updatedAt: now,
  });
  batch.set(doc(db, 'deliveryAuditLogs', makeEventId('audit')), {
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'ROLE_UPDATED',
    targetType: 'users',
    targetId: targetUser.uid,
    details: `Changed ${targetUser.email} from ${targetUser.role} to ${nextRole}.`,
    createdAt: now,
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'deliveryNotifications', notificationId), {
      read: true,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `deliveryNotifications/${notificationId}`);
  }
}
