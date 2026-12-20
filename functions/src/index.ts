/**
 * Standalone Firebase Cloud Functions Blueprint for Uzhavan Direct
 * Deploy to your production Uzhavan Direct Firebase project AFTER verifying
 * your actual `orders` collection field names.
 *
 * ZERO modification to existing customer/farmer/product collections.
 */
import * as admin from 'firebase-admin';
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as crypto from 'node:crypto';

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// Map existing Uzhavan Direct order fields conservatively (adjust after schema inspection)
function normalizeOrderToDeliveryJob(orderId: string, order: Record<string, any>) {
  const paymentMethod = String(order.paymentMethod || order.payment?.method || 'prepaid').toLowerCase();
  const paymentStatus = String(order.paymentStatus || order.payment?.status || 'paid').toLowerCase();
  const paymentEligible =
    paymentStatus === 'paid' ||
    paymentStatus === 'authorized' ||
    (paymentMethod === 'cod' && paymentStatus === 'pending_cod');

  const dropoff = order.deliveryAddress || order.shippingAddress || {};
  const pickup = order.pickupInfo || order.farmerPickup || {};

  return {
    paymentEligible,
    job: {
      orderId,
      orderNumber: String(order.orderNumber || `UD-${orderId.slice(-6).toUpperCase()}`),
      status: 'pending_assignment',
      paymentMethod: ['prepaid', 'upi', 'card', 'cod'].includes(paymentMethod) ? paymentMethod : 'prepaid',
      paymentStatus: ['paid', 'pending_cod', 'authorized', 'failed', 'refunded'].includes(paymentStatus)
        ? paymentStatus
        : 'paid',
      paymentEligible,
      zoneId: String(order.zoneId || 'zone-chennai-central'),
      pickupName: String(pickup.farmerName || order.farmerName || 'Farm Pickup Point'),
      pickupAddress: String(pickup.address || order.pickupAddress || 'To be confirmed by manager'),
      pickupLat: Number(pickup.lat ?? 13.0475),
      pickupLng: Number(pickup.lng ?? 80.0945),
      dropoffCustomerId: String(order.userId || order.customerId || ''),
      dropoffName: String(dropoff.name || order.customerName || 'Customer'),
      dropoffAddress: String(
        typeof dropoff === 'string' ? dropoff : dropoff.fullAddress || dropoff.street || 'Customer Address'
      ),
      dropoffLat: Number(dropoff.lat ?? 13.0067),
      dropoffLng: Number(dropoff.lng ?? 80.2572),
      itemsSummary: Array.isArray(order.items)
        ? order.items.map((i: any) => `${i.name || 'Item'} x${i.qty || 1}`).join(', ').slice(0, 300)
        : String(order.itemsSummary || 'Farm Produce Order').slice(0, 300),
      totalAmount: Number(order.totalAmount ?? order.total ?? 0),
      etaMinutes: 45,
      otpVerified: false,
      sourceSystem: 'uzhavan-direct-ecommerce',
      ecommerceSyncStatus: 'synced',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
  };
}

/**
 * 1. Detect new E-Commerce orders and idempotently create one deliveryJobs/{orderId}
 */
export const onOrderCreatedCreateDeliveryJob = onDocumentCreated('orders/{orderId}', async (event) => {
  const orderId = event.params.orderId;
  const orderData = event.data?.data();
  if (!orderData) return;

  const { paymentEligible, job } = normalizeOrderToDeliveryJob(orderId, orderData);
  if (!paymentEligible) return;

  const jobRef = db.collection('deliveryJobs').doc(orderId);
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(jobRef);
    if (existing.exists) return; // Prevent duplicate delivery jobs
    tx.set(jobRef, job);

    const notifRef = db.collection('deliveryNotifications').doc();
    tx.set(notifRef, {
      recipientRole: 'delivery_admin',
      jobId: orderId,
      title: `New Delivery Job ${job.orderNumber}`,
      message: `Eligible ${job.paymentMethod.toUpperCase()} order ready for partner assignment.`,
      read: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
});

/**
 * 2. Sync delivery status back to the existing E-Commerce order document via trusted Admin SDK
 */
export const onDeliveryJobStatusSync = onDocumentUpdated('deliveryJobs/{orderId}', async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after || before.status === after.status) return;

  const orderId = event.params.orderId;
  const statusMap: Record<string, string> = {
    pending_assignment: 'confirmed',
    assigned: 'packing',
    accepted: 'packing',
    pickup_confirmed: 'picked_up',
    out_for_delivery: 'out_for_delivery',
    delivered: 'delivered',
    failed: 'delivery_attempted',
    rejected: 'confirmed',
  };

  const mappedOrderStatus = statusMap[after.status] || 'processing';
  await db.collection('orders').doc(orderId).set(
    {
      deliveryStatus: after.status,
      orderStatus: mappedOrderStatus,
      deliveryPartnerName: after.assignedPartnerName || null,
      deliveryUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  // Push notification via FCM if customer has stored fcmToken
  if (after.dropoffCustomerId) {
    const userDoc = await db.collection('users').doc(after.dropoffCustomerId).get();
    const token = userDoc.data()?.fcmToken;
    if (token) {
      await admin.messaging().send({
        token,
        notification: {
          title: `Order ${after.orderNumber} update`,
          body: `Your farm produce delivery is now: ${after.status.replace(/_/g, ' ')}.`,
        },
        data: { orderId, deliveryStatus: after.status },
      });
    }
  }
});

/**
 * 3. Privileged Role Assignment (Admin Only)
 */
export const assignDeliveryRole = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required.');
  const callerDoc = await db.collection('users').doc(request.auth.uid).get();
  const callerRole = callerDoc.data()?.role;
  if (!['super_admin', 'delivery_admin'].includes(callerRole)) {
    throw new HttpsError('permission-denied', 'Only delivery admins can assign roles.');
  }

  const { targetUid, role } = request.data as { targetUid: string; role: string };
  const allowed = ['delivery_admin', 'delivery_manager', 'delivery_partner', 'customer', 'farmer'];
  if (!targetUid || !allowed.includes(role)) {
    throw new HttpsError('invalid-argument', 'Invalid targetUid or role.');
  }

  await admin.auth().setCustomUserClaims(targetUid, { role });
  await db.collection('users').doc(targetUid).set({ role, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  await db.collection('deliveryAuditLogs').add({
    actorUid: request.auth.uid,
    actorRole: callerRole,
    action: 'ROLE_UPDATED',
    targetType: 'users',
    targetId: targetUid,
    details: `Assigned role ${role}`,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { ok: true, targetUid, role };
});

/**
 * 4. Secure Delivery OTP Verification (scrypt constant-time)
 */
export const verifyDeliveryOtp = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required.');
  const { orderId, otp } = request.data as { orderId: string; otp: string };
  if (!orderId || !/^\d{6}$/.test(otp)) {
    throw new HttpsError('invalid-argument', 'Valid orderId and 6-digit OTP required.');
  }
  const jobRef = db.collection('deliveryJobs').doc(orderId);
  const snap = await jobRef.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Delivery job not found.');

  const data = snap.data()!;
  if (data.assignedPartnerId !== request.auth.uid) {
    throw new HttpsError('permission-denied', 'Not assigned to this delivery job.');
  }
  const candidate = crypto.scryptSync(otp, data.otpSalt, 32);
  const expected = Buffer.from(data.otpHash, 'hex');
  const valid = candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  if (!valid) throw new HttpsError('invalid-argument', 'Incorrect OTP code.');

  await jobRef.update({
    otpVerified: true,
    status: 'delivered',
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return { verified: true };
});
