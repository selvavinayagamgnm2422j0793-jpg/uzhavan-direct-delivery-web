import { getFunctions, httpsCallable } from 'firebase/functions';
import { auth } from './firebase';

export type AgriMartStatus = 'pending' | 'accepted' | 'pickup_confirmed' | 'picked_up' | 'out_for_delivery' | 'delivered' | 'cancelled';
export type AgriMartRequest = {
  requestId: string;
  orderNumber: string;
  status: AgriMartStatus;
  storeName: string;
  pickupDistrict: string;
  dropoffDistrict: string;
  paymentMethod: string;
  itemCount: number;
  pickupAddress?: string;
  dropoffName?: string;
  dropoffAddress?: string;
  dropoffPhone?: string;
  items?: { name: string; quantity: number; unit: string }[];
};

const functions = getFunctions(auth.app, 'asia-south1');
const source = 'delivery_portal' as const;
export const listAgriMartRequests = async () =>
  (await httpsCallable<Record<string, never>, { district: string; available: boolean; requests: AgriMartRequest[] }>(
    functions, 'listPortalDeliveryRequests'
  )({})).data;

export const acceptAgriMartRequest = async (requestId: string) =>
  (await httpsCallable(functions, 'acceptDeliveryRequest')({ requestId, source })).data;
export const declineAgriMartRequest = async (requestId: string) =>
  (await httpsCallable(functions, 'rejectDeliveryRequest')({ requestId, source })).data;
export const updateAgriMartStatus = async (
  requestId: string, nextStatus: Exclude<AgriMartStatus, 'pending' | 'accepted' | 'cancelled'>
) => (await httpsCallable(functions, 'updateDeliveryStatus')({ requestId, nextStatus, source })).data;

export const setAgriMartAvailability = async (available: boolean) =>
  (await httpsCallable(functions, 'setPortalAvailability')({ available })).data;
