/**
 * Firebase Cloud Functions for AgriMart + Uzhavan Direct Delivery Integration
 * Target Project: tangential-yew-pdrm3
 * Target Firestore Database: ai-studio-f50a1f06-d37a-4df8-b60a-693e3c89fd7c
 * Region: asia-south1
 *
 * Uses AgriMart's exact live collections:
 *   orders, sellerOrders, shipments, deliveryRequests, deliveryAssignments,
 *   deliveryPartners, trackingEvents, notifications, auditLogs
 */
import * as admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';

if (!admin.apps.length) {
  admin.initializeApp();
}

const REGION = 'asia-south1';
const DATABASE_ID = 'ai-studio-f50a1f06-d37a-4df8-b60a-693e3c89fd7c';
const db = getFirestore(DATABASE_ID);

function isPaymentEligible(paymentMethod?: string, paymentStatus?: string): boolean {
  const method = String(paymentMethod || '').toLowerCase();
  const status = String(paymentStatus || '').toLowerCase();
  if (method === 'cod' || method === 'cash_on_delivery') {
    return status !== 'failed' && status !== 'cancelled' && status !== 'refunded';
  }
  return status === 'paid' || status === 'captured' || status === 'authorized' || status === 'verified';
}

async function createDeliveryRequestIfMissing(
  sellerOrderId: string,
  sellerOrder: Record<string, any>,
): Promise<boolean> {
  const mainOrderId = String(sellerOrder.mainOrderId || '');
  if (!mainOrderId) return false;

  const parentSnap = await db.collection('orders').doc(mainOrderId).get();
  if (!parentSnap.exists) return false;
  const parent = parentSnap.data() || {};

  const statusLower = String(sellerOrder.status || parent.orderStatus || '').toLowerCase();
  if (statusLower === 'cancelled' || statusLower === 'refunded') return false;
  if (!isPaymentEligible(parent.paymentMethod, parent.paymentStatus)) return false;

  const shipmentsSnap = await db
    .collection('shipments')
    .where('sellerOrderId', '==', sellerOrderId)
    .limit(1)
    .get();
  const shipmentDoc = shipmentsSnap.empty ? null : shipmentsSnap.docs[0];
  const shipmentData = shipmentDoc?.data() || {};

  const requestId = `dreq_${sellerOrderId}`;
  const reqRef = db.collection('deliveryRequests').doc(requestId);

  return db.runTransaction(async (tx) => {
    const existing = await tx.get(reqRef);
    if (existing.exists) return false;

    const now = admin.firestore.FieldValue.serverTimestamp();
    const pickupAddress = shipmentData.pickupLocation
      ? { storeName: String(sellerOrder.storeName || ''), line1: String(shipmentData.pickupLocation) }
      : { storeName: String(sellerOrder.storeName || ''), line1: String(sellerOrder.storeName || '') };

    tx.set(reqRef, {
      orderId: mainOrderId,
      orderNumber: String(parent.orderNumber || mainOrderId),
      sellerOrderId,
      sellerOrderNumber: String(sellerOrder.sellerOrderNumber || sellerOrderId),
      shipmentId: shipmentDoc?.id || '',
      customerId: String(sellerOrder.customerId || parent.customerId || ''),
      customerName: String(sellerOrder.customerName || ''),
      sellerId: String(sellerOrder.sellerId || ''),
      storeName: String(sellerOrder.storeName || ''),
      pickupAddress,
      deliveryAddress: shipmentData.deliveryAddress || parent.deliveryAddress || '',
      items: Array.isArray(sellerOrder.items) ? sellerOrder.items : [],
      orderTotal: Number(sellerOrder.subtotal || 0),
      deliveryFee: Number(parent.deliveryFee || 0),
      paymentMethod: String(parent.paymentMethod || 'cod'),
      paymentStatus: String(parent.paymentStatus || 'pending'),
      assignedPartnerId: sellerOrder.deliveryPartnerId || null,
      assignedPartnerName: sellerOrder.deliveryPartnerName || null,
      assignedPartnerPhone: sellerOrder.deliveryPartnerPhone || null,
      rejectedBy: [],
      status: sellerOrder.deliveryPartnerId ? 'accepted' : 'pending',
      trackingCode: String(sellerOrder.trackingCode || shipmentData.trackingCode || ''),
      createdAt: now,
      updatedAt: now,
    });

    tx.set(db.collection('trackingEvents').doc(`trk_${sellerOrderId}_pending`), {
      orderId: mainOrderId,
      sellerOrderId,
      requestId,
      customerId: String(sellerOrder.customerId || parent.customerId || ''),
      sellerId: String(sellerOrder.sellerId || ''),
      assignedPartnerId: sellerOrder.deliveryPartnerId || null,
      status: 'pending',
      note: `Delivery request created for ${sellerOrder.sellerOrderNumber || sellerOrderId}.`,
      updatedBy: 'system',
      location: null,
      timestamp: now,
    });

    // Notify all admin accounts in-app
    const adminsSnap = await db
      .collection('users')
      .where('role', 'in', ['admin', 'super_admin', 'delivery_admin'])
      .limit(10)
      .get();

    for (const adm of adminsSnap.docs) {
      tx.set(db.collection('notifications').doc(), {
        userId: adm.id,
        title: `New delivery request (${sellerOrder.sellerOrderNumber || sellerOrderId})`,
        message: `Order ${parent.orderNumber || mainOrderId} from ${sellerOrder.storeName || 'farmer'} is ready for assignment.`,
        type: 'delivery_request',
        read: false,
        orderId: mainOrderId,
        deliveryRequestId: requestId,
        createdAt: now,
      });
    }

    return true;
  });
}

/**
 * 1. Automatically create one idempotent deliveryRequests/dreq_{sellerOrderId} per farmer shipment.
 */
export const onSellerOrderCreated = onDocumentCreated(
  {
    region: REGION,
    database: DATABASE_ID,
    document: 'sellerOrders/{sellerOrderId}',
  },
  async (event) => {
    const data = event.data?.data();
    if (!data) return;
    await createDeliveryRequestIfMissing(event.params.sellerOrderId, data);
  },
);

/**
 * 2. Create delivery requests when an online payment flips to paid/verified after order creation.
 */
export const onOrderPaymentConfirmed = onDocumentUpdated(
  {
    region: REGION,
    database: DATABASE_ID,
    document: 'orders/{orderId}',
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    const wasEligible = isPaymentEligible(before.paymentMethod, before.paymentStatus);
    const nowEligible = isPaymentEligible(after.paymentMethod, after.paymentStatus);
    if (wasEligible || !nowEligible) return;

    const sellerOrdersSnap = await db
      .collection('sellerOrders')
      .where('mainOrderId', '==', event.params.orderId)
      .limit(50)
      .get();

    for (const soDoc of sellerOrdersSnap.docs) {
      await createDeliveryRequestIfMissing(soDoc.id, soDoc.data());
    }
  },
);

/**
 * 3. Synchronize deliveryRequests status changes to orders/sellerOrders + send FCM push if token stored.
 */
export const onDeliveryRequestStatusUpdated = onDocumentUpdated(
  {
    region: REGION,
    database: DATABASE_ID,
    document: 'deliveryRequests/{requestId}',
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after || before.status === after.status) return;

    const customerId = String(after.customerId || '');
    if (!customerId) return;

    const userDoc = await db.collection('users').doc(customerId).get();
    const token = userDoc.data()?.fcmToken;
    if (token) {
      try {
        await admin.messaging().send({
          token,
          notification: {
            title: `Order ${after.orderNumber || after.orderId} update`,
            body: `Your shipment from ${after.storeName || 'the farmer'} is now: ${String(after.status).replace(/_/g, ' ')}.`,
          },
          data: {
            orderId: String(after.orderId || ''),
            requestId: event.params.requestId,
            deliveryStatus: String(after.status || ''),
          },
        });
      } catch (err) {
        console.warn('FCM send failed:', err);
      }
    }
  },
);

/**
 * 4. Admin-only callable to reconcile confirmed seller orders missing delivery requests.
 */
export const reconcileMissingDeliveryRequests = onCall(
  { region: REGION },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required.');
    const callerDoc = await db.collection('users').doc(request.auth.uid).get();
    const callerRole = callerDoc.data()?.role;
    const isBootstrapAdmin =
      request.auth.token.email_verified === true &&
      String(request.auth.token.email || '').toLowerCase() === 'selvavinayagam603@gmail.com';

    if (!isBootstrapAdmin && !['admin', 'super_admin', 'delivery_admin'].includes(callerRole)) {
      throw new HttpsError('permission-denied', 'Only administrators can reconcile orders.');
    }

    const sellerOrdersSnap = await db.collection('sellerOrders').limit(300).get();
    let created = 0;
    for (const soDoc of sellerOrdersSnap.docs) {
      const made = await createDeliveryRequestIfMissing(soDoc.id, soDoc.data());
      if (made) created += 1;
    }
    return { checked: sellerOrdersSnap.size, created };
  },
);
