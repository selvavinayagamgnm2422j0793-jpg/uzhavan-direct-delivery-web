import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { JobStatus, UserRole } from '../types/delivery';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatINR(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatTimestamp(value: unknown): string {
  if (!value) return '—';
  let date: Date | null = null;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const candidate = (value as { toDate: () => Date }).toDate();
    if (candidate instanceof Date) date = candidate;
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

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  pending_assignment: 'Pending Assignment',
  assigned: 'Assigned',
  accepted: 'Accepted',
  rejected: 'Rejected',
  pickup_confirmed: 'Picked Up',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  failed: 'Delivery Failed',
};

export const JOB_STATUS_TEXT_COLOR: Record<JobStatus, string> = {
  pending_assignment: 'text-amber-700',
  assigned: 'text-sky-700',
  accepted: 'text-teal-700',
  rejected: 'text-rose-700',
  pickup_confirmed: 'text-indigo-700',
  out_for_delivery: 'text-[#1B5E3F]',
  delivered: 'text-emerald-700',
  failed: 'text-red-700',
};

export const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  delivery_admin: 'Delivery Admin',
  delivery_manager: 'Delivery Manager',
  delivery_partner: 'Delivery Partner',
  customer: 'Customer',
  farmer: 'Farmer',
};

export const VEHICLE_LABELS: Record<string, string> = {
  ev_van: 'EV Cargo Van',
  mini_truck: 'Mini Truck',
  ev_scooter: 'EV Scooter',
  cold_van: 'Cold-Chain Van',
};

export function sanitizeId(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
}

export function isValidFirestoreId(raw: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(raw);
}
