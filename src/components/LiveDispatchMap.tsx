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
import type { DeliveryJob, DeliveryLocation, DeliveryZone } from '../types/delivery';
import { JOB_STATUS_LABELS } from '../lib/utils';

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
  jobs?: DeliveryJob[];
  locations?: DeliveryLocation[];
  selectedJob?: DeliveryJob | null;
  heightClassName?: string;
}

export function LiveDispatchMap({
  zones = [],
  jobs = [],
  locations = [],
  selectedJob = null,
  heightClassName = 'h-[400px]',
}: LiveDispatchMapProps) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

  const focusJob = selectedJob || jobs.find((j) => j.status === 'out_for_delivery') || jobs[0] || null;
  const center = focusJob
    ? { lat: (focusJob.pickupLat + focusJob.dropoffLat) / 2, lng: (focusJob.pickupLng + focusJob.dropoffLng) / 2 }
    : zones[0]
      ? { lat: zones[0].centerLat, lng: zones[0].centerLng }
      : { lat: 13.0694, lng: 80.1948 };

  if (!apiKey) {
    return (
      <div
        className={`${heightClassName} w-full rounded-xl border border-[#E0E5E2] bg-[#EEF1EF] flex flex-col items-center justify-center p-6 text-center`}
      >
        <Navigation className="h-6 w-6 text-[#1B5E3F]" />
        <p className="mt-2 text-sm font-medium text-[#111816]">Google Maps API key not configured</p>
        <p className="mt-1 max-w-sm text-xs text-[#52605B]">
          Set VITE_GOOGLE_MAPS_API_KEY to display live fleet markers, route polylines, and delivery zones.
        </p>
      </div>
    );
  }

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

          {focusJob && (
            <>
              <PinMarker
                lat={focusJob.pickupLat}
                lng={focusJob.pickupLng}
                title={`Pickup: ${focusJob.pickupName}`}
                subtitle={`${focusJob.orderNumber} · ${focusJob.pickupAddress}`}
                variant="pickup"
              />
              <PinMarker
                lat={focusJob.dropoffLat}
                lng={focusJob.dropoffLng}
                title={`Drop-off: ${focusJob.dropoffName}`}
                subtitle={`${JOB_STATUS_LABELS[focusJob.status]} · ${focusJob.dropoffAddress}`}
                variant="dropoff"
              />
              <RoutePolylineLayer
                originLat={focusJob.pickupLat}
                originLng={focusJob.pickupLng}
                destLat={focusJob.dropoffLat}
                destLng={focusJob.dropoffLng}
              />
            </>
          )}

          {locations.map((loc) => (
            <PinMarker
              key={loc.partnerId}
              lat={loc.lat}
              lng={loc.lng}
              title={`Partner ${loc.partnerId}`}
              subtitle={`${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}${loc.speedKmh ? ` · ${loc.speedKmh} km/h` : ''}`}
              variant="partner"
            />
          ))}
        </GoogleMap>
      </APIProvider>
    </div>
  );
}
