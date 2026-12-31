/**
 * Drop-in React tracking component for the AgriMart Customer Dashboard
 * (https://agrimart-gray.vercel.app/).
 * Fetches non-PII live delivery status from the Uzhavan Direct Delivery API
 * (https://uzhavan-direct-delivery-web.vercel.app/).
 */
import { useEffect, useState } from 'react';

export interface CustomerTrackingData {
  orderId: string;
  orderNumber: string;
  status: string;
  etaMinutes: number;
  zoneName: string;
  partnerName: string | null;
  partnerVehicle: string | null;
  lastLocation: { lat: number; lng: number; updatedAt: string } | null;
  updatedAt: string;
}

export function CustomerTrackingWidget({
  apiBaseUrl = 'https://uzhavan-direct-delivery-web.vercel.app',
  orderId,
}: {
  apiBaseUrl?: string;
  orderId: string;
}) {
  const [data, setData] = useState<CustomerTrackingData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/tracking/${encodeURIComponent(orderId)}`);
        if (!res.ok) throw new Error('Tracking not yet available');
        const json = (await res.json()) as { tracking: CustomerTrackingData };
        if (active) {
          setData(json.tracking);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to fetch tracking');
      }
    };
    load();
    const timer = setInterval(load, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [apiBaseUrl, orderId]);

  if (error) return <p className="text-sm text-neutral-600">{error}</p>;
  if (!data) return <p className="text-sm text-neutral-500">Loading delivery status…</p>;

  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-4 text-sm">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="font-semibold text-neutral-900">Order {data.orderNumber}</h3>
        <span className="font-mono text-xs text-emerald-700">{data.status.replace(/_/g, ' ')}</span>
      </div>
      <p className="mt-2 text-neutral-600">{data.zoneName}</p>
      {data.partnerName && (
        <p className="mt-1 text-neutral-600">Partner: {data.partnerName}</p>
      )}
    </div>
  );
}
