'use client';
import 'leaflet/dist/leaflet.css';
import { latLngBounds } from 'leaflet';
import { useEffect } from 'react';
import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip, useMap } from 'react-leaflet';

export type Pin = { lat: number; lng: number; label: string; kind: 'stop' | 'done' | 'warehouse' | 'vehicle' };
const COLOR = { stop: '#b3261e', done: '#0a5a48', warehouse: '#14231e', vehicle: '#f4b400' };

function Fit({ pins }: { pins: Pin[] }) {
  const map = useMap();
  // Zoom again only when the set of pins changes, not each time a vehicle moves a little.
  const key = pins.map((p) => p.label).join('|');
  useEffect(() => {
    if (pins.length) map.fitBounds(latLngBounds(pins.map((p) => [p.lat, p.lng])), { padding: [40, 40], maxZoom: 14, animate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map]);
  return null;
}

export default function MapView({ pins, lines = [] }: { pins: Pin[]; lines?: { points: [number, number][]; solid?: boolean }[] }) {
  return (
    <MapContainer center={[12.97, 77.6]} zoom={11} scrollWheelZoom={false} className="h-96 rounded border border-line">
      <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' />
      {lines.map((l, i) => <Polyline key={i} positions={l.points} pathOptions={{ color: l.solid ? '#0a5a48' : '#55665f', weight: l.solid ? 5 : 3, dashArray: l.solid ? undefined : '4 8' }} />)}
      {pins.map((p) => (
        <CircleMarker key={p.label} center={[p.lat, p.lng]} radius={p.kind === 'vehicle' ? 11 : 8} pathOptions={{ color: p.kind === 'vehicle' ? '#14231e' : '#fff', weight: 3, fillColor: COLOR[p.kind], fillOpacity: 1 }}>
          <Tooltip>{p.label}</Tooltip>
        </CircleMarker>
      ))}
      <Fit pins={pins} />
    </MapContainer>
  );
}
