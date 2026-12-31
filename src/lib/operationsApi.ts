import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID,
  getAuthBearerHeaders,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  getUserDisplayName,
  isAdminRole,
  isPaymentEligibleForDelivery,
  sanitizeId,
} from './utils';
import type {
  AgriMartOrder,
  DeliveryConfirmation,
  DeliveryPartner,
  DeliveryRequest,
  DeliveryStatus,
  PartnerAvailability,
  PartnerVerificationStatus,
  SellerOrder,
  Shipment,
  UserProfile,
  UserRole,
  VehicleType,
} from '../types/delivery';

function makeEventId(prefix: string): string {
  return sanitizeId(`${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
}

async function publishTrackingSnapshot(payload: {
  orderId: string;
  orderNumber: string;
  status: string;
  etaMinutes?: number;
  zoneName?: string;
  partnerName?: string | null;
  lastLocation?: { lat: number; lng: number; updatedAt: string } | null;
}): Promise<void> {
  try {
    const headers = await getAuthBearerHeaders();
    const res = await fetch('/api/tracking/publish', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        orderId: payload.orderId,
        orderNumber: payload.orderNumber,
        status: payload.status,
        etaMinutes: payload.etaMinutes ?? 0,
        zoneName: payload.zoneName || 'Regional Hub',
        partnerName: payload.partnerName ?? null,
        partnerVehicle: null,
        lastLocation: payload.lastLocation ?? null,
      }),
    });
    if (!res.ok) {
      console.warn('[DeliveryOps] Tracking snapshot publish returned non-OK response', {
        endpoint: '/api/tracking/publish',
        status: res.status,
        orderId: payload.orderId,
        deliveryStatus: payload.status,
      });
    }
  } catch (err) {
    // Non-blocking cache update; Firestore remains the source of truth
    console.warn('[DeliveryOps] Tracking snapshot publish unreachable', {
      endpoint: '/api/tracking/publish',
      orderId: payload.orderId,
      errorName: err instanceof Error ? err.name : 'unknown',
    });
  }
}

async function notifyEcommerceSync(
  orderId: string,
  orderNumber: string,
  status: string,
  note: string,
): Promise<void> {
  try {
    const headers = await getAuthBearerHeaders();
    const res = await fetch('/api/ecommerce/sync-order-status', {
      method: 'POST',
      headers,
      body: JSON.stringify({ orderId, orderNumber, status, note }),
    });
    if (!res.ok) {
      console.warn('[DeliveryOps] Ecommerce order sync returned non-OK response', {
        endpoint: '/api/ecommerce/sync-order-status',
        status: res.status,
        orderId,
        deliveryStatus: status,
      });
    }
  } catch (err) {
    // Non-blocking webhook sync
    console.warn('[DeliveryOps] Ecommerce order sync unreachable', {
      endpoint: '/api/ecommerce/sync-order-status',
      orderId,
      errorName: err instanceof Error ? err.name : 'unknown',
    });
  }
}

const VALID_TRANSITIONS: Record<string, DeliveryStatus[]> = {
  order_confirmed: ['pending', 'cancelled'],
  pending: ['accepted', 'partner_assigned', 'cancelled'],
  partner_assigned: ['accepted', 'pending', 'cancelled'],
  accepted: ['pickup_confirmed', 'cancelled'],
  pickup_confirmed: ['picked_up', 'cancelled'],
  picked_up: ['out_for_delivery', 'cancelled'],
  out_for_delivery: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const PARTNER_ALLOWED_TRANSITIONS: Record<string, DeliveryStatus[]> = {
  accepted: ['pickup_confirmed'],
  pickup_confirmed: ['picked_up'],
  picked_up: ['out_for_delivery'],
  out_for_delivery: [],
};

function isUserRecordActive(userData: Record<string, unknown> | null | undefined): boolean {
  if (!userData) return true;
  if (userData.active === false || userData.isActive === false) return false;
  if (userData.blocked === true || userData.isBlocked === true) return false;
  if (userData.suspended === true || userData.disabled === true) return false;
  const status = typeof userData.status === 'string' ? userData.status.toLowerCase() : '';
  if (status === 'blocked' || status === 'suspended' || status === 'disabled' || status === 'inactive') {
    return false;
  }
  return true;
}

interface WriteAttemptLog {
  collection: string;
  operation: 'create' | 'update';
  path: string;
  changedFields: string[];
}

async function ensureAuthenticatedActor(actorUid: string): Promise<{
  uid: string;
  emailVerifiedProp: boolean;
  emailVerifiedClaim: boolean;
}> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please sign in before performing delivery actions.');
  }
  if (actorUid && currentUser.uid !== actorUid) {
    throw new Error('Authenticated user mismatch. Please sign out and sign in again.');
  }
  let emailVerifiedClaim = false;
  try {
    let tokenResult = await currentUser.getIdTokenResult();
    emailVerifiedClaim = tokenResult.claims.email_verified === true;
    if (!emailVerifiedClaim && currentUser.emailVerified) {
      await currentUser.getIdToken(true);
      tokenResult = await currentUser.getIdTokenResult();
      emailVerifiedClaim = tokenResult.claims.email_verified === true;
    }
  } catch (err) {
    // Never trust local currentUser.emailVerified as proof of a verified JWT claim when token retrieval fails.
    emailVerifiedClaim = false;
    console.warn('[DeliveryOps] Unable to retrieve ID token claims; treating email_verified claim as false', {
      uid: currentUser.uid,
      errorCode: (err as { code?: string })?.code || 'unknown',
    });
  }
  return {
    uid: currentUser.uid,
    emailVerifiedProp: currentUser.emailVerified,
    emailVerifiedClaim,
  };
}

function logDeliveryWriteDiagnostic(payload: {
  functionName: string;
  requestId: string;
  uid: string;
  emailVerifiedProp: boolean;
  emailVerifiedClaim: boolean;
  partnerVerificationStatus: string | null;
  userActive?: boolean;
  assignedPartnerMatch?: boolean;
  assignmentPartnerMatch?: boolean;
  requestStatusBefore: string | null;
  targetStatus: string | null;
  writesAttempted: WriteAttemptLog[];
  schemaCheck?: Record<string, unknown>;
  err: unknown;
}): void {
  const errorCode = (payload.err as { code?: string })?.code || 'unknown';
  const errorMessage = payload.err instanceof Error ? payload.err.message : String(payload.err);
  const isMultiWriteTx = payload.writesAttempted.length > 1;
  const singleWrite = payload.writesAttempted.length === 1 ? payload.writesAttempted[0] : null;
  // Never blame the last queued write when Firestore rolls back an atomic multi-write transaction.
  const reportedPath = isMultiWriteTx
    ? `transaction:deliveryRequests/${payload.requestId}`
    : singleWrite?.path || `deliveryRequests/${payload.requestId}`;
  // Safe development diagnostics: NEVER log credentials, tokens, passwords, or customer PII.
  console.error('[DeliveryOps] Write rejected', {
    projectId: FIREBASE_PROJECT_ID,
    databaseId: FIRESTORE_DATABASE_ID,
    failedOperation: payload.functionName,
    documentPath: reportedPath,
    atomicRollback: isMultiWriteTx,
    currentStatus: payload.requestStatusBefore,
    requestedStatus: payload.targetStatus,
    changedFieldNames: singleWrite?.changedFields || payload.writesAttempted.map((w) => `${w.collection}:${w.changedFields.join(',')}`),
    uid: payload.uid,
    emailVerifiedProp: payload.emailVerifiedProp,
    emailVerifiedClaim: payload.emailVerifiedClaim,
    partnerVerificationStatus: payload.partnerVerificationStatus,
    ...(typeof payload.userActive === 'boolean' ? { userActive: payload.userActive } : {}),
    ...(typeof payload.assignedPartnerMatch === 'boolean'
      ? { assignedPartnerMatch: payload.assignedPartnerMatch }
      : {}),
    ...(typeof payload.assignmentPartnerMatch === 'boolean'
      ? { assignmentPartnerMatch: payload.assignmentPartnerMatch }
      : {}),
    ...(payload.schemaCheck ? { schemaCheck: payload.schemaCheck } : {}),
    writesAttempted: payload.writesAttempted,
    errorCode,
    errorMessage: errorMessage.slice(0, 240),
  });
}

async function syncRelatedOrderDocsBestEffort(payload: {
  orderId?: string | null;
  sellerOrderId?: string | null;
  shipmentId?: string | null;
  actorUid: string;
  isAdmin: boolean;
  nextStatus: DeliveryStatus;
  noteText: string;
}): Promise<void> {
  const now = serverTimestamp();

  if (payload.orderId) {
    const orderRef = doc(db, 'orders', payload.orderId);
    const orderUpdate: Record<string, unknown> = {
      deliveryStatus: payload.nextStatus,
      updatedAt: now,
    };
    // Do NOT mark orderStatus "Picked Up" on pickup_confirmed — wait until picked_up.
    if (payload.nextStatus === 'delivered') orderUpdate.orderStatus = 'Delivered';
    else if (payload.nextStatus === 'out_for_delivery') orderUpdate.orderStatus = 'Out for Delivery';
    else if (payload.nextStatus === 'picked_up') orderUpdate.orderStatus = 'Picked Up';
    else if (payload.nextStatus === 'cancelled') orderUpdate.orderStatus = 'Cancelled';
    try {
      const orderSnap = await getDoc(orderRef);
      if (orderSnap.exists()) {
        const assignedOnOrder = String(orderSnap.data()?.assignedPartnerId || '');
        if (payload.isAdmin || assignedOnOrder === payload.actorUid) {
          await updateDoc(orderRef, orderUpdate);
        }
      }
    } catch (err) {
      console.warn('[DeliveryOps] Secondary order sync deferred', {
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DATABASE_ID,
        failedOperation: 'syncOrderStatus',
        documentPath: `orders/${payload.orderId}`,
        requestedStatus: payload.nextStatus,
        changedFieldNames: Object.keys(orderUpdate),
        errorCode: (err as { code?: string })?.code || 'unknown',
      });
    }
  }

  if (payload.sellerOrderId) {
    const sellerRef = doc(db, 'sellerOrders', payload.sellerOrderId);
    const sellerUpdate: Record<string, unknown> = { updatedAt: now };
    if (payload.nextStatus === 'delivered') sellerUpdate.status = 'Delivered';
    else if (payload.nextStatus === 'out_for_delivery') sellerUpdate.status = 'Out for Delivery';
    else if (payload.nextStatus === 'picked_up') sellerUpdate.status = 'Picked Up';
    else if (payload.nextStatus === 'cancelled') sellerUpdate.status = 'Cancelled';
    if (Object.keys(sellerUpdate).length > 1) {
      try {
        const sellerSnap = await getDoc(sellerRef);
        if (sellerSnap.exists()) {
          const partnerOnSeller = String(sellerSnap.data()?.deliveryPartnerId || '');
          if (payload.isAdmin || partnerOnSeller === payload.actorUid) {
            await updateDoc(sellerRef, sellerUpdate);
          }
        }
      } catch (err) {
        console.warn('[DeliveryOps] Secondary sellerOrder sync deferred', {
          projectId: FIREBASE_PROJECT_ID,
          databaseId: FIRESTORE_DATABASE_ID,
          failedOperation: 'syncSellerOrderStatus',
          documentPath: `sellerOrders/${payload.sellerOrderId}`,
          requestedStatus: payload.nextStatus,
          changedFieldNames: Object.keys(sellerUpdate),
          errorCode: (err as { code?: string })?.code || 'unknown',
        });
      }
    }
  }

  if (payload.shipmentId) {
    try {
      const shipRef = doc(db, 'shipments', payload.shipmentId);
      const shipSnap = await getDoc(shipRef);
      if (shipSnap.exists()) {
        const partnerOnShip = String(shipSnap.data()?.deliveryPartnerId || '');
        if (payload.isAdmin || partnerOnShip === payload.actorUid) {
          await updateDoc(shipRef, {
            status: payload.nextStatus,
            updatedAt: now,
          });
        }
      }
    } catch (err) {
      console.warn('[DeliveryOps] Secondary shipment sync deferred', {
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DATABASE_ID,
        failedOperation: 'syncShipmentStatus',
        documentPath: `shipments/${payload.shipmentId}`,
        requestedStatus: payload.nextStatus,
        changedFieldNames: ['status', 'updatedAt'],
        errorCode: (err as { code?: string })?.code || 'unknown',
      });
    }
  }
}

async function sendOrderNotificationBestEffort(payload: {
  userId?: string | null;
  title: string;
  message: string;
  type: 'order_status' | 'delivery_request';
  orderId: string;
  deliveryRequestId: string;
}): Promise<void> {
  if (!payload.userId) return;
  const ntfId = makeEventId('ntf');
  try {
    await setDoc(doc(db, 'notifications', ntfId), {
      userId: payload.userId,
      title: payload.title.slice(0, 140),
      message: payload.message.slice(0, 260),
      type: payload.type,
      read: false,
      orderId: payload.orderId,
      deliveryRequestId: payload.deliveryRequestId,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    // Non-blocking: never roll back an atomic delivery status transition if cross-user
    // notification writes are restricted by AgriMart's live rules.
    console.warn('[DeliveryOps] Non-blocking notification deferred', {
      projectId: FIREBASE_PROJECT_ID,
      databaseId: FIRESTORE_DATABASE_ID,
      collection: 'notifications',
      operation: 'create',
      path: `notifications/${ntfId}`,
      errorCode: (err as { code?: string })?.code || 'unknown',
    });
  }
}

async function findShipmentIdForSellerOrder(sellerOrderId: string): Promise<string | null> {
  try {
    const snap = await getDocs(
      query(collection(db, 'shipments'), where('sellerOrderId', '==', sellerOrderId), limit(1)),
    );
    if (!snap.empty) return snap.docs[0].id;
  } catch {
    // Non-fatal; shipment doc may not exist for legacy orders
  }
  return null;
}

export interface PartnerApplicationResult {
  partner: DeliveryPartner;
  extendedFieldsSynced: boolean;
  deferredFields: string[];
}

export class EmailVerificationRequiredError extends Error {
  constructor(message?: string) {
    super(
      message ||
        'Please verify your email address before submitting your delivery partner application. Open the verification link sent to your inbox, then click "I\'ve Verified My Email".',
    );
    this.name = 'EmailVerificationRequiredError';
  }
}

/**
 * Self-registration / application for a Delivery Partner on the Delivery Website.
 *
 * Security & Schema Alignment with AgriMart (`tangential-yew-pdrm3` / `ai-studio-f50a1f06-d37a-4df8-b60a-693e3c89fd7c`):
 * - Document ID is strictly the authenticated Firebase UID (`deliveryPartners/{auth.uid}`).
 * - Reloads the user and force-refreshes the ID token so `request.auth.token.email_verified`
 *   matches AgriMart's `isVerified()` security rule.
 * - Phase 1 writes ONLY the exact 10 fields validated by AgriMart's existing `isValidDeliveryPartner()` rule:
 *   `userId`, `fullName`, `phone`, `vehicleType`, `state`, `district`,
 *   `verificationStatus` ('pending'), `isAvailable` (false), `createdAt`, `updatedAt`.
 * - Preserves `createdAt` when updating an existing application.
 * - Never overwrites `users/{uid}.role` (preserves customer account and order history).
 * - Phase 2 attempts a non-blocking update for optional extended fields
 *   (`email`, `vehicleNumber`, `licenseNumber`) so they persist automatically once the
 *   merged `isValidDeliveryPartner()` rule is published, without failing core submission today.
 */
export async function submitPartnerApplication(payload: {
  userId: string;
  email: string;
  fullName: string;
  phone: string;
  vehicleType: VehicleType;
  vehicleNumber: string;
  district: string;
  state?: string;
  licenseNumber?: string;
}): Promise<PartnerApplicationResult> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please sign in before submitting your delivery partner application.');
  }

  const safeUid = sanitizeId(currentUser.uid);
  if (payload.userId && sanitizeId(payload.userId) !== safeUid) {
    throw new Error('Authenticated user mismatch. Please sign out and sign in again.');
  }

  const fullName = payload.fullName.trim().slice(0, 120);
  const email = (currentUser.email || payload.email).trim().toLowerCase().slice(0, 160);
  const phone = payload.phone.trim().slice(0, 20);
  const vehicleNumber = payload.vehicleNumber.trim().toUpperCase().slice(0, 24);
  const district = payload.district.trim().slice(0, 80);
  const state = (payload.state || 'Tamil Nadu').trim().slice(0, 80);
  const licenseNumber = (payload.licenseNumber || '').trim().slice(0, 48);

  if (
    !safeUid ||
    fullName.length < 2 ||
    !email.includes('@') ||
    phone.length < 7 ||
    vehicleNumber.length < 4 ||
    district.length < 2 ||
    state.length < 2
  ) {
    throw new Error('Please fill in all required partner details accurately.');
  }

  // Ensure Firebase Auth email verification claim is refreshed BEFORE Firestore evaluates `isVerified()`.
  try {
    await currentUser.reload();
  } catch {
    // Offline/transient reload failure; continue to inspect current auth state
  }

  if (!currentUser.emailVerified) {
    throw new EmailVerificationRequiredError();
  }

  let emailVerifiedClaim = false;
  try {
    await currentUser.getIdToken(true);
    const tokenResult = await currentUser.getIdTokenResult();
    emailVerifiedClaim = tokenResult.claims.email_verified === true;
  } catch (tokenErr) {
    emailVerifiedClaim = false;
    console.warn('[DeliveryPartner] Failed to refresh ID token for email_verified claim check', {
      code: (tokenErr as { code?: string })?.code || 'unknown',
    });
  }

  if (!emailVerifiedClaim) {
    throw new EmailVerificationRequiredError(
      'Your email verification status has not updated in your login token yet. Please wait a few seconds and click "I\'ve Verified My Email" again.',
    );
  }

  const now = serverTimestamp();

  // Exact 10-field core payload matching AgriMart's live `isValidDeliveryPartner()` schema
  const coreFields = {
    userId: safeUid,
    fullName,
    phone,
    vehicleType: payload.vehicleType,
    state,
    district,
    verificationStatus: 'pending' as PartnerVerificationStatus,
    isAvailable: false,
    updatedAt: now,
  };

  // Optional extended fields (require coordinated merged `isValidDeliveryPartner()` rule)
  const extendedFields: Record<string, unknown> = {
    email,
    vehicleNumber,
    ...(licenseNumber ? { licenseNumber } : {}),
  };

  const extendedFieldNames = Object.keys(extendedFields);
  let diagOp: 'create' | 'update' | 'repair' = 'create';
  let diagExistingExists = false;
  let diagExistingStatus: string | null = null;
  let diagSubmittedFields: string[] = [];

  if (import.meta.env.DEV) {
    console.info('[DeliveryPartner] Submitting application', {
      projectId: FIREBASE_PROJECT_ID,
      databaseId: FIRESTORE_DATABASE_ID,
      path: `deliveryPartners/${safeUid}`,
      emailVerifiedProp: currentUser.emailVerified,
      emailVerifiedClaim,
      coreFieldNames: [...Object.keys(coreFields), 'createdAt'],
      extendedFieldNames,
    });
  }

  // Step 1: Ensure users/{uid} exists ONLY if missing (with non-privileged 'customer' role).
  // NEVER overwrite an existing customer account, role, or order history.
  const userRef = doc(db, 'users', safeUid);
  try {
    await runTransaction(db, async (tx) => {
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) {
        tx.set(userRef, {
          uid: safeUid,
          email,
          fullName,
          phone,
          role: 'customer',
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
      }
    });
  } catch (userErr) {
    // Non-fatal: do not block deliveryPartners/{uid} creation when users/{uid} already exists
    if (import.meta.env.DEV) {
      const code = (userErr as { code?: string })?.code || 'unknown';
      console.warn('[DeliveryPartner] Non-fatal users/{uid} check skipped', {
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIRESTORE_DATABASE_ID,
        operation: 'users_existence_check',
        errorCode: code,
      });
    }
  }

  // Step 2: Phase 1 — Write ONLY the 10 core AgriMart-compatible fields to deliveryPartners/{uid}
  const partnerRef = doc(db, 'deliveryPartners', safeUid);
  try {
    await runTransaction(db, async (tx) => {
      const partnerSnap = await tx.get(partnerRef);
      diagExistingExists = partnerSnap.exists();

      if (partnerSnap.exists()) {
        const existingData = partnerSnap.data() as Partial<DeliveryPartner> & { createdAt?: unknown };
        const rawStatus = existingData.verificationStatus;
        diagExistingStatus = typeof rawStatus === 'string' ? rawStatus : null;

        if (rawStatus === 'approved') {
          throw new Error('This account is already an approved delivery partner.');
        }
        if (rawStatus === 'rejected' || rawStatus === 'suspended') {
          throw new Error(`Your partner application is currently ${rawStatus}. Please contact the administrator.`);
        }

        const isIncomplete =
          rawStatus !== 'pending' ||
          !existingData.userId ||
          existingData.userId !== safeUid ||
          !existingData.createdAt;

        if (isIncomplete) {
          diagOp = 'repair';
          const repairPayload = {
            ...coreFields,
            createdAt: existingData.createdAt || now,
          };
          diagSubmittedFields = Object.keys(repairPayload);
          tx.set(partnerRef, repairPayload);
        } else {
          diagOp = 'update';
          const updatePayload = {
            fullName,
            phone,
            vehicleType: payload.vehicleType,
            state,
            district,
            verificationStatus: 'pending' as PartnerVerificationStatus,
            isAvailable: false,
            updatedAt: now,
          };
          diagSubmittedFields = Object.keys(updatePayload);
          tx.update(partnerRef, updatePayload);
        }
      } else {
        diagOp = 'create';
        const createPayload = {
          ...coreFields,
          createdAt: now,
        };
        diagSubmittedFields = Object.keys(createPayload);
        tx.set(partnerRef, createPayload);
      }
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (
      rawMsg.toLowerCase().includes('already an approved') ||
      rawMsg.toLowerCase().includes('please contact the administrator')
    ) {
      throw err;
    }
    const errCode = (err as { code?: string })?.code || 'unknown';
    // Safe diagnostics: NEVER log passwords, tokens, or secrets
    console.error('[DeliveryPartner] Application write rejected', {
      projectId: FIREBASE_PROJECT_ID,
      databaseId: FIRESTORE_DATABASE_ID,
      operation: diagOp,
      path: `deliveryPartners/${safeUid}`,
      submittedFieldNames: diagSubmittedFields,
      existingDocExists: diagExistingExists,
      existingStatus: diagExistingStatus,
      emailVerifiedProp: currentUser.emailVerified,
      emailVerifiedClaim,
      errorCode: errCode,
    });
    handleFirestoreError(
      err,
      diagOp === 'create' ? OperationType.CREATE : OperationType.UPDATE,
      `deliveryPartners/${safeUid}`,
    );
  }

  // Step 3: Phase 2 — Non-blocking save of optional extended fields (`email`, `vehicleNumber`, `licenseNumber`).
  // Succeeds automatically once the coordinated merged `isValidDeliveryPartner()` rule is live;
  // gracefully deferred if AgriMart still enforces the strict 10-field rule.
  let extendedFieldsSynced = false;
  const deferredFields: string[] = [];
  if (extendedFieldNames.length > 0) {
    try {
      await updateDoc(partnerRef, {
        ...extendedFields,
        updatedAt: serverTimestamp(),
      });
      extendedFieldsSynced = true;
    } catch (extErr) {
      deferredFields.push(...extendedFieldNames);
      if (import.meta.env.DEV) {
        console.warn('[DeliveryPartner] Extended fields deferred (core 10-field application saved)', {
          projectId: FIREBASE_PROJECT_ID,
          databaseId: FIRESTORE_DATABASE_ID,
          operation: 'update_extended',
          path: `deliveryPartners/${safeUid}`,
          submittedFieldNames: [...extendedFieldNames, 'updatedAt'],
          emailVerifiedProp: currentUser.emailVerified,
          emailVerifiedClaim,
          errorCode: (extErr as { code?: string })?.code || 'unknown',
        });
      }
    }
  }

  return {
    partner: {
      id: safeUid,
      uid: safeUid,
      userId: safeUid,
      fullName,
      email,
      phone,
      vehicleType: payload.vehicleType,
      vehicleNumber,
      district,
      state,
      ...(licenseNumber ? { licenseNumber } : {}),
      isAvailable: false,
      availability: 'offline',
      verificationStatus: 'pending',
    },
    extendedFieldsSynced,
    deferredFields,
  };
}

/**
 * Admin-only: Approve, reject, or suspend a registered delivery partner.
 * Syncs directly to AgriMart's shared `deliveryPartners/{userId}` collection.
 */
export async function updatePartnerVerificationStatus(
  actor: UserProfile,
  partner: DeliveryPartner,
  status: PartnerVerificationStatus,
): Promise<void> {
  if (!isAdminRole(actor.role)) {
    throw new Error('Only authorized administrators can update partner verification status.');
  }
  if (!auth.currentUser?.emailVerified) {
    throw new Error('Please sign in with your verified administrator account to update delivery partners.');
  }
  const partnerId = partner.id || partner.userId;
  const now = serverTimestamp();

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'deliveryPartners', partnerId), {
      verificationStatus: status,
      ...(status !== 'approved' ? { isAvailable: false } : {}),
      updatedAt: now,
    });

    batch.set(doc(db, 'auditLogs', makeEventId('aud')), {
      actorUid: actor.uid,
      actorEmail: actor.email.slice(0, 160),
      action: `delivery_${status}`,
      entityType: 'deliveryPartners',
      entityId: partnerId,
      summary: `Set delivery partner ${partner.fullName || partnerId} to ${status}.`.slice(0, 400),
      createdAt: now,
    });

    batch.set(doc(db, 'notifications', makeEventId('ntf')), {
      userId: partnerId,
      title: status === 'approved' ? 'Delivery partner approved' : `Partner status: ${status}`,
      message:
        status === 'approved'
          ? 'Your account has been approved. You can now accept eligible AgriMart deliveries.'
          : `Your delivery partner verification status was updated to ${status}.`,
      type: 'partner_verification',
      read: false,
      createdAt: now,
    });

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `deliveryPartners/${partnerId}`);
  }
}

/**
 * Admin-only: Atomically assign an approved delivery partner to a shipment request.
 * Uses status `'accepted'` to match AgriMart's live delivery status enum.
 * Synchronizes deliveryRequests, deliveryAssignments, sellerOrders, orders, shipments, and trackingEvents atomically.
 * Sends notifications non-blockingly after commit.
 */
export async function assignPartnerToRequest(
  actor: UserProfile,
  request: DeliveryRequest,
  partner: DeliveryPartner,
  note?: string,
): Promise<void> {
  if (!isAdminRole(actor.role) && actor.role !== 'delivery_manager') {
    throw new Error('Only authorized administrators or managers can assign partners.');
  }
  if (partner.verificationStatus !== 'approved') {
    throw new Error('Only admin-approved delivery partners can be assigned to orders.');
  }

  const authDiag = await ensureAuthenticatedActor(actor.uid);
  const shipmentId = request.shipmentId || (await findShipmentIdForSellerOrder(request.sellerOrderId));
  const now = serverTimestamp();
  const partnerId = partner.userId || partner.id || '';
  const partnerName = (partner.fullName || 'Delivery Partner').slice(0, 120);
  const partnerPhone = (partner.phone || '').slice(0, 20);
  const nextStatus: DeliveryStatus = 'accepted';
  const noteText =
    note?.trim().slice(0, 260) || `Admin assigned ${partnerName} to deliver your order.`;

  let requestStatusBefore: string | null = request.status || null;
  let partnerVerificationStatus: string | null = partner.verificationStatus || null;
  const writesAttempted: WriteAttemptLog[] = [];

  try {
    await runTransaction(db, async (tx) => {
      writesAttempted.length = 0;
      const reqRef = doc(db, 'deliveryRequests', request.id);
      const partnerRef = doc(db, 'deliveryPartners', partnerId);
      const assignRef = doc(db, 'deliveryAssignments', request.id);
      const shipmentRef = shipmentId ? doc(db, 'shipments', shipmentId) : null;

      const [reqSnap, partnerSnap, assignSnap, shipmentSnap] = await Promise.all([
        tx.get(reqRef),
        tx.get(partnerRef),
        tx.get(assignRef),
        shipmentRef ? tx.get(shipmentRef) : Promise.resolve(null),
      ]);

      if (!reqSnap.exists()) throw new Error('Delivery request no longer exists.');
      const current = reqSnap.data() as DeliveryRequest;
      requestStatusBefore = current.status || null;
      if (current.status === 'delivered' || current.status === 'cancelled') {
        throw new Error(`Cannot assign partner to a ${current.status} delivery.`);
      }

      partnerVerificationStatus = partnerSnap.exists()
        ? String((partnerSnap.data() as DeliveryPartner).verificationStatus || '')
        : null;
      if (!partnerSnap.exists() || partnerVerificationStatus !== 'approved') {
        throw new Error('Selected partner is no longer approved.');
      }

      const reqFields = {
        assignedPartnerId: partnerId,
        assignedPartnerName: partnerName,
        assignedPartnerPhone: partnerPhone,
        status: nextStatus,
        updatedAt: now,
      };
      writesAttempted.push({ collection: 'deliveryRequests', operation: 'update', path: `deliveryRequests/${request.id}`, changedFields: Object.keys(reqFields) });
      tx.update(reqRef, reqFields);

      if (assignSnap.exists()) {
        const assignUpdate = {
          partnerId,
          partnerName,
          partnerPhone,
          status: nextStatus,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'deliveryAssignments', operation: 'update', path: `deliveryAssignments/${request.id}`, changedFields: Object.keys(assignUpdate) });
        tx.update(assignRef, assignUpdate);
      } else {
        const assignCreate = {
          requestId: request.id,
          orderId: current.orderId,
          sellerOrderId: current.sellerOrderId,
          partnerId,
          partnerName,
          partnerPhone,
          customerId: current.customerId,
          sellerId: current.sellerId,
          storeName: (current.storeName || '').slice(0, 120),
          deliveryFee: Number(current.deliveryFee || 0),
          status: nextStatus,
          acceptedAt: now,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'deliveryAssignments', operation: 'create', path: `deliveryAssignments/${request.id}`, changedFields: Object.keys(assignCreate) });
        tx.set(assignRef, assignCreate);
      }

      if (current.sellerOrderId) {
        const sellerUpdate = {
          deliveryPartnerId: partnerId,
          deliveryPartnerName: partnerName,
          deliveryPartnerPhone: partnerPhone,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'sellerOrders', operation: 'update', path: `sellerOrders/${current.sellerOrderId}`, changedFields: Object.keys(sellerUpdate) });
        tx.update(doc(db, 'sellerOrders', current.sellerOrderId), sellerUpdate);
      }

      if (current.orderId) {
        const orderUpdate = {
          assignedPartnerId: partnerId,
          assignedPartnerName: partnerName,
          assignedPartnerPhone: partnerPhone,
          deliveryStatus: nextStatus,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'orders', operation: 'update', path: `orders/${current.orderId}`, changedFields: Object.keys(orderUpdate) });
        tx.update(doc(db, 'orders', current.orderId), orderUpdate);
      }

      if (shipmentRef && shipmentSnap?.exists()) {
        const prevHistory = Array.isArray(shipmentSnap.data()?.history) ? shipmentSnap.data()?.history : [];
        const shipUpdate = {
          deliveryPartnerId: partnerId,
          deliveryPartnerName: partnerName,
          status: nextStatus,
          history: [
            ...prevHistory,
            { status: nextStatus, note: noteText, timestamp: new Date().toISOString() },
          ],
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'shipments', operation: 'update', path: `shipments/${shipmentId}`, changedFields: Object.keys(shipUpdate) });
        tx.update(shipmentRef, shipUpdate);
      }

      const trkId = makeEventId('trk');
      const trkPayload = {
        orderId: current.orderId,
        sellerOrderId: current.sellerOrderId,
        requestId: request.id,
        customerId: current.customerId,
        sellerId: current.sellerId,
        assignedPartnerId: partnerId,
        status: nextStatus,
        note: noteText,
        updatedBy: authDiag.uid,
        location: null,
        timestamp: now,
      };
      writesAttempted.push({ collection: 'trackingEvents', operation: 'create', path: `trackingEvents/${trkId}`, changedFields: Object.keys(trkPayload) });
      tx.set(doc(db, 'trackingEvents', trkId), trkPayload);

      const audId = makeEventId('aud');
      writesAttempted.push({ collection: 'auditLogs', operation: 'create', path: `auditLogs/${audId}`, changedFields: ['actorUid', 'actorEmail', 'action', 'entityType', 'entityId', 'summary', 'createdAt'] });
      tx.set(doc(db, 'auditLogs', audId), {
        actorUid: authDiag.uid,
        actorEmail: actor.email.slice(0, 160),
        action: 'assign_delivery',
        entityType: 'deliveryRequests',
        entityId: request.id,
        summary: `Assigned ${partnerName} to ${current.sellerOrderNumber || request.id}.`.slice(0, 400),
        createdAt: now,
      });
    });

    await Promise.all([
      sendOrderNotificationBestEffort({
        userId: partnerId,
        title: `New delivery assigned (${request.sellerOrderNumber || request.orderNumber})`,
        message: `Pickup from ${request.storeName || 'farmer'} for order ${request.orderNumber}.`,
        type: 'delivery_request',
        orderId: request.orderId,
        deliveryRequestId: request.id,
      }),
      sendOrderNotificationBestEffort({
        userId: request.customerId,
        title: `Partner assigned for ${request.orderNumber}`,
        message: `${partnerName} has been assigned to deliver your shipment from ${request.storeName || 'the farmer'}.`,
        type: 'order_status',
        orderId: request.orderId,
        deliveryRequestId: request.id,
      }),
    ]);

    await notifyEcommerceSync(request.orderId, request.orderNumber, nextStatus, noteText);
    await publishTrackingSnapshot({
      orderId: request.orderId,
      orderNumber: request.orderNumber,
      status: nextStatus,
      partnerName,
    });
  } catch (err) {
    logDeliveryWriteDiagnostic({
      functionName: 'assignPartnerToRequest',
      requestId: request.id,
      uid: authDiag.uid,
      emailVerifiedProp: authDiag.emailVerifiedProp,
      emailVerifiedClaim: authDiag.emailVerifiedClaim,
      partnerVerificationStatus,
      requestStatusBefore,
      targetStatus: nextStatus,
      writesAttempted,
      err,
    });
    handleFirestoreError(err, OperationType.UPDATE, `deliveryRequests/${request.id}`);
  }
}

/**
 * Atomic transaction allowing ONLY an approved delivery partner to accept an eligible
 * unassigned request (or a request pre-assigned to them). Prevents double-claims.
 * Authorizes strictly via `deliveryPartners/{auth.uid}.verificationStatus === 'approved'`,
 * independent of `users/{uid}.role` (preserves customer account & order history).
 */
export async function acceptDeliveryRequestAtomic(
  actor: UserProfile,
  partner: DeliveryPartner,
  request: DeliveryRequest,
): Promise<void> {
  if (partner.verificationStatus !== 'approved') {
    throw new Error('Your delivery partner account must be approved by an admin before accepting orders.');
  }

  const authDiag = await ensureAuthenticatedActor(actor.uid);
  const shipmentId = request.shipmentId || (await findShipmentIdForSellerOrder(request.sellerOrderId));
  const now = serverTimestamp();
  const partnerName = (partner.fullName || getUserDisplayName(actor)).slice(0, 120);
  const partnerPhone = (partner.phone || '').slice(0, 20);
  const noteText = `${partnerName} accepted shipment ${request.sellerOrderNumber || request.orderNumber}.`;

  let requestStatusBefore: string | null = request.status || null;
  let partnerVerificationStatus: string | null = partner.verificationStatus || null;
  const writesAttempted: WriteAttemptLog[] = [];

  try {
    await runTransaction(db, async (tx) => {
      writesAttempted.length = 0;
      const reqRef = doc(db, 'deliveryRequests', request.id);
      const userRef = doc(db, 'users', authDiag.uid);
      const partnerRef = doc(db, 'deliveryPartners', authDiag.uid);
      const assignRef = doc(db, 'deliveryAssignments', request.id);
      const shipmentRef = shipmentId ? doc(db, 'shipments', shipmentId) : null;

      const [reqSnap, userSnap, partnerSnap, assignSnap, shipmentSnap] = await Promise.all([
        tx.get(reqRef),
        tx.get(userRef),
        tx.get(partnerRef),
        tx.get(assignRef),
        shipmentRef ? tx.get(shipmentRef) : Promise.resolve(null),
      ]);

      const active = isUserRecordActive(userSnap.exists() ? (userSnap.data() as Record<string, unknown>) : null);
      if (!active) {
        throw new Error('Your account is not active and cannot accept delivery orders.');
      }

      partnerVerificationStatus = partnerSnap.exists()
        ? String((partnerSnap.data() as DeliveryPartner).verificationStatus || '')
        : null;
      if (!partnerSnap.exists() || partnerVerificationStatus !== 'approved') {
        throw new Error('Partner approval required before accepting orders.');
      }
      if (!reqSnap.exists()) throw new Error('Delivery request not found.');

      const current = reqSnap.data() as DeliveryRequest;
      requestStatusBefore = current.status || null;
      const isUnassigned = !current.assignedPartnerId;
      const canClaimOpen = current.status === 'pending' && isUnassigned;
      const canAcceptAssigned =
        current.status === 'partner_assigned' && current.assignedPartnerId === authDiag.uid;

      if (!canClaimOpen && !canAcceptAssigned) {
        throw new Error('This shipment has already been accepted or reassigned to another partner.');
      }

      const reqUpdate = {
        assignedPartnerId: authDiag.uid,
        assignedPartnerName: partnerName,
        assignedPartnerPhone: partnerPhone,
        status: 'accepted' as DeliveryStatus,
        updatedAt: now,
      };
      writesAttempted.push({ collection: 'deliveryRequests', operation: 'update', path: `deliveryRequests/${request.id}`, changedFields: Object.keys(reqUpdate) });
      tx.update(reqRef, reqUpdate);

      if (assignSnap.exists()) {
        const assignUpdate = {
          status: 'accepted' as DeliveryStatus,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'deliveryAssignments', operation: 'update', path: `deliveryAssignments/${request.id}`, changedFields: Object.keys(assignUpdate) });
        tx.update(assignRef, assignUpdate);
      } else {
        const assignCreate = {
          requestId: request.id,
          orderId: current.orderId,
          sellerOrderId: current.sellerOrderId,
          partnerId: authDiag.uid,
          partnerName,
          partnerPhone,
          customerId: current.customerId,
          sellerId: current.sellerId,
          storeName: (current.storeName || '').slice(0, 120),
          deliveryFee: Number(current.deliveryFee || 0),
          status: 'accepted' as DeliveryStatus,
          acceptedAt: now,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'deliveryAssignments', operation: 'create', path: `deliveryAssignments/${request.id}`, changedFields: Object.keys(assignCreate) });
        tx.set(assignRef, assignCreate);
      }

      if (current.sellerOrderId) {
        const sellerUpdate = {
          deliveryPartnerId: authDiag.uid,
          deliveryPartnerName: partnerName,
          deliveryPartnerPhone: partnerPhone,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'sellerOrders', operation: 'update', path: `sellerOrders/${current.sellerOrderId}`, changedFields: Object.keys(sellerUpdate) });
        tx.update(doc(db, 'sellerOrders', current.sellerOrderId), sellerUpdate);
      }

      if (current.orderId) {
        const orderUpdate = {
          assignedPartnerId: authDiag.uid,
          assignedPartnerName: partnerName,
          assignedPartnerPhone: partnerPhone,
          deliveryStatus: 'accepted' as DeliveryStatus,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'orders', operation: 'update', path: `orders/${current.orderId}`, changedFields: Object.keys(orderUpdate) });
        tx.update(doc(db, 'orders', current.orderId), orderUpdate);
      }

      if (shipmentRef && shipmentSnap?.exists()) {
        const prevHistory = Array.isArray(shipmentSnap.data()?.history) ? shipmentSnap.data()?.history : [];
        const shipUpdate = {
          deliveryPartnerId: authDiag.uid,
          deliveryPartnerName: partnerName,
          status: 'accepted' as DeliveryStatus,
          history: [
            ...prevHistory,
            { status: 'accepted', note: noteText, timestamp: new Date().toISOString() },
          ],
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'shipments', operation: 'update', path: `shipments/${shipmentId}`, changedFields: Object.keys(shipUpdate) });
        tx.update(shipmentRef, shipUpdate);
      }

      const trkId = makeEventId('trk');
      const trkPayload = {
        orderId: current.orderId,
        sellerOrderId: current.sellerOrderId,
        requestId: request.id,
        customerId: current.customerId,
        sellerId: current.sellerId,
        assignedPartnerId: authDiag.uid,
        status: 'accepted' as DeliveryStatus,
        note: noteText,
        updatedBy: authDiag.uid,
        location: null,
        timestamp: now,
      };
      writesAttempted.push({ collection: 'trackingEvents', operation: 'create', path: `trackingEvents/${trkId}`, changedFields: Object.keys(trkPayload) });
      tx.set(doc(db, 'trackingEvents', trkId), trkPayload);
    });

    // Non-blocking customer notification (runs after atomic commit)
    await sendOrderNotificationBestEffort({
      userId: request.customerId,
      title: `Order ${request.orderNumber} accepted`,
      message: `${partnerName} is heading to ${request.storeName || 'the farmer'} for pickup.`,
      type: 'order_status',
      orderId: request.orderId,
      deliveryRequestId: request.id,
    });

    await notifyEcommerceSync(request.orderId, request.orderNumber, 'accepted', noteText);
    await publishTrackingSnapshot({
      orderId: request.orderId,
      orderNumber: request.orderNumber,
      status: 'accepted',
      partnerName,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (
      rawMsg.includes('Partner approval required') ||
      rawMsg.includes('Delivery request not found') ||
      rawMsg.includes('already been accepted')
    ) {
      throw err;
    }
    logDeliveryWriteDiagnostic({
      functionName: 'acceptDeliveryRequestAtomic',
      requestId: request.id,
      uid: authDiag.uid,
      emailVerifiedProp: authDiag.emailVerifiedProp,
      emailVerifiedClaim: authDiag.emailVerifiedClaim,
      partnerVerificationStatus,
      requestStatusBefore,
      targetStatus: 'accepted',
      writesAttempted,
      err,
    });
    handleFirestoreError(err, OperationType.UPDATE, `deliveryRequests/${request.id}`);
  }
}

/**
 * Atomic rejection: releases shipment back to pending (`Awaiting Partner`) queue.
 */
export async function rejectDeliveryRequestAtomic(
  actor: UserProfile,
  request: DeliveryRequest,
  reason: string,
): Promise<void> {
  const authDiag = await ensureAuthenticatedActor(actor.uid);
  const now = serverTimestamp();
  const noteText = reason.trim().slice(0, 240) || 'Partner declined assignment; returned to queue.';
  let requestStatusBefore: string | null = request.status || null;
  let partnerVerificationStatus: string | null = null;
  const writesAttempted: WriteAttemptLog[] = [];

  try {
    await runTransaction(db, async (tx) => {
      writesAttempted.length = 0;
      const reqRef = doc(db, 'deliveryRequests', request.id);
      const partnerRef = doc(db, 'deliveryPartners', authDiag.uid);
      const [reqSnap, partnerSnap] = await Promise.all([tx.get(reqRef), tx.get(partnerRef)]);
      partnerVerificationStatus = partnerSnap.exists()
        ? String((partnerSnap.data() as DeliveryPartner).verificationStatus || '')
        : null;
      if (!reqSnap.exists()) throw new Error('Delivery request not found.');
      const current = reqSnap.data() as DeliveryRequest;
      requestStatusBefore = current.status || null;
      const isAdmin = isAdminRole(actor.role);
      if (!isAdmin && current.assignedPartnerId !== authDiag.uid) {
        throw new Error('Only the assigned partner or an admin can release this shipment.');
      }

      const prevRejected = Array.isArray(current.rejectedBy) ? current.rejectedBy : [];
      const nextRejected = prevRejected.includes(authDiag.uid) ? prevRejected : [...prevRejected, authDiag.uid];

      const reqUpdate = {
        assignedPartnerId: null,
        assignedPartnerName: null,
        assignedPartnerPhone: null,
        rejectedBy: nextRejected,
        status: 'pending' as DeliveryStatus,
        updatedAt: now,
      };
      writesAttempted.push({ collection: 'deliveryRequests', operation: 'update', path: `deliveryRequests/${request.id}`, changedFields: Object.keys(reqUpdate) });
      tx.update(reqRef, reqUpdate);

      if (current.sellerOrderId) {
        const sellerUpdate = {
          deliveryPartnerId: '',
          deliveryPartnerName: '',
          deliveryPartnerPhone: '',
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'sellerOrders', operation: 'update', path: `sellerOrders/${current.sellerOrderId}`, changedFields: Object.keys(sellerUpdate) });
        tx.update(doc(db, 'sellerOrders', current.sellerOrderId), sellerUpdate);
      }

      if (current.orderId) {
        const orderUpdate = {
          assignedPartnerId: null,
          assignedPartnerName: null,
          assignedPartnerPhone: null,
          deliveryStatus: 'pending' as DeliveryStatus,
          updatedAt: now,
        };
        writesAttempted.push({ collection: 'orders', operation: 'update', path: `orders/${current.orderId}`, changedFields: Object.keys(orderUpdate) });
        tx.update(doc(db, 'orders', current.orderId), orderUpdate);
      }

      const trkId = makeEventId('trk');
      const trkPayload = {
        orderId: current.orderId,
        sellerOrderId: current.sellerOrderId,
        requestId: request.id,
        customerId: current.customerId,
        sellerId: current.sellerId,
        assignedPartnerId: null,
        status: 'pending' as DeliveryStatus,
        note: noteText,
        updatedBy: authDiag.uid,
        location: null,
        timestamp: now,
      };
      writesAttempted.push({ collection: 'trackingEvents', operation: 'create', path: `trackingEvents/${trkId}`, changedFields: Object.keys(trkPayload) });
      tx.set(doc(db, 'trackingEvents', trkId), trkPayload);
    });

    await publishTrackingSnapshot({
      orderId: request.orderId,
      orderNumber: request.orderNumber,
      status: 'pending',
      partnerName: null,
    });
  } catch (err) {
    logDeliveryWriteDiagnostic({
      functionName: 'rejectDeliveryRequestAtomic',
      requestId: request.id,
      uid: authDiag.uid,
      emailVerifiedProp: authDiag.emailVerifiedProp,
      emailVerifiedClaim: authDiag.emailVerifiedClaim,
      partnerVerificationStatus,
      requestStatusBefore,
      targetStatus: 'pending',
      writesAttempted,
      err,
    });
    handleFirestoreError(err, OperationType.UPDATE, `deliveryRequests/${request.id}`);
  }
}

/**
 * Atomic workflow status transition enforcing:
 * - Strict sequential chain: pending -> accepted -> pickup_confirmed -> picked_up -> out_for_delivery -> delivered
 * - Assigned partner ownership (`auth.uid === current.assignedPartnerId`)
 * - Active user account (`isActiveUser()`) + approved `deliveryPartners/{uid}` profile (customer role preserved)
 * - Partner `deliveryRequests` updates modify ONLY: `status`, optional `liveLocation`, `updatedAt` (`serverTimestamp()`)
 * - Partner `deliveryAssignments` updates modify ONLY: `status`, optional `completedAt` (only on `delivered`), `updatedAt`
 * - `trackingEvents` record uses `updatedBy: auth.uid` and `timestamp: serverTimestamp()`
 *
 * Keeps the core atomic transaction strictly to `deliveryRequests`, `deliveryAssignments`, and `trackingEvents`
 * (plus `auditLogs` for admins) so restricted partner writes on `orders`/`sellerOrders`/`shipments` can never
 * roll back Confirm Pickup. Secondary order documents sync immediately after commit via best-effort updates.
 */
export async function transitionDeliveryRequestStatus(
  actor: UserProfile,
  request: DeliveryRequest,
  nextStatus: DeliveryStatus,
  note: string,
  extra?: {
    failureReason?: string;
    liveLocation?: { lat: number; lng: number; heading?: number; speedKmh?: number; updatedAt?: unknown };
  },
): Promise<void> {
  const authDiag = await ensureAuthenticatedActor(actor.uid);
  const shipmentId = request.shipmentId || (await findShipmentIdForSellerOrder(request.sellerOrderId));
  const now = serverTimestamp();
  const noteText = note.trim().slice(0, 260) || `Delivery status updated to ${nextStatus.replace(/_/g, ' ')}.`;

  let requestStatusBefore: string | null = request.status || null;
  let partnerVerificationStatus: string | null = null;
  let userActive = true;
  let assignedPartnerMatch = false;
  let assignmentPartnerMatch = true;
  let schemaCheck: Record<string, unknown> | undefined;
  let committedOrderId = request.orderId || '';
  let committedSellerOrderId = request.sellerOrderId || '';
  let committedByAdmin = false;
  const writesAttempted: WriteAttemptLog[] = [];

  try {
    await runTransaction(db, async (tx) => {
      writesAttempted.length = 0;
      const reqRef = doc(db, 'deliveryRequests', request.id);
      const userRef = doc(db, 'users', authDiag.uid);
      const partnerRef = doc(db, 'deliveryPartners', authDiag.uid);
      const assignRef = doc(db, 'deliveryAssignments', request.id);

      const [reqSnap, userSnap, partnerSnap, assignSnap] = await Promise.all([
        tx.get(reqRef),
        tx.get(userRef),
        tx.get(partnerRef),
        tx.get(assignRef),
      ]);

      if (!reqSnap.exists()) throw new Error('Delivery request not found.');
      const current = reqSnap.data() as DeliveryRequest;
      requestStatusBefore = current.status || null;
      committedOrderId = current.orderId || request.orderId || '';
      committedSellerOrderId = current.sellerOrderId || request.sellerOrderId || '';

      const userData = userSnap.exists() ? (userSnap.data() as Record<string, unknown>) : null;
      const partnerData = partnerSnap.exists() ? (partnerSnap.data() as Record<string, unknown>) : null;
      const assignData = assignSnap.exists() ? (assignSnap.data() as Record<string, unknown>) : null;
      const liveLoc = current.liveLocation;

      // Safe schema flags only (no PII, no customer contact/address info, no credentials)
      const safeType = (v: unknown) =>
        v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
      schemaCheck = {
        assignExists: assignSnap.exists(),
        assignStatus: assignData ? String(assignData.status || '') : null,
        assignStatusMatchesRequest: assignData ? String(assignData.status || '') === String(current.status || '') : null,
        assignHasAcceptedAt: assignData ? 'acceptedAt' in assignData && Boolean(assignData.acceptedAt) : null,
        assignAcceptedAtType:
          assignData && 'acceptedAt' in assignData
            ? typeof (assignData.acceptedAt as { toDate?: unknown } | null)?.toDate === 'function'
              ? 'timestamp'
              : safeType(assignData.acceptedAt)
            : 'missing',
        userDocRole: userData ? String(userData.role || '') : null,
        userDocStatus: userData ? String(userData.status || '') : null,
        reqHasOrderId: typeof current.orderId === 'string' && current.orderId.length > 0,
        reqHasSellerOrderId: typeof current.sellerOrderId === 'string' && current.sellerOrderId.length > 0,
        reqHasCustomerId: typeof current.customerId === 'string' && current.customerId.length > 0,
        reqHasSellerId: typeof current.sellerId === 'string' && current.sellerId.length > 0,
        reqHasLiveLocation: 'liveLocation' in current,
        reqLiveLocationValid:
          !('liveLocation' in current) ||
          liveLoc === null ||
          (typeof liveLoc === 'object' &&
            typeof liveLoc.lat === 'number' &&
            typeof liveLoc.lng === 'number'),
        reqFieldTypes: {
          orderId: safeType(current.orderId),
          sellerOrderId: safeType(current.sellerOrderId),
          customerId: safeType(current.customerId),
          sellerId: safeType(current.sellerId),
          assignedPartnerId: safeType(current.assignedPartnerId),
          status: safeType(current.status),
          deliveryFee: safeType(current.deliveryFee),
          orderTotal: safeType(current.orderTotal),
          paymentStatus: safeType(current.paymentStatus),
        },
        reqKeys: Object.keys(current).sort(),
        assignKeys: assignData ? Object.keys(assignData).sort() : [],
        partnerDocKeys: partnerData ? Object.keys(partnerData).sort() : [],
      };

      if (!authDiag.emailVerifiedClaim) {
        throw new Error('Your email verification claim is missing or could not be verified from your login token. Please sign out, verify your email, and sign in again.');
      }

      const hasValidReqIds =
        typeof current.orderId === 'string' &&
        current.orderId.length > 0 &&
        typeof current.sellerOrderId === 'string' &&
        current.sellerOrderId.length > 0 &&
        typeof current.customerId === 'string' &&
        current.customerId.length > 0 &&
        typeof current.sellerId === 'string' &&
        current.sellerId.length > 0;
      if (!hasValidReqIds) {
        throw new Error('This legacy delivery request is missing required order, seller, or customer IDs and cannot be updated safely.');
      }

      if (
        'liveLocation' in current &&
        liveLoc !== null &&
        !(typeof liveLoc === 'object' && typeof liveLoc.lat === 'number' && typeof liveLoc.lng === 'number')
      ) {
        throw new Error('This delivery request contains an invalid liveLocation value and cannot be updated until repaired by an admin.');
      }

      userActive = isUserRecordActive(userData);
      if (!userActive) {
        throw new Error('Your account is not active and cannot update delivery statuses.');
      }

      partnerVerificationStatus = partnerData
        ? String((partnerData as unknown as DeliveryPartner).verificationStatus || '')
        : null;

      const isAdmin = isAdminRole(actor.role) || actor.role === 'delivery_manager';
      committedByAdmin = isAdmin;
      const isApprovedPartner = partnerSnap.exists() && partnerVerificationStatus === 'approved';
      const isAssignedPartner = typeof current.assignedPartnerId === 'string' && current.assignedPartnerId === authDiag.uid;
      assignedPartnerMatch = isAssignedPartner;

      if (!isAdmin && !(isApprovedPartner && isAssignedPartner)) {
        throw new Error('Only the assigned approved delivery partner or an authorized administrator can update this delivery.');
      }

      if (assignSnap.exists()) {
        const existingAssignPartnerId = String(assignSnap.data()?.partnerId || '');
        assignmentPartnerMatch = existingAssignPartnerId === authDiag.uid;
        if (!isAdmin && !assignmentPartnerMatch) {
          throw new Error('Delivery assignment partner ID does not match the authenticated partner.');
        }
      }

      if (!isAdmin && nextStatus === 'delivered') {
        throw new Error(
          'Only the customer can confirm receipt and mark this order Delivered. Use "Request Delivery Confirmation" instead.',
        );
      }

      const allowedNext = isAdmin
        ? VALID_TRANSITIONS[current.status] || []
        : PARTNER_ALLOWED_TRANSITIONS[current.status] || [];
      if (!allowedNext.includes(nextStatus)) {
        throw new Error(`Invalid status transition from "${current.status}" to "${nextStatus}". Follow the required delivery sequence without skipping steps.`);
      }

      // Strictly permitted fields for assigned partner updates: status, liveLocation (only when provided), updatedAt
      const reqUpdates: Record<string, unknown> = {
        status: nextStatus,
        updatedAt: now,
      };
      if (extra?.liveLocation) {
        reqUpdates.liveLocation = {
          lat: extra.liveLocation.lat,
          lng: extra.liveLocation.lng,
          ...(typeof extra.liveLocation.heading === 'number' ? { heading: extra.liveLocation.heading } : {}),
          ...(typeof extra.liveLocation.speedKmh === 'number' ? { speedKmh: extra.liveLocation.speedKmh } : {}),
          updatedAt: extra.liveLocation.updatedAt ?? new Date().toISOString(),
        };
      }
      if (isAdmin && extra?.failureReason !== undefined) {
        reqUpdates.failureReason = extra.failureReason.trim().slice(0, 260);
      }

      writesAttempted.push({
        collection: 'deliveryRequests',
        operation: 'update',
        path: `deliveryRequests/${request.id}`,
        changedFields: Object.keys(reqUpdates),
      });
      tx.update(reqRef, reqUpdates);

      if (current.assignedPartnerId) {
        if (assignSnap.exists()) {
          // Modify ONLY: status, completedAt (only on delivered), updatedAt
          const assignUpdate: Record<string, unknown> = {
            status: nextStatus,
            updatedAt: now,
          };
          if (nextStatus === 'delivered') {
            assignUpdate.completedAt = now;
          }
          writesAttempted.push({
            collection: 'deliveryAssignments',
            operation: 'update',
            path: `deliveryAssignments/${request.id}`,
            changedFields: Object.keys(assignUpdate),
          });
          tx.update(assignRef, assignUpdate);
        } else {
          // Safe backfill for an existing accepted assignment created before deliveryAssignments doc existed
          const assignCreate: Record<string, unknown> = {
            requestId: request.id,
            orderId: current.orderId,
            sellerOrderId: current.sellerOrderId,
            partnerId: current.assignedPartnerId,
            partnerName: (current.assignedPartnerName || '').slice(0, 120),
            partnerPhone: (current.assignedPartnerPhone || '').slice(0, 20),
            customerId: current.customerId,
            sellerId: current.sellerId,
            storeName: (current.storeName || '').slice(0, 120),
            deliveryFee: Number(current.deliveryFee || 0),
            status: nextStatus,
            acceptedAt: now,
            ...(nextStatus === 'delivered' ? { completedAt: now } : {}),
            updatedAt: now,
          };
          writesAttempted.push({
            collection: 'deliveryAssignments',
            operation: 'create',
            path: `deliveryAssignments/${request.id}`,
            changedFields: Object.keys(assignCreate),
          });
          tx.set(assignRef, assignCreate);
        }
      }

      const trkId = makeEventId('trk');
      const trkPayload = {
        orderId: String(current.orderId || ''),
        sellerOrderId: String(current.sellerOrderId || ''),
        requestId: request.id,
        customerId: String(current.customerId || ''),
        sellerId: String(current.sellerId || ''),
        assignedPartnerId: current.assignedPartnerId || authDiag.uid,
        status: nextStatus,
        note: noteText,
        updatedBy: authDiag.uid,
        location: extra?.liveLocation
          ? { lat: extra.liveLocation.lat, lng: extra.liveLocation.lng }
          : null,
        timestamp: now,
      };
      writesAttempted.push({
        collection: 'trackingEvents',
        operation: 'create',
        path: `trackingEvents/${trkId}`,
        changedFields: Object.keys(trkPayload),
      });
      tx.set(doc(db, 'trackingEvents', trkId), trkPayload);

      if (isAdmin) {
        const audId = makeEventId('aud');
        writesAttempted.push({
          collection: 'auditLogs',
          operation: 'create',
          path: `auditLogs/${audId}`,
          changedFields: ['actorUid', 'actorEmail', 'action', 'entityType', 'entityId', 'summary', 'createdAt'],
        });
        tx.set(doc(db, 'auditLogs', audId), {
          actorUid: authDiag.uid,
          actorEmail: actor.email.slice(0, 160),
          action: `delivery_status_${nextStatus}`,
          entityType: 'deliveryRequests',
          entityId: request.id,
          summary: noteText.slice(0, 400),
          createdAt: now,
        });
      }
    });

    // Post-commit non-blocking sync for secondary order documents (never rolls back core delivery state).
    // AgriMart's Customer Tracking Dashboard reads `deliveryRequests` and `trackingEvents` in real time.
    await syncRelatedOrderDocsBestEffort({
      orderId: committedOrderId,
      sellerOrderId: committedSellerOrderId,
      shipmentId: committedByAdmin || shipmentId ? shipmentId : null,
      actorUid: authDiag.uid,
      isAdmin: committedByAdmin,
      nextStatus,
      noteText,
    });

    // Non-blocking customer notification (runs after atomic commit)
    await sendOrderNotificationBestEffort({
      userId: request.customerId,
      title: `Order ${request.orderNumber}: ${nextStatus.replace(/_/g, ' ')}`,
      message: noteText,
      type: 'order_status',
      orderId: request.orderId,
      deliveryRequestId: request.id,
    });

    await notifyEcommerceSync(request.orderId, request.orderNumber, nextStatus, noteText);
    await publishTrackingSnapshot({
      orderId: request.orderId,
      orderNumber: request.orderNumber,
      status: nextStatus,
      partnerName: request.assignedPartnerName,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (
      rawMsg.includes('Only the assigned approved delivery partner') ||
      rawMsg.includes('Only the customer can confirm receipt') ||
      rawMsg.includes('Delivery assignment partner ID does not match') ||
      rawMsg.includes('Invalid status transition') ||
      rawMsg.includes('Your account is not active') ||
      rawMsg.includes('Your email verification claim is missing') ||
      rawMsg.includes('This legacy delivery request is missing required') ||
      rawMsg.includes('invalid liveLocation value') ||
      rawMsg.includes('Delivery request not found')
    ) {
      throw err;
    }
    logDeliveryWriteDiagnostic({
      functionName: 'transitionDeliveryRequestStatus',
      requestId: request.id,
      uid: authDiag.uid,
      emailVerifiedProp: authDiag.emailVerifiedProp,
      emailVerifiedClaim: authDiag.emailVerifiedClaim,
      partnerVerificationStatus,
      userActive,
      assignedPartnerMatch,
      assignmentPartnerMatch,
      requestStatusBefore,
      targetStatus: nextStatus,
      writesAttempted,
      schemaCheck,
      err,
    });
    const code = (err as { code?: string })?.code;
    if (code === 'permission-denied') {
      const collections = Array.from(new Set(writesAttempted.map((w) => w.collection))).join(', ');
      throw new Error(
        `Firestore denied the atomic status update (${requestStatusBefore} → ${nextStatus}) across [${collections || 'deliveryRequests'}] in database ${FIRESTORE_DATABASE_ID}. Publish the updated Firestore security rules for deliveryRequests, deliveryAssignments, and trackingEvents (plus helper functions) in Firebase Console and try again.`,
      );
    }
    handleFirestoreError(err, OperationType.UPDATE, `deliveryRequests/${request.id}`);
  }
}

/**
 * Reconciles existing confirmed AgriMart sellerOrders that do not yet have a `deliveryRequests/dreq_{sellerOrderId}` document.
 * Strictly idempotent via `runTransaction` — never duplicates or alters payment records.
 */
export async function reconcileConfirmedOrders(
  actor: UserProfile,
): Promise<{
  checked: number;
  created: number;
  skippedIneligible: number;
  alreadySynced: number;
  assignmentsBackfilled: number;
}> {
  if (!isAdminRole(actor.role)) {
    throw new Error('Only authorized administrators can reconcile orders.');
  }

  const [ordersSnap, sellerOrdersSnap, shipmentsSnap, existingReqsSnap] = await Promise.all([
    getDocs(query(collection(db, 'orders'), limit(200))),
    getDocs(query(collection(db, 'sellerOrders'), limit(300))),
    getDocs(query(collection(db, 'shipments'), limit(300))),
    getDocs(query(collection(db, 'deliveryRequests'), limit(300))),
  ]);

  const ordersById = new Map<string, AgriMartOrder>();
  ordersSnap.docs.forEach((d) => ordersById.set(d.id, { id: d.id, ...(d.data() as Omit<AgriMartOrder, 'id'>) }));

  const shipmentsBySellerOrder = new Map<string, Shipment>();
  shipmentsSnap.docs.forEach((d) => {
    const s = { id: d.id, ...(d.data() as Omit<Shipment, 'id'>) };
    if (s.sellerOrderId) shipmentsBySellerOrder.set(s.sellerOrderId, s);
  });

  let created = 0;
  let skippedIneligible = 0;
  let alreadySynced = 0;
  let assignmentsBackfilled = 0;

  for (const soDoc of sellerOrdersSnap.docs) {
    const so = { id: soDoc.id, ...(soDoc.data() as Omit<SellerOrder, 'id'>) };
    const parent = ordersById.get(so.mainOrderId);
    if (!parent) {
      skippedIneligible += 1;
      continue;
    }

    const orderStatusLower = (so.status || parent.orderStatus || '').toLowerCase();
    if (orderStatusLower === 'cancelled' || orderStatusLower === 'refunded') {
      skippedIneligible += 1;
      continue;
    }

    if (!isPaymentEligibleForDelivery(parent.paymentMethod, parent.paymentStatus)) {
      skippedIneligible += 1;
      continue;
    }

    const requestId = `dreq_${so.id}`;
    const shipment = shipmentsBySellerOrder.get(so.id);
    const now = serverTimestamp();

    const wasCreated = await runTransaction(db, async (tx) => {
      const reqRef = doc(db, 'deliveryRequests', requestId);
      const existing = await tx.get(reqRef);
      if (existing.exists()) return false;

      const pickupAddress = shipment?.pickupLocation
        ? { storeName: so.storeName, line1: shipment.pickupLocation }
        : { storeName: so.storeName, line1: so.storeName };

      tx.set(reqRef, {
        orderId: so.mainOrderId,
        orderNumber: parent.orderNumber || so.mainOrderId,
        sellerOrderId: so.id,
        sellerOrderNumber: so.sellerOrderNumber || so.id,
        shipmentId: shipment?.id || '',
        customerId: so.customerId || parent.customerId || '',
        customerName: so.customerName || '',
        sellerId: so.sellerId || '',
        storeName: so.storeName || '',
        pickupAddress,
        deliveryAddress: shipment?.deliveryAddress || parent.deliveryAddress || '',
        items: Array.isArray(so.items) ? so.items : [],
        orderTotal: Number(so.subtotal || 0),
        deliveryFee: 0,
        paymentMethod: parent.paymentMethod || 'cod',
        paymentStatus: parent.paymentStatus || 'pending',
        assignedPartnerId: so.deliveryPartnerId || null,
        assignedPartnerName: so.deliveryPartnerName || null,
        assignedPartnerPhone: so.deliveryPartnerPhone || null,
        rejectedBy: [],
        status: so.deliveryPartnerId ? 'accepted' : 'pending',
        trackingCode: so.trackingCode || shipment?.trackingCode || '',
        createdAt: now,
        updatedAt: now,
      });

      tx.set(doc(db, 'trackingEvents', makeEventId('trk')), {
        orderId: so.mainOrderId,
        sellerOrderId: so.id,
        requestId,
        customerId: so.customerId || parent.customerId || '',
        sellerId: so.sellerId || '',
        assignedPartnerId: so.deliveryPartnerId || null,
        status: so.deliveryPartnerId ? 'accepted' : 'pending',
        note: `Reconciled delivery request for ${so.sellerOrderNumber || so.id}.`,
        updatedBy: actor.uid,
        location: null,
        timestamp: now,
      });

      return true;
    });

    if (wasCreated) created += 1;
    else alreadySynced += 1;
  }

  // Safely reconcile existing accepted deliveryRequests missing a deliveryAssignments/{id} doc
  // (never duplicates requests, never overwrites acceptedAt, never deletes orders).
  const activeStatuses = new Set(['accepted', 'partner_assigned', 'pickup_confirmed', 'picked_up', 'out_for_delivery', 'delivered']);
  for (const reqDoc of existingReqsSnap.docs) {
    const reqData = reqDoc.data() as DeliveryRequest;
    if (!reqData.assignedPartnerId || !activeStatuses.has(reqData.status)) continue;
    const backfilled = await runTransaction(db, async (tx) => {
      const assignRef = doc(db, 'deliveryAssignments', reqDoc.id);
      const assignSnap = await tx.get(assignRef);
      if (assignSnap.exists()) return false;
      const now = serverTimestamp();
      tx.set(assignRef, {
        requestId: reqDoc.id,
        orderId: reqData.orderId || '',
        sellerOrderId: reqData.sellerOrderId || '',
        partnerId: reqData.assignedPartnerId,
        partnerName: (reqData.assignedPartnerName || '').slice(0, 120),
        partnerPhone: (reqData.assignedPartnerPhone || '').slice(0, 20),
        customerId: reqData.customerId || '',
        sellerId: reqData.sellerId || '',
        storeName: (reqData.storeName || '').slice(0, 120),
        deliveryFee: Number(reqData.deliveryFee || 0),
        status: reqData.status,
        acceptedAt: now,
        updatedAt: now,
      });
      return true;
    });
    if (backfilled) assignmentsBackfilled += 1;
  }

  return {
    checked: sellerOrdersSnap.size,
    created,
    skippedIneligible,
    alreadySynced,
    assignmentsBackfilled,
  };
}

/**
 * Free, zero-secret Customer Delivery Confirmation workflow.
 * Creates `deliveryConfirmations/{requestId}` with status `awaiting_customer` and `serverTimestamp()`.
 * Only the assigned, approved, active, email-verified delivery partner can request confirmation
 * once the shipment reaches `out_for_delivery`. Does not mark `deliveryRequests` as `delivered`
 * and does not call any external OTP API or require service account credentials.
 */
export async function requestDeliveryConfirmation(
  actor: UserProfile,
  request: DeliveryRequest,
): Promise<{ status: DeliveryConfirmation['status']; alreadyRequested: boolean }> {
  const authDiag = await ensureAuthenticatedActor(actor.uid);
  const now = serverTimestamp();

  let requestStatusBefore: string | null = request.status || null;
  let partnerVerificationStatus: string | null = null;
  let userActive = false;
  let assignedPartnerMatch = false;
  let schemaCheck: Record<string, unknown> | undefined;
  const writesAttempted: WriteAttemptLog[] = [];

  try {
    const result = await runTransaction(db, async (tx) => {
      writesAttempted.length = 0;
      const reqRef = doc(db, 'deliveryRequests', request.id);
      const userRef = doc(db, 'users', authDiag.uid);
      const partnerRef = doc(db, 'deliveryPartners', authDiag.uid);
      const confirmRef = doc(db, 'deliveryConfirmations', request.id);

      const [reqSnap, userSnap, partnerSnap, confirmSnap] = await Promise.all([
        tx.get(reqRef),
        tx.get(userRef),
        tx.get(partnerRef),
        tx.get(confirmRef),
      ]);

      const current = reqSnap.exists() ? (reqSnap.data() as DeliveryRequest) : null;
      const userData = userSnap.exists() ? (userSnap.data() as Record<string, unknown>) : null;
      const partnerData = partnerSnap.exists() ? (partnerSnap.data() as Record<string, unknown>) : null;
      const existingConfirm = confirmSnap.exists()
        ? (confirmSnap.data() as Partial<DeliveryConfirmation>)
        : null;

      requestStatusBefore = current?.status || null;
      userActive = userSnap.exists() && isUserRecordActive(userData);
      partnerVerificationStatus = partnerData
        ? String((partnerData as unknown as DeliveryPartner).verificationStatus || '')
        : null;
      const isApprovedPartner = partnerSnap.exists() && partnerVerificationStatus === 'approved';
      assignedPartnerMatch =
        typeof current?.assignedPartnerId === 'string' && current.assignedPartnerId === authDiag.uid;

      // Safe diagnostic flags only (no PII, no customer contact/address, no tokens)
      schemaCheck = {
        reqExists: reqSnap.exists(),
        reqIsOutForDelivery: current?.status === 'out_for_delivery',
        reqHasOrderId: typeof current?.orderId === 'string' && current.orderId.length > 0,
        reqHasCustomerId: typeof current?.customerId === 'string' && current.customerId.length > 0,
        userDocExists: userSnap.exists(),
        userDocRole: userData ? String(userData.role || '') : null,
        partnerDocExists: partnerSnap.exists(),
        confirmAlreadyExists: confirmSnap.exists(),
        confirmExistingStatus: existingConfirm?.status || null,
        includesConfirmedAtNull: true,
      };

      if (!authDiag.emailVerifiedClaim) {
        throw new Error(
          'Your email verification claim is missing or could not be verified. Please sign out, verify your email, and sign in again.',
        );
      }
      if (!reqSnap.exists() || !current) {
        throw new Error('Delivery request not found.');
      }

      // Preserve customer role — authorization is governed by approved deliveryPartners/{uid} + active users/{uid}.
      if (!userActive) {
        throw new Error('Your account is not active and cannot request delivery confirmation.');
      }
      if (!isApprovedPartner || !assignedPartnerMatch) {
        throw new Error(
          'Only the assigned, approved delivery partner can request delivery confirmation for this order.',
        );
      }
      if (current.status !== 'out_for_delivery') {
        throw new Error(
          'Delivery confirmation can only be requested when the order is Out for Delivery.',
        );
      }
      if (
        typeof current.orderId !== 'string' ||
        current.orderId.length === 0 ||
        typeof current.customerId !== 'string' ||
        current.customerId.length === 0
      ) {
        throw new Error('This delivery request is missing required orderId or customerId.');
      }

      // Never overwrite an existing confirmation document.
      if (confirmSnap.exists()) {
        const existingStatus = existingConfirm?.status || 'awaiting_customer';
        return { status: existingStatus, alreadyRequested: true };
      }

      // Exact 7-field payload matching deployed isValidDeliveryConfirmation() rules.
      const confirmPayload = {
        requestId: request.id,
        orderId: current.orderId,
        customerId: current.customerId,
        partnerId: authDiag.uid,
        status: 'awaiting_customer' as const,
        requestedAt: now,
        confirmedAt: null,
      };
      writesAttempted.push({
        collection: 'deliveryConfirmations',
        operation: 'create',
        path: `deliveryConfirmations/${request.id}`,
        changedFields: Object.keys(confirmPayload),
      });
      tx.set(confirmRef, confirmPayload);

      return { status: 'awaiting_customer' as const, alreadyRequested: false };
    });

    return result;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (
      rawMsg.includes('Only the assigned, approved delivery partner') ||
      rawMsg.includes('Delivery confirmation can only be requested') ||
      rawMsg.includes('missing required orderId') ||
      rawMsg.includes('Your account is not active') ||
      rawMsg.includes('Your email verification claim is missing') ||
      rawMsg.includes('Delivery request not found')
    ) {
      throw err;
    }
    logDeliveryWriteDiagnostic({
      functionName: 'requestDeliveryConfirmation',
      requestId: request.id,
      uid: authDiag.uid,
      emailVerifiedProp: authDiag.emailVerifiedProp,
      emailVerifiedClaim: authDiag.emailVerifiedClaim,
      partnerVerificationStatus,
      userActive,
      assignedPartnerMatch,
      requestStatusBefore,
      targetStatus: 'awaiting_customer',
      writesAttempted,
      schemaCheck,
      err,
    });
    const code = (err as { code?: string })?.code;
    if (code === 'permission-denied') {
      throw new Error(
        `Firestore denied creating deliveryConfirmations/${request.id} in database ${FIRESTORE_DATABASE_ID}. Verify the deployed isValidDeliveryConfirmation / canRequestDeliveryConfirmation rules and try again.`,
      );
    }
    handleFirestoreError(err, OperationType.WRITE, `deliveryConfirmations/${request.id}`);
  }
}

export async function updatePartnerLiveLocation(
  partnerId: string,
  requestId: string,
  lat: number,
  lng: number,
  speedKmh?: number,
  heading?: number,
  options?: { isAdmin?: boolean },
): Promise<void> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error('Invalid GPS coordinates.');
  }

  const authDiag = await ensureAuthenticatedActor(partnerId);
  const safeId = sanitizeId(authDiag.uid);
  const now = serverTimestamp();

  // 1. Write live telemetry to `deliveryLocations/{uid}` for the Delivery Website dispatch map.
  try {
    await setDoc(doc(db, 'deliveryLocations', safeId), {
      partnerId: safeId,
      requestId,
      lat,
      lng,
      ...(typeof heading === 'number' && Number.isFinite(heading) ? { heading } : {}),
      ...(typeof speedKmh === 'number' && Number.isFinite(speedKmh) ? { speedKmh } : {}),
      updatedAt: now,
    });
  } catch (err) {
    logDeliveryWriteDiagnostic({
      functionName: 'updatePartnerLiveLocation:deliveryLocations',
      requestId,
      uid: authDiag.uid,
      emailVerifiedProp: authDiag.emailVerifiedProp,
      emailVerifiedClaim: authDiag.emailVerifiedClaim,
      partnerVerificationStatus: null,
      requestStatusBefore: null,
      targetStatus: null,
      writesAttempted: [
        {
          collection: 'deliveryLocations',
          operation: 'update',
          path: `deliveryLocations/${safeId}`,
          changedFields: ['partnerId', 'requestId', 'lat', 'lng', 'updatedAt'],
        },
      ],
      err,
    });
    handleFirestoreError(err, OperationType.WRITE, `deliveryLocations/${safeId}`);
  }

  // 2. Sync ONLY `liveLocation` and `updatedAt` onto `deliveryRequests/{requestId}` so AgriMart's
  //    Customer Tracking Dashboard shows real-time partner coordinates (read-only for customers).
  if (!requestId) return;
  let requestStatusBefore: string | null = null;
  let partnerVerificationStatus: string | null = null;
  let userActive = true;
  let assignedPartnerMatch = false;
  const writesAttempted: WriteAttemptLog[] = [];

  try {
    await runTransaction(db, async (tx) => {
      writesAttempted.length = 0;
      const reqRef = doc(db, 'deliveryRequests', requestId);
      const userRef = doc(db, 'users', authDiag.uid);
      const partnerRef = doc(db, 'deliveryPartners', authDiag.uid);
      const [reqSnap, userSnap, partnerSnap] = await Promise.all([
        tx.get(reqRef),
        tx.get(userRef),
        tx.get(partnerRef),
      ]);
      if (!reqSnap.exists()) return;
      const current = reqSnap.data() as DeliveryRequest;
      requestStatusBefore = current.status || null;

      const activeStatuses = new Set(['accepted', 'pickup_confirmed', 'picked_up', 'out_for_delivery']);
      if (!activeStatuses.has(current.status)) return;

      userActive = isUserRecordActive(userSnap.exists() ? (userSnap.data() as Record<string, unknown>) : null);
      if (!userActive) return;

      partnerVerificationStatus = partnerSnap.exists()
        ? String((partnerSnap.data() as DeliveryPartner).verificationStatus || '')
        : null;
      assignedPartnerMatch = current.assignedPartnerId === authDiag.uid;

      const canUpdate =
        Boolean(options?.isAdmin) ||
        (partnerSnap.exists() && partnerVerificationStatus === 'approved' && assignedPartnerMatch);
      if (!canUpdate) return;

      const gpsUpdate = {
        liveLocation: {
          lat,
          lng,
          ...(typeof heading === 'number' && Number.isFinite(heading) ? { heading } : {}),
          ...(typeof speedKmh === 'number' && Number.isFinite(speedKmh) ? { speedKmh } : {}),
          updatedAt: new Date().toISOString(),
        },
        updatedAt: now,
      };
      writesAttempted.push({
        collection: 'deliveryRequests',
        operation: 'update',
        path: `deliveryRequests/${requestId}`,
        changedFields: Object.keys(gpsUpdate),
      });
      tx.update(reqRef, gpsUpdate);
    });
  } catch (err) {
    // Non-blocking: deliveryLocations succeeded so the dispatch map stays live even if
    // the deployed rule on deliveryRequests does not yet permit same-status liveLocation updates.
    logDeliveryWriteDiagnostic({
      functionName: 'updatePartnerLiveLocation:deliveryRequests',
      requestId,
      uid: authDiag.uid,
      emailVerifiedProp: authDiag.emailVerifiedProp,
      emailVerifiedClaim: authDiag.emailVerifiedClaim,
      partnerVerificationStatus,
      userActive,
      assignedPartnerMatch,
      requestStatusBefore,
      targetStatus: requestStatusBefore,
      writesAttempted,
      err,
    });
    console.warn('[DeliveryOps] liveLocation mirror onto deliveryRequests skipped; publish updated rule to enable real-time customer map coordinates.');
  }
}

export async function updatePartnerAvailability(
  partnerId: string,
  availability: PartnerAvailability,
): Promise<void> {
  try {
    // Only write schema-standard `isAvailable` + `updatedAt` so updates pass AgriMart's 10-field rule.
    await updateDoc(doc(db, 'deliveryPartners', partnerId), {
      isAvailable: availability === 'available',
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
  const id = sanitizeId(`zone_${payload.district.toLowerCase()}_${Date.now().toString(36)}`);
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
    managerName: getUserDisplayName(actor).slice(0, 120),
    active: true,
    createdAt: now,
    updatedAt: now,
  });
  batch.set(doc(db, 'auditLogs', makeEventId('aud')), {
    actorUid: actor.uid,
    actorEmail: actor.email.slice(0, 160),
    action: 'zone_created',
    entityType: 'deliveryZones',
    entityId: id,
    summary: `Created delivery zone ${payload.name}.`.slice(0, 400),
    createdAt: now,
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `deliveryZones/${id}`);
  }
}

export async function updateUserRoleByAdmin(
  actor: UserProfile,
  targetUser: UserProfile,
  nextRole: UserRole,
): Promise<void> {
  if (!isAdminRole(actor.role)) {
    throw new Error('Only authorized administrators can update user roles.');
  }
  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.update(doc(db, 'users', targetUser.uid), {
    role: nextRole,
    updatedAt: now,
  });
  batch.set(doc(db, 'auditLogs', makeEventId('aud')), {
    actorUid: actor.uid,
    actorEmail: actor.email.slice(0, 160),
    action: 'role_updated',
    entityType: 'users',
    entityId: targetUser.uid,
    summary: `Changed ${targetUser.email} from ${targetUser.role} to ${nextRole}.`.slice(0, 400),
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
    await updateDoc(doc(db, 'notifications', notificationId), {
      read: true,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `notifications/${notificationId}`);
  }
}
