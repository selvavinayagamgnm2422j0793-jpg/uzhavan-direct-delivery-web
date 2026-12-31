import type { Timestamp } from 'firebase/firestore';

// Supports both AgriMart (`admin`, `delivery`, `customer`, `farmer`) and extended Delivery RBAC roles.
export type UserRole =
  | 'admin'
  | 'super_admin'
  | 'delivery_admin'
  | 'delivery_manager'
  | 'delivery'
  | 'delivery_partner'
  | 'customer'
  | 'farmer';

// AgriMart-compatible delivery workflow statuses.
// UI renders canonical labels:
// order_confirmed -> Order Confirmed
// pending -> Pending Assignment
// partner_assigned -> Partner Assigned
// accepted -> Accepted
// pickup_confirmed / picked_up -> Picked Up
// out_for_delivery -> Out for Delivery
// delivered -> Delivered
// cancelled -> Cancelled
export type DeliveryStatus =
  | 'order_confirmed'
  | 'pending'
  | 'partner_assigned'
  | 'accepted'
  | 'pickup_confirmed'
  | 'picked_up'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export type PartnerVerificationStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
export type VehicleType = 'ev_van' | 'mini_truck' | 'ev_scooter' | 'cold_van' | 'bike' | 'van';
export type PartnerAvailability = 'available' | 'busy' | 'offline';

export interface UserProfile {
  uid: string;
  email: string;
  fullName?: string;
  displayName?: string;
  role: UserRole;
  zoneId?: string;
  phone?: string;
  status?: 'active' | 'inactive' | 'suspended' | 'blocked';
  active?: boolean;
  blocked?: boolean;
  fcmToken?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DeliveryZone {
  id: string;
  name: string;
  district: string;
  hubAddress: string;
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  slaMinutes: number;
  managerId?: string;
  managerName?: string;
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DeliveryPartner {
  id?: string;
  uid?: string;
  userId: string;
  fullName: string;
  email?: string;
  phone: string;
  vehicleType?: VehicleType;
  vehicleNumber?: string;
  district?: string;
  state?: string;
  serviceArea?: string;
  zoneId?: string;
  zoneName?: string;
  licenseNumber?: string;
  isAvailable?: boolean;
  availability?: PartnerAvailability;
  verificationStatus: PartnerVerificationStatus;
  activeJobsCount?: number;
  completedDeliveries?: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface PickupAddress {
  storeName?: string;
  district?: string;
  state?: string;
  line1?: string;
  lat?: number;
  lng?: number;
}

export interface DeliveryAddress {
  fullName?: string;
  phone?: string;
  line1?: string;
  addressLine1?: string;
  addressLine2?: string;
  street?: string;
  city?: string;
  district?: string;
  state?: string;
  pinCode?: string;
  pincode?: string;
  fullAddress?: string;
  lat?: number;
  lng?: number;
}

export interface OrderItemSnapshot {
  productId?: string;
  productName?: string;
  name?: string;
  title?: string;
  quantity?: number;
  qty?: number;
  unit?: string;
  price?: number;
  subtotal?: number;
}

export interface AgriMartOrder {
  id: string;
  orderNumber: string;
  customerId: string;
  customerEmail?: string;
  paymentMethod: string;
  paymentStatus: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  orderStatus: string;
  deliveryStatus?: DeliveryStatus;
  assignedPartnerId?: string | null;
  assignedPartnerName?: string | null;
  assignedPartnerPhone?: string | null;
  sellerOrderIds?: string[];
  deliveryAddress?: string | DeliveryAddress;
  itemCount?: number;
  total: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface SellerOrder {
  id: string;
  mainOrderId: string;
  sellerOrderNumber: string;
  customerId: string;
  customerName: string;
  sellerId: string;
  storeName: string;
  items: OrderItemSnapshot[];
  subtotal: number;
  commissionRate?: number;
  commissionAmount?: number;
  netFarmerAmount?: number;
  status: string;
  deliveryPartnerId?: string;
  deliveryPartnerName?: string;
  deliveryPartnerPhone?: string;
  trackingCode?: string;
  cancellationReason?: string;
  returnReason?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Shipment {
  id: string;
  sellerOrderId: string;
  mainOrderId: string;
  sellerId: string;
  storeName: string;
  customerId: string;
  deliveryPartnerId?: string;
  deliveryPartnerName?: string;
  pickupLocation?: string;
  deliveryAddress?: string | DeliveryAddress;
  status: string;
  trackingCode?: string;
  history?: Array<{ status: string; note?: string; timestamp?: string }>;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

// Primary collection shared with AgriMart: `deliveryRequests/dreq_{sellerOrderId}`
export interface DeliveryRequest {
  id: string;
  orderId: string;
  orderNumber: string;
  sellerOrderId: string;
  sellerOrderNumber: string;
  shipmentId?: string;
  customerId: string;
  customerName: string;
  sellerId: string;
  storeName: string;
  pickupAddress: string | PickupAddress;
  deliveryAddress: string | DeliveryAddress;
  items: OrderItemSnapshot[];
  orderTotal: number;
  deliveryFee: number;
  paymentMethod: string;
  paymentStatus: string;
  assignedPartnerId: string | null;
  assignedPartnerName?: string | null;
  assignedPartnerPhone?: string | null;
  rejectedBy?: string[];
  status: DeliveryStatus;
  trackingCode?: string;
  otpHash?: string;
  otpSalt?: string;
  otpVerified?: boolean;
  failureReason?: string;
  liveLocation?: {
    lat: number;
    lng: number;
    heading?: number;
    speedKmh?: number;
    updatedAt?: string | Timestamp;
  } | null;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

// Collection shared with AgriMart: `deliveryAssignments/{requestId}`
export interface DeliveryAssignment {
  id?: string;
  requestId: string;
  orderId: string;
  sellerOrderId: string;
  partnerId: string;
  partnerName: string;
  partnerPhone: string;
  customerId: string;
  sellerId: string;
  storeName: string;
  deliveryFee: number;
  status: DeliveryStatus;
  acceptedAt?: Timestamp;
  completedAt?: Timestamp;
  updatedAt?: Timestamp;
}

// Collection shared with AgriMart: `deliveryConfirmations/{requestId}`
export type DeliveryConfirmationStatus = 'awaiting_customer' | 'confirmed' | 'disputed' | 'expired';

export interface DeliveryConfirmation {
  id?: string;
  requestId: string;
  orderId: string;
  sellerOrderId?: string;
  customerId: string;
  sellerId?: string;
  partnerId: string;
  status: DeliveryConfirmationStatus;
  requestedAt?: Timestamp;
  confirmedAt?: Timestamp | null;
  updatedAt?: Timestamp;
}

// Collection shared with AgriMart: `trackingEvents/{id}`
export interface TrackingEvent {
  id?: string;
  orderId: string;
  sellerOrderId: string;
  requestId: string;
  customerId: string;
  sellerId: string;
  assignedPartnerId: string | null;
  status: string;
  note: string;
  updatedBy: string;
  location: { lat: number; lng: number } | null;
  timestamp?: Timestamp;
}

// Optional live GPS telemetry collection (Delivery Website extension)
export interface DeliveryLocation {
  partnerId: string;
  requestId?: string;
  lat: number;
  lng: number;
  heading?: number;
  speedKmh?: number;
  updatedAt?: Timestamp;
}

// Collection shared with AgriMart: `notifications/{id}`
export interface AppNotification {
  id?: string;
  userId: string;
  title: string;
  message: string;
  type?: string;
  read: boolean;
  orderId?: string;
  deliveryRequestId?: string;
  pickupLocation?: string;
  createdAt?: Timestamp;
}

// Collection shared with AgriMart: `auditLogs/{id}`
export interface AuditLog {
  id?: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt?: Timestamp;
}
