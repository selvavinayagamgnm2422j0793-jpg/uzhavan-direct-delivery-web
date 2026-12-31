import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type {
  DeliveryAddress,
  DeliveryStatus,
  OrderItemSnapshot,
  PartnerVerificationStatus,
  PickupAddress,
  UserProfile,
  UserRole,
} from '../types/delivery';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatINR(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(safe);
}

export function formatTimestamp(value: unknown): string {
  if (!value) return '—';
  let date: Date | null = null;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const candidate = (value as { toDate: () => Date }).toDate();
    if (candidate instanceof Date) date = candidate;
  } else if (typeof value === 'object' && value !== null && 'seconds' in value) {
    const secs = Number((value as { seconds: number }).seconds);
    if (Number.isFinite(secs)) date = new Date(secs * 1000);
  } else if (typeof value === 'string' || typeof value === 'number') {
    date = new Date(value);
  }
  if (!date || Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function getUserDisplayName(user: Partial<UserProfile> | null | undefined): string {
  return (user?.fullName || user?.displayName || user?.email || 'User').trim();
}

export function isAdminRole(role?: UserRole | string | null): boolean {
  return role === 'admin' || role === 'super_admin' || role === 'delivery_admin';
}

export function isManagerRole(role?: UserRole | string | null): boolean {
  return isAdminRole(role) || role === 'delivery_manager';
}

export function isPartnerRole(role?: UserRole | string | null): boolean {
  return role === 'delivery' || role === 'delivery_partner';
}

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  order_confirmed: 'Order Confirmed',
  pending: 'Awaiting Partner',
  partner_assigned: 'Partner Assigned',
  accepted: 'Accepted',
  pickup_confirmed: 'Pickup Confirmed',
  picked_up: 'Picked Up',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

export function getStatusLabel(status?: string | null): string {
  if (!status) return 'Pending Assignment';
  return (DELIVERY_STATUS_LABELS as Record<string, string>)[status] || status.replace(/_/g, ' ');
}

export const DELIVERY_STATUS_TEXT_COLOR: Record<DeliveryStatus, string> = {
  order_confirmed: 'text-slate-700',
  pending: 'text-amber-700',
  partner_assigned: 'text-sky-700',
  accepted: 'text-teal-700',
  pickup_confirmed: 'text-indigo-700',
  picked_up: 'text-indigo-700',
  out_for_delivery: 'text-[#1B5E3F]',
  delivered: 'text-emerald-700',
  cancelled: 'text-red-700',
};

export function getStatusTextColor(status?: string | null): string {
  if (!status) return 'text-slate-700';
  return (DELIVERY_STATUS_TEXT_COLOR as Record<string, string>)[status] || 'text-slate-700';
}

export const VERIFICATION_LABELS: Record<PartnerVerificationStatus, string> = {
  pending: 'Pending Approval',
  approved: 'Approved',
  rejected: 'Rejected',
  suspended: 'Suspended',
};

export const VERIFICATION_TEXT_COLOR: Record<PartnerVerificationStatus, string> = {
  pending: 'text-amber-700',
  approved: 'text-emerald-700',
  rejected: 'text-red-700',
  suspended: 'text-rose-700',
};

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  super_admin: 'Super Admin',
  delivery_admin: 'Delivery Admin',
  delivery_manager: 'Delivery Manager',
  delivery: 'Delivery Partner',
  delivery_partner: 'Delivery Partner',
  customer: 'Customer',
  farmer: 'Farmer',
};

export const VEHICLE_LABELS: Record<string, string> = {
  ev_van: 'EV Cargo Van',
  mini_truck: 'Mini Truck',
  ev_scooter: 'EV Scooter',
  cold_van: 'Cold-Chain Van',
  bike: 'Bike / Two-Wheeler',
  van: 'Delivery Van',
};

export function formatAddress(addr: string | DeliveryAddress | PickupAddress | null | undefined): string {
  if (!addr) return 'Address not provided';
  if (typeof addr === 'string') return addr.trim() || 'Address not provided';
  if ('fullAddress' in addr && addr.fullAddress) return addr.fullAddress;
  const parts = [
    'storeName' in addr ? addr.storeName : undefined,
    'line1' in addr ? addr.line1 : undefined,
    'addressLine1' in addr ? addr.addressLine1 : undefined,
    'addressLine2' in addr ? addr.addressLine2 : undefined,
    'street' in addr ? addr.street : undefined,
    'city' in addr ? addr.city : undefined,
    'district' in addr ? addr.district : undefined,
    'state' in addr ? addr.state : undefined,
    'pinCode' in addr ? addr.pinCode : undefined,
    'pincode' in addr ? addr.pincode : undefined,
  ]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean);
  return parts.length > 0 ? Array.from(new Set(parts)).join(', ') : 'Address not provided';
}

export function extractCoords(
  addr: string | DeliveryAddress | PickupAddress | null | undefined,
): { lat: number; lng: number } | null {
  if (!addr || typeof addr === 'string') return null;
  if (typeof addr.lat === 'number' && typeof addr.lng === 'number' && Number.isFinite(addr.lat) && Number.isFinite(addr.lng)) {
    return { lat: addr.lat, lng: addr.lng };
  }
  return null;
}

export function formatItemsSummary(items: OrderItemSnapshot[] | undefined): string {
  if (!Array.isArray(items) || items.length === 0) return 'No items listed';
  return items
    .map((item) => {
      const label = item.productName || item.name || item.title || 'Product';
      const qty = item.quantity ?? item.qty ?? 1;
      const unit = item.unit ? ` ${item.unit}` : '';
      return `${label} ×${qty}${unit}`;
    })
    .join(', ');
}

export function isPaymentEligibleForDelivery(paymentMethod?: string, paymentStatus?: string): boolean {
  const method = (paymentMethod || '').toLowerCase().trim();
  const status = (paymentStatus || '').toLowerCase().trim();
  if (method === 'cod' || method === 'cash_on_delivery') {
    return status !== 'cancelled' && status !== 'failed' && status !== 'refunded';
  }
  return status === 'paid' || status === 'captured' || status === 'authorized' || status === 'verified';
}

export function sanitizeId(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
}

export function isValidFirestoreId(raw: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(raw);
}
