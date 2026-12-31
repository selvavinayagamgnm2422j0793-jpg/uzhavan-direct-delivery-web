/// <reference types="google.maps" />
import { useEffect, useRef, useState } from 'react';
import {
  AdvancedMarker,
  APIProvider,
  Circle,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { MapPin, Navigation, Store, Truck } from 'lucide-react';
import type { DeliveryLocation, DeliveryRequest, DeliveryZone } from '../types/delivery';
import { extractCoords, formatAddress, getStatusLabel } from '../lib/utils';

type ComputeRoutesPromise = ReturnType<typeof google.maps.routes.Route.computeRoutes>;

function RoutePolylineLayer({
  originLat,
  originLng,
  destLat,
  destLng,
}: {
  originLat: number;
  originLng: number;
  destLat: number;
  destLng: number;
}) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const inFlightRef = useRef<{ key: string; promise: ComputeRoutesPromise } | null>(null);

  useEffect(() => {
    if (!routesLib || !map) {
      polylinesRef.current.forEach((p) => p.setMap(null));
      return;
    }

    const requestKey = `${originLat.toFixed(4)},${originLng.toFixed(4)}->${destLat.toFixed(4)},${destLng.toFixed(4)}:DRIVING`;
    if (lastFetchedKeyRef.current === requestKey) {
      polylinesRef.current.forEach((p) => {
        if (p.getMap() !== map) p.setMap(map);
      });
      return;
    }

    let cancelled = false;
    let activePromise: ComputeRoutesPromise;

    if (inFlightRef.current?.key === requestKey) {
      activePromise = inFlightRef.current.promise;
    } else {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
      lastFetchedKeyRef.current = null;

      activePromise = routesLib.Route.computeRoutes({
        origin: { lat: originLat, lng: originLng },
        destination: { lat: destLat, lng: destLng },
        travelMode: 'DRIVING',
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
      });
      inFlightRef.current = { key: requestKey, promise: activePromise };
    }

    activePromise
      .then(({ routes }) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) inFlightRef.current = null;
        lastFetchedKeyRef.current = requestKey;
        if (!routes || routes.length === 0) return;

        const newPolylines = routes[0].createPolylines();
        newPolylines.forEach((polyline: google.maps.Polyline) => {
          polyline.setOptions({
            strokeColor: '#1B5E3F',
            strokeOpacity: 0.9,
            strokeWeight: 4,
          });
          polyline.setMap(map);
        });
        polylinesRef.current = newPolylines;
        if (routes[0].viewport) map.fitBounds(routes[0].viewport, 48);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) inFlightRef.current = null;
        lastFetchedKeyRef.current = requestKey;
        console.error('Route computation error:', error);
      });

    return () => {
      cancelled = true;
    };
  }, [routesLib, map, originLat, originLng, destLat, destLng]);

  useEffect(() => {
    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, []);

  return null;
}

function PinMarker({
  lat,
  lng,
  title,
  subtitle,
  variant,
}: {
  lat: number;
  lng: number;
  title: string;
  subtitle: string;
  variant: 'pickup' | 'dropoff' | 'partner' | 'hub';
}) {
  const [open, setOpen] = useState(false);
  const [markerRef, marker] = useAdvancedMarkerRef();

  const colors = {
    pickup: 'bg-amber-600 text-white border-white',
    dropoff: 'bg-[#1B5E3F] text-white border-white',
    partner: 'bg-slate-900 text-white border-white',
    hub: 'bg-white text-[#1B5E3F] border-[#1B5E3F]',
  };

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat, lng }}
        title={title}
        onClick={() => setOpen(true)}
      >
        <div
          className={`flex h-8 w-8 items-center justify-center rounded-full border-2 shadow-sm transition-transform hover:scale-110 ${colors[variant]}`}
        >
          {variant === 'pickup' && <Store className="h-4 w-4" />}
          {variant === 'dropoff' && <MapPin className="h-4 w-4" />}
          {variant === 'partner' && <Truck className="h-4 w-4" />}
          {variant === 'hub' && <Navigation className="h-3.5 w-3.5" />}
        </div>
      </AdvancedMarker>
      {open && marker && (
        <InfoWindow anchor={marker} maxWidth={220} onCloseClick={() => setOpen(false)}>
          <div className="p-1 text-xs">
            <p className="font-semibold text-[#111816]">{title}</p>
            <p className="mt-0.5 text-[#52605B]">{subtitle}</p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

interface LiveDispatchMapProps {
  zones?: DeliveryZone[];
  requests?: DeliveryRequest[];
  locations?: DeliveryLocation[];
  selectedRequest?: DeliveryRequest | null;
  heightClassName?: string;
}

export function LiveDispatchMap({
  zones = [],
  requests = [],
  locations = [],
  selectedRequest = null,
  heightClassName = 'h-[400px]',
}: LiveDispatchMapProps) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

  const focusRequest =
    selectedRequest || requests.find((r) => r.status === 'out_for_delivery') || requests[0] || null;

  const pickupCoords = focusRequest ? extractCoords(focusRequest.pickupAddress) : null;
  const dropoffCoords = focusRequest ? extractCoords(focusRequest.deliveryAddress) : null;

  const hasRenderablePoint = Boolean(
    pickupCoords || dropoffCoords || locations.length > 0 || zones.length > 0,
  );

  if (!apiKey) {
    return (
      <div
        className={`${heightClassName} w-full rounded-xl border border-[#E0E5E2] bg-[#EEF1EF] flex flex-col items-center justify-center p-6 text-center`}
      >
        <Navigation className="h-6 w-6 text-[#1B5E3F]" />
        <p className="mt-2 text-sm font-medium text-[#111816]">Optional map view</p>
        <p className="mt-1 max-w-sm text-xs text-[#52605B]">
          Order management, partner approvals, and status tracking work without Google Maps. Add{' '}
          <span className="font-mono">VITE_GOOGLE_MAPS_API_KEY</span> to enable live map routes.
        </p>
      </div>
    );
  }

  if (!hasRenderablePoint) {
    return (
      <div
        className={`${heightClassName} w-full rounded-xl border border-[#E0E5E2] bg-[#F8FAF9] flex flex-col items-center justify-center p-6 text-center`}
      >
        <MapPin className="h-6 w-6 text-[#7A8782]" />
        <p className="mt-2 text-sm font-medium text-[#111816]">No live GPS coordinates yet</p>
        <p className="mt-1 max-w-sm text-xs text-[#52605B]">
          Live pins appear automatically once a partner publishes GPS telemetry or delivery zones are added.
        </p>
      </div>
    );
  }

  const center =
    pickupCoords && dropoffCoords
      ? { lat: (pickupCoords.lat + dropoffCoords.lat) / 2, lng: (pickupCoords.lng + dropoffCoords.lng) / 2 }
      : locations[0]
        ? { lat: locations[0].lat, lng: locations[0].lng }
        : zones[0]
          ? { lat: zones[0].centerLat, lng: zones[0].centerLng }
          : pickupCoords || dropoffCoords!;

  return (
    <div className={`${heightClassName} w-full overflow-hidden rounded-xl border border-[#E0E5E2] bg-[#EEF1EF]`}>
      <APIProvider apiKey={apiKey} libraries={['marker', 'routes']} language="en" region="IN">
        <GoogleMap
          mapId="DEMO_MAP_ID"
          defaultCenter={center}
          defaultZoom={11}
          gestureHandling="greedy"
          disableDefaultUI={false}
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          className="h-full w-full"
        >
          {zones.map((zone) => (
            <Circle
              key={zone.id}
              center={{ lat: zone.centerLat, lng: zone.centerLng }}
              radius={zone.radiusKm * 1000}
              strokeColor="#1B5E3F"
              strokeOpacity={0.35}
              strokeWeight={1.5}
              fillColor="#1B5E3F"
              fillOpacity={0.05}
            />
          ))}

          {zones.map((zone) => (
            <PinMarker
              key={`hub-${zone.id}`}
              lat={zone.centerLat}
              lng={zone.centerLng}
              title={zone.name}
              subtitle={`${zone.district} Hub · ${zone.slaMinutes} min SLA`}
              variant="hub"
            />
          ))}

          {focusRequest && pickupCoords && (
            <PinMarker
              lat={pickupCoords.lat}
              lng={pickupCoords.lng}
              title={`Pickup: ${focusRequest.storeName}`}
              subtitle={`${focusRequest.sellerOrderNumber} · ${formatAddress(focusRequest.pickupAddress)}`}
              variant="pickup"
            />
          )}

          {focusRequest && dropoffCoords && (
            <PinMarker
              lat={dropoffCoords.lat}
              lng={dropoffCoords.lng}
              title={`Drop-off: ${focusRequest.customerName}`}
              subtitle={`${getStatusLabel(focusRequest.status)} · ${formatAddress(focusRequest.deliveryAddress)}`}
              variant="dropoff"
            />
          )}

          {pickupCoords && dropoffCoords && (
            <RoutePolylineLayer
              originLat={pickupCoords.lat}
              originLng={pickupCoords.lng}
              destLat={dropoffCoords.lat}
              destLng={dropoffCoords.lng}
            />
          )}

          {locations.map((loc) => (
            <PinMarker
              key={loc.partnerId}
              lat={loc.lat}
              lng={loc.lng}
              title={`Partner ${loc.partnerId.slice(0, 8)}`}
              subtitle={`${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}${loc.speedKmh ? ` · ${loc.speedKmh} km/h` : ''}`}
              variant="partner"
            />
          ))}
        </GoogleMap>
      </APIProvider>
    </div>
  );
}
