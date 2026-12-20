import type { Timestamp } from 'firebase/firestore';

export type UserRole =
  | 'super_admin'
  | 'delivery_admin'
  | 'delivery_manager'
  | 'delivery_partner'
  | 'customer'
  | 'farmer';

export type JobStatus =
  | 'pending_assignment'
  | 'assigned'
  | 'accepted'
  | 'rejected'
  | 'pickup_confirmed'
  | 'out_for_delivery'
  | 'delivered'
  | 'failed';

export type PaymentMethod = 'prepaid' | 'upi' | 'card' | 'cod';
export type PaymentStatus = 'paid' | 'pending_cod' | 'authorized' | 'failed' | 'refunded';
export type VehicleType = 'ev_van' | 'mini_truck' | 'ev_scooter' | 'cold_van';
export type PartnerAvailability = 'available' | 'busy' | 'offline';
export type SyncStatus = 'synced' | 'pending' | 'failed';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  zoneId?: string;
  phone?: string;
  active: boolean;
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

export interface DeliveryManager {
  uid: string;
  displayName: string;
  email: string;
  zoneId: string;
  zoneName?: string;
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DeliveryPartner {
  uid: string;
  displayName: string;
  email: string;
  phone?: string;
  vehicleType: VehicleType;
  vehicleNumber: string;
  zoneId: string;
  zoneName?: string;
  availability: PartnerAvailability;
  activeJobsCount: number;
  completedDeliveries: number;
  rating?: number;
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DeliveryJob {
  orderId: string;
  orderNumber: string;
  status: JobStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  paymentEligible: boolean;
  zoneId: string;
  zoneName?: string;
  managerId?: string;
  assignedPartnerId?: string;
  assignedPartnerName?: string;
  assignedPartnerVehicle?: string;
  pickupName: string;
  pickupAddress: string;
  pickupLat: number;
  pickupLng: number;
  dropoffCustomerId?: string;
  dropoffName: string;
  dropoffAddress: string;
  dropoffLat: number;
  dropoffLng: number;
  itemsSummary: string;
  totalAmount: number;
  etaMinutes: number;
  otpHash?: string;
  otpSalt?: string;
  otpVerified: boolean;
  failureReason?: string;
  sourceSystem: string;
  ecommerceSyncStatus: SyncStatus;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DeliveryAssignment {
  id?: string;
  jobId: string;
  orderNumber?: string;
  partnerId: string;
  partnerName?: string;
  assignedByUid: string;
  action: 'assigned' | 'accepted' | 'rejected' | 'reassigned';
  note?: string;
  createdAt?: Timestamp;
}

export interface DeliveryStatusHistory {
  id?: string;
  jobId: string;
  orderNumber?: string;
  fromStatus: string;
  toStatus: JobStatus;
  actorUid: string;
  actorName?: string;
  actorRole: UserRole;
  note?: string;
  syncStatus: SyncStatus;
  createdAt?: Timestamp;
}

export interface DeliveryLocation {
  partnerId: string;
  jobId?: string;
  lat: number;
  lng: number;
  heading?: number;
  speedKmh?: number;
  updatedAt?: Timestamp;
}

export interface DeliveryNotification {
  id?: string;
  recipientUid?: string;
  recipientRole: 'all' | UserRole;
  jobId?: string;
  title: string;
  message: string;
  read: boolean;
  createdAt?: Timestamp;
}

export interface DeliveryAuditLog {
  id?: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: UserRole;
  action: string;
  targetType: string;
  targetId: string;
  details?: string;
  createdAt?: Timestamp;
}
