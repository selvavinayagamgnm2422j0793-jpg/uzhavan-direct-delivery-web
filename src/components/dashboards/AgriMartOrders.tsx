import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, RefreshCw, Package, Truck } from 'lucide-react';
import {
  acceptAgriMartRequest, declineAgriMartRequest, listAgriMartRequests,
  setAgriMartAvailability, updateAgriMartStatus, type AgriMartRequest, type AgriMartStatus,
} from '../../lib/agrimartApi';

const nextSteps: Partial<Record<AgriMartStatus, { status: 'pickup_confirmed' | 'picked_up' | 'out_for_delivery' | 'delivered'; label: string }>> = {
  accepted: { status: 'pickup_confirmed', label: 'Confirm pickup' },
  pickup_confirmed: { status: 'picked_up', label: 'Mark picked up' },
  picked_up: { status: 'out_for_delivery', label: 'Out for delivery' },
  out_for_delivery: { status: 'delivered', label: 'Mark delivered' },
};
const button = 'rounded-lg px-3 py-2 font-medium text-sm border border-emerald-700 text-emerald-800 hover:bg-emerald-50 disabled:opacity-50';
const label = (s: string) => s.replace(/_/g, ' ');

export function AgriMartOrders() {
  const [orders, setOrders] = useState<AgriMartRequest[]>([]);
  const [district, setDistrict] = useState('');
  const [available, setAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [desktopNotifications, setDesktopNotifications] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted'
  );
  const mounted = useRef(false);
  const loadingRef = useRef(false);
  const mutationRef = useRef(false);
  const knownOffers = useRef<Set<string> | null>(null);

  const reload = useCallback(async () => {
    if (loadingRef.current || mutationRef.current) return;
    loadingRef.current = true;
    try {
      const result = await listAgriMartRequests();
      if (!mounted.current) return;
      const pending = result.requests.filter(r => r.status === 'pending');
      const upcoming = new Set(pending.map(r => r.requestId));
      if (knownOffers.current) {
        const added = pending.filter(r => !knownOffers.current!.has(r.requestId));
        if (added.length) {
          const msg = added.length === 1 ? 'New AgriMart delivery order available.' : `${added.length} new AgriMart delivery orders available.`;
          setNotice(msg);
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try { new Notification('AgriMart delivery', { body: msg }); } catch { /* in-app alert stays visible */ }
          }
        }
      } else if (pending.length) setNotice(`${pending.length} AgriMart order(s) waiting for acceptance.`);
      knownOffers.current = upcoming;
      setOrders(result.requests);
      setDistrict(result.district);
      setAvailable(result.available);
      setError('');
    } catch (err) {
      if (mounted.current) {
        setOrders([]);
        setError(err instanceof Error ? err.message : 'Unable to connect to AgriMart. Please retry.');
      }
    } finally {
      loadingRef.current = false;
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void reload();
    const interval = window.setInterval(() => { if (!document.hidden || (typeof Notification !== 'undefined' && Notification.permission === 'granted')) void reload(); }, 15000);
    const visible = () => { if (!document.hidden) void reload(); };
    document.addEventListener('visibilitychange', visible);
    return () => { mounted.current = false; window.clearInterval(interval); document.removeEventListener('visibilitychange', visible); };
  }, [reload]);

  const run = async (action: () => Promise<unknown>) => {
    if (busy || loadingRef.current || mutationRef.current) return;
    mutationRef.current = true;
    setBusy(true);
    setError('');
    let failure = '';
    try { await action(); }
    catch (err) { failure = err instanceof Error ? err.message : 'Unable to update order.'; }
    finally {
      mutationRef.current = false;
      await reload();
      if (mounted.current) { setBusy(false); if (failure) setError(failure); }
    }
  };

  const pending = orders.filter(o => o.status === 'pending');
  const active = orders.filter(o => !['pending', 'delivered', 'cancelled'].includes(o.status));
  const history = orders.filter(o => ['delivered', 'cancelled'].includes(o.status));
  const card = (order: AgriMartRequest, offer: boolean) => {
    const next = nextSteps[order.status];
    return (
      <div key={order.requestId} className="rounded-xl border border-[#E0E5E2] bg-white p-4 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-semibold text-[#111816]">{order.orderNumber}</p>
          <span className="text-xs capitalize rounded-full bg-emerald-50 px-2 py-1 text-emerald-800">{label(order.status)}</span>
        </div>
        <p className="text-sm">{order.storeName} · {order.pickupDistrict} → {order.dropoffDistrict}</p>
        <p className="text-xs text-[#52605B]">{order.itemCount} item(s) · {order.paymentMethod.toUpperCase()}</p>
        {!offer && order.dropoffAddress && (
          <div className="text-sm space-y-1 border-t border-[#E0E5E2] pt-2">
            <p><b>Pickup:</b> {order.pickupAddress}</p>
            <p><b>Deliver to:</b> {order.dropoffName}, {order.dropoffAddress}</p>
            {order.dropoffPhone && <p><a className="text-emerald-800 underline" href={`tel:${order.dropoffPhone.replace(/[^+\d]/g, '')}`}>Call customer</a></p>}
            <ul className="text-xs text-[#52605B]">{order.items?.map((i, idx) => <li key={idx}>{i.name} × {i.quantity} {i.unit}</li>)}</ul>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {offer && <>
            <button className={button} disabled={busy || !available} onClick={() => void run(() => acceptAgriMartRequest(order.requestId))}>Accept order</button>
            <button className={button} disabled={busy} onClick={() => void run(() => declineAgriMartRequest(order.requestId))}>Decline</button>
          </>}
          {!offer && next && <button className={button} disabled={busy}
            onClick={() => {
              if (next.status === 'delivered' && !window.confirm('Confirm the order has been handed over to the customer?')) return;
              void run(() => updateAgriMartStatus(order.requestId, next.status));
            }}>{next.label}</button>}
        </div>
      </div>
    );
  };
  return (
    <section className="rounded-2xl border border-emerald-200 bg-[#F5FBF7] p-4 md:p-6 space-y-4" aria-label="AgriMart delivery orders">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h2 className="text-lg font-semibold flex gap-2 items-center text-[#1B5E3F]"><Package size={20} /> AgriMart live orders</h2>
          <p className="text-xs text-[#52605B]">Orders placed on AgriMart · refreshes every 15 seconds while this page is open.</p>
          {district && <p className="text-xs capitalize mt-1">Pickup district: {district} · {available ? 'Available' : 'Offline / busy'}</p>}
        </div>
        <div className="flex gap-2 flex-wrap">
          <button className={button} disabled={busy || loading} onClick={() => void reload()}><RefreshCw size={14} className="inline mr-1" /> Refresh</button>
          {district && <button className={button} disabled={busy} onClick={() => void run(() => setAgriMartAvailability(!available))}>{available ? 'Go offline' : 'Go available'}</button>}
          {typeof Notification !== 'undefined' && !desktopNotifications && Notification.permission !== 'denied' &&
            <button className={button} onClick={async () => { setDesktopNotifications((await Notification.requestPermission()) === 'granted'); }}><Bell size={14} className="inline mr-1" /> Enable alerts</button>}
        </div>
      </div>
      {notice && <div role="status" className="bg-emerald-100 p-3 rounded-lg text-sm text-emerald-900 flex justify-between gap-3"><span><Bell size={16} className="inline mr-1" />{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss alert">×</button></div>}
      {error && <p role="alert" className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">{error}</p>}
      {loading ? <p role="status" className="text-sm">Connecting to AgriMart…</p> : !error && <>
        <div>
          <h3 className="text-sm font-semibold mb-2">New orders ({pending.length})</h3>
          {pending.length ? <div className="grid sm:grid-cols-2 gap-3">{pending.map(o => card(o, true))}</div> : <p className="text-sm text-[#52605B]">{available ? 'No orders waiting in your pickup district.' : 'Go available to receive new offers.'}</p>}
        </div>
        <div>
          <h3 className="text-sm font-semibold mb-2"><Truck size={16} className="inline mr-1" /> My deliveries ({active.length})</h3>
          {active.length ? <div className="grid sm:grid-cols-2 gap-3">{active.map(o => card(o, false))}</div> : <p className="text-sm text-[#52605B]">No active AgriMart deliveries.</p>}
        </div>
        {history.length > 0 && <div><h3 className="text-sm font-semibold mb-2">Recent completed / cancelled</h3><div className="grid sm:grid-cols-2 gap-3">{history.map(o => card(o, false))}</div></div>}
      </>}
    </section>
  );
}
