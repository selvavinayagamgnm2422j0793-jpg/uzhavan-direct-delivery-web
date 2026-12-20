import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';

/**
 * Explicitly user-triggered one-time starter dataset for operational preview (<= 10 core docs).
 * Never called automatically on mount or empty snapshots.
 */
export async function seedInitialOperationsData(adminUid: string, adminEmail: string): Promise<void> {
  const batch = writeBatch(db);
  const now = serverTimestamp();

  // 2 Delivery Zones
  batch.set(doc(db, 'deliveryZones', 'zone-chennai-central'), {
    id: 'zone-chennai-central',
    name: 'Chennai Central Hub',
    district: 'Chennai',
    hubAddress: '18 Koyambedu Cold-Chain Way, Chennai 600107',
    centerLat: 13.0694,
    centerLng: 80.1948,
    radiusKm: 18,
    slaMinutes: 45,
    managerId: adminUid,
    managerName: 'Operations Admin',
    active: true,
    createdAt: now,
    updatedAt: now,
  });

  batch.set(doc(db, 'deliveryZones', 'zone-coimbatore-north'), {
    id: 'zone-coimbatore-north',
    name: 'Coimbatore Farm Belt',
    district: 'Coimbatore',
    hubAddress: '42 Mettupalayam Road Yard, Coimbatore 641043',
    centerLat: 11.0168,
    centerLng: 76.9558,
    radiusKm: 22,
    slaMinutes: 55,
    managerId: adminUid,
    managerName: 'Operations Admin',
    active: true,
    createdAt: now,
    updatedAt: now,
  });

  // 2 Delivery Partners (assigned to realistic Tamil Nadu routes)
  batch.set(doc(db, 'deliveryPartners', 'partner-karthik-ev'), {
    uid: 'partner-karthik-ev',
    displayName: 'Karthik Rajan',
    email: 'karthik.fleet@uzhavandirect.in',
    phone: '+91 98401 22410',
    vehicleType: 'ev_van',
    vehicleNumber: 'TN 09 EV 4120',
    zoneId: 'zone-chennai-central',
    zoneName: 'Chennai Central Hub',
    availability: 'busy',
    activeJobsCount: 1,
    completedDeliveries: 148,
    rating: 4.9,
    active: true,
    createdAt: now,
    updatedAt: now,
  });

  batch.set(doc(db, 'deliveryPartners', 'partner-meena-cc'), {
    uid: 'partner-meena-cc',
    displayName: 'Meena Sundaram',
    email: 'meena.fleet@uzhavandirect.in',
    phone: '+91 98402 88315',
    vehicleType: 'cold_van',
    vehicleNumber: 'TN 38 CC 7721',
    zoneId: 'zone-coimbatore-north',
    zoneName: 'Coimbatore Farm Belt',
    availability: 'available',
    activeJobsCount: 0,
    completedDeliveries: 214,
    rating: 4.8,
    active: true,
    createdAt: now,
    updatedAt: now,
  });

  // 3 Delivery Jobs (keyed by original orderId for idempotency)
  batch.set(doc(db, 'deliveryJobs', 'UD-ORD-9041'), {
    orderId: 'UD-ORD-9041',
    orderNumber: 'UD-9041',
    status: 'out_for_delivery',
    paymentMethod: 'upi',
    paymentStatus: 'paid',
    paymentEligible: true,
    zoneId: 'zone-chennai-central',
    zoneName: 'Chennai Central Hub',
    managerId: adminUid,
    assignedPartnerId: 'partner-karthik-ev',
    assignedPartnerName: 'Karthik Rajan',
    assignedPartnerVehicle: 'TN 09 EV 4120',
    pickupName: 'Sri Murugan Organic Farm',
    pickupAddress: 'Poonamallee High Road, Thiruvallur',
    pickupLat: 13.0475,
    pickupLng: 80.0945,
    dropoffCustomerId: adminUid,
    dropoffName: 'Ananya Krishnan',
    dropoffAddress: '24 Gandhi Nagar 2nd Main Rd, Adyar, Chennai',
    dropoffLat: 13.0067,
    dropoffLng: 80.2572,
    itemsSummary: 'Country tomatoes 3kg, Keerai bundle x4, Nendran bananas 2kg',
    totalAmount: 685,
    etaMinutes: 19,
    otpVerified: false,
    sourceSystem: 'uzhavan-direct-ecommerce',
    ecommerceSyncStatus: 'synced',
    createdAt: now,
    updatedAt: now,
  });

  batch.set(doc(db, 'deliveryJobs', 'UD-ORD-9042'), {
    orderId: 'UD-ORD-9042',
    orderNumber: 'UD-9042',
    status: 'pending_assignment',
    paymentMethod: 'cod',
    paymentStatus: 'pending_cod',
    paymentEligible: true,
    zoneId: 'zone-chennai-central',
    zoneName: 'Chennai Central Hub',
    managerId: adminUid,
    pickupName: 'Cauvery Heritage Produce',
    pickupAddress: 'Avadi Farm Cluster Gate 3, Chennai',
    pickupLat: 13.1067,
    pickupLng: 80.097,
    dropoffCustomerId: '',
    dropoffName: 'Suresh Natarajan',
    dropoffAddress: '11 Anna Nagar East 4th Cross, Chennai',
    dropoffLat: 13.085,
    dropoffLng: 80.2101,
    itemsSummary: 'Ponni raw rice 10kg, Cold-pressed gingelly oil 1L',
    totalAmount: 1420,
    etaMinutes: 42,
    otpVerified: false,
    sourceSystem: 'uzhavan-direct-ecommerce',
    ecommerceSyncStatus: 'synced',
    createdAt: now,
    updatedAt: now,
  });

  batch.set(doc(db, 'deliveryJobs', 'UD-ORD-9043'), {
    orderId: 'UD-ORD-9043',
    orderNumber: 'UD-9043',
    status: 'delivered',
    paymentMethod: 'prepaid',
    paymentStatus: 'paid',
    paymentEligible: true,
    zoneId: 'zone-coimbatore-north',
    zoneName: 'Coimbatore Farm Belt',
    managerId: adminUid,
    assignedPartnerId: 'partner-meena-cc',
    assignedPartnerName: 'Meena Sundaram',
    assignedPartnerVehicle: 'TN 38 CC 7721',
    pickupName: 'Pollachi Green Groves',
    pickupAddress: 'Kinathukadavu Collection Shed, Coimbatore',
    pickupLat: 10.8213,
    pickupLng: 77.0191,
    dropoffCustomerId: '',
    dropoffName: 'Divya Venkatesh',
    dropoffAddress: '8 Race Course Road, Coimbatore',
    dropoffLat: 11.0018,
    dropoffLng: 76.9685,
    itemsSummary: 'Tender coconuts x10, Small onions 2kg, Drumsticks 1kg',
    totalAmount: 910,
    etaMinutes: 0,
    otpVerified: true,
    sourceSystem: 'uzhavan-direct-ecommerce',
    ecommerceSyncStatus: 'synced',
    createdAt: now,
    updatedAt: now,
  });

  // Live location for active partner
  batch.set(doc(db, 'deliveryLocations', 'partner-karthik-ev'), {
    partnerId: 'partner-karthik-ev',
    jobId: 'UD-ORD-9041',
    lat: 13.0389,
    lng: 80.1795,
    heading: 118,
    speedKmh: 34,
    updatedAt: now,
  });

  // Initial status history & notification & audit log
  batch.set(doc(db, 'deliveryStatusHistory', 'hist-9041-init'), {
    jobId: 'UD-ORD-9041',
    orderNumber: 'UD-9041',
    fromStatus: 'pickup_confirmed',
    toStatus: 'out_for_delivery',
    actorUid: adminUid,
    actorName: 'Operations Admin',
    actorRole: 'super_admin',
    note: 'Produce loaded into EV van; en route to Adyar.',
    syncStatus: 'synced',
    createdAt: now,
  });

  batch.set(doc(db, 'deliveryNotifications', 'notif-9042-new'), {
    recipientRole: 'delivery_admin',
    jobId: 'UD-ORD-9042',
    title: 'New COD Order Ready for Dispatch',
    message: 'Order UD-9042 verified for dispatch in Chennai Central Hub.',
    read: false,
    createdAt: now,
  });

  batch.set(doc(db, 'deliveryAuditLogs', 'audit-seed-init'), {
    actorUid: adminUid,
    actorEmail: adminEmail,
    actorRole: 'super_admin',
    action: 'OPERATIONS_INITIALIZED',
    targetType: 'deliveryJobs',
    targetId: 'starter-batch',
    details: 'Initialized 2 zones, 2 partners, and 3 sample delivery jobs.',
    createdAt: now,
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'batch:seedInitialOperationsData');
  }
}
