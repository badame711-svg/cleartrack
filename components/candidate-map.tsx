'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import 'leaflet/dist/leaflet.css';
// Phase 4A §7.1b: the client-side static geocoding fallback was removed.
// Markers are plotted ONLY from server-verified coordinates
// (geocodeStatus === 'ok' with non-null lat/lng).
//
// MAP-RESTORE (2026-09-10, owner order):
//  §1 tiles = keyless OSM standard (tile.openstreetmap.org), attribution
//     "© OpenStreetMap contributors". Labels render in local language (ruled).
//     Browsers do not allow a page to set the User-Agent on <img> tile requests;
//     the app is identified to OSM by the Referer header (referrerPolicy below).
//  §3 optional three-position person-type filter (Candidates · Employees · Both),
//     default Both — enabled by the `personTypeFilter` prop (dashboard mount).
//  §5 marker shape carries person type: candidate = filled circle,
//     employee = hollow ring. Colour continues to carry clearance type.
//  §6 legend = Person type group (filter-aware) + Clearance type group.
//  §7 tooltip: Name / Contract / Location / Clearance, muted labels, hairline
//     card; markers are keyboard-focusable and open the tooltip on focus.
//  §8 count line describes the FILTERED feed.

// Clearance type color mapping
const CLEARANCE_MAP_COLORS: Record<string, string> = {
  'Top Secret/SCI': '#7C3AED', // purple
  'TS/SCI': '#7C3AED',
  'Top Secret': '#2563EB',     // blue
  'Secret': '#059669',          // emerald
  'Confidential': '#D97706',    // amber
  'Public Trust': '#6B7280',    // gray
  'Unspecified': '#9CA3AF',     // light gray
};

function getClearanceColor(clearance: string): string {
  return CLEARANCE_MAP_COLORS[clearance] || CLEARANCE_MAP_COLORS['Unspecified'];
}

export type MapPersonType = 'candidate' | 'employee';
export type PersonTypeFilter = 'candidate' | 'employee' | 'both';

interface CandidateLocation {
  id: number;
  firstName: string;
  lastName: string;
  location: string;
  latitude?: number | null;
  longitude?: number | null;
  geocodeStatus?: string | null;
  clearanceRequired: string;
  contractName?: string | null;
  /** Absent on feeds that pre-date the widened dashboard feed → treated as candidate. */
  personType?: MapPersonType | string | null;
}

interface CandidateMapProps {
  candidates: CandidateLocation[];
  /** Phase 5C §2b: map height in px (default 400; dashboard caps at 280). */
  height?: number;
  /** MAP-RESTORE §3: render the Candidates · Employees · Both segmented control. */
  personTypeFilter?: boolean;
}

function personTypeOf(c: CandidateLocation): MapPersonType {
  return c.personType === 'employee' ? 'employee' : 'candidate';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const FILTER_LABEL: Record<PersonTypeFilter, string> = {
  candidate: 'Candidates',
  employee: 'Employees',
  both: 'Both',
};

const FILTER_NOUN: Record<PersonTypeFilter, [string, string]> = {
  candidate: ['candidate', 'candidates'],
  employee: ['employee', 'employees'],
  both: ['person', 'people'],
};

export default function CandidateMap({ candidates, height = 400, personTypeFilter = false }: CandidateMapProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<any>(null);
  const leafletRef = useRef<any>(null);
  const markersPlacedRef = useRef(false);
  const [mapReady, setMapReady] = useState(false);
  const [showUnmappable, setShowUnmappable] = useState(false);
  const [filter, setFilter] = useState<PersonTypeFilter>('both');

  // §3/§8: the filtered feed. Without the filter prop every row passes.
  const filtered = useMemo(() => {
    if (!personTypeFilter || filter === 'both') return candidates;
    return candidates.filter(c => personTypeOf(c) === filter);
  }, [candidates, filter, personTypeFilter]);

  // Stable serialization key so we only recompute geocoded when data truly changes
  const candidateKey = useMemo(
    () => filtered.map(c => `${c.id}:${c.location}:${c.latitude ?? ''}:${c.longitude ?? ''}:${c.geocodeStatus ?? ''}:${c.clearanceRequired}:${personTypeOf(c)}`).join('|'),
    [filtered]
  );

  // Split into mappable (server-verified 'ok' coords only) and unmappable.
  const { mappable, unmappable } = useMemo(() => {
    const ok: CandidateLocation[] = [];
    const bad: CandidateLocation[] = [];
    for (const c of filtered) {
      if (c.geocodeStatus === 'ok' && c.latitude != null && c.longitude != null) ok.push(c);
      else bad.push(c);
    }
    return { mappable: ok, unmappable: bad };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey]);

  // Cluster nearby markers: group by coordinates rounded to a ~0.15° grid,
  // then average each group's coordinates for the cluster position.
  const geocoded = useMemo(() => {
    const CELL = 0.15;
    const results: { lat: number; lng: number; candidates: CandidateLocation[] }[] = [];
    const locationMap = new Map<string, { latSum: number; lngSum: number; candidates: CandidateLocation[] }>();

    for (const c of mappable) {
      const key = `${Math.round((c.latitude as number) / CELL)},${Math.round((c.longitude as number) / CELL)}`;
      if (!locationMap.has(key)) locationMap.set(key, { latSum: 0, lngSum: 0, candidates: [] });
      const entry = locationMap.get(key)!;
      entry.latSum += c.latitude as number;
      entry.lngSum += c.longitude as number;
      entry.candidates.push(c);
    }
    for (const entry of Array.from(locationMap.values())) {
      results.push({
        lat: entry.latSum / entry.candidates.length,
        lng: entry.lngSum / entry.candidates.length,
        candidates: entry.candidates,
      });
    }
    return results;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mappable]);

  // Get unique clearance types for legend (from the filtered feed)
  const clearanceTypes = useMemo(() => {
    const types = new Set<string>();
    for (const c of filtered) {
      types.add(c.clearanceRequired);
    }
    // Sort in a logical order
    const order = ['Top Secret/SCI', 'TS/SCI', 'Top Secret', 'Secret', 'Confidential', 'Public Trust', 'Unspecified'];
    return [...types].sort((a, b) => {
      const ai = order.indexOf(a);
      const bi = order.indexOf(b);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey]);

  // §6: which person-type legend rows to show (filter-aware).
  const showCandidateRow = personTypeFilter ? filter !== 'employee' : true;
  const showEmployeeRow = personTypeFilter ? filter !== 'candidate' : candidates.some(c => personTypeOf(c) === 'employee');

  useEffect(() => {
    if (!mapRef.current || mapInstanceRef.current) return;

    let cancelled = false;

    (async () => {
      const L = (await import('leaflet')).default;

      if (cancelled || !mapRef.current) return;

      leafletRef.current = L;

      // Create map centered on continental US
      const map = L.map(mapRef.current, {
        center: [39.0, -98.0],
        zoom: 4,
        minZoom: 2,
        zoomControl: true,
        scrollWheelZoom: true,
        attributionControl: false,
      });

      // §1: keyless OSM standard tiles. Labels are local-language (owner ruled).
      // OSM tile usage policy: identify the application — the browser owns the
      // User-Agent, so the Referer (this app's origin) is the identifier we can
      // send; referrerPolicy guarantees it is sent cross-origin.
      const osmUrl = 'https' + '://' + 'tile.openstreetmap.org/{z}/{x}/{y}.png';
      L.tileLayer(osmUrl, {
        maxZoom: 19,
        referrerPolicy: 'strict-origin-when-cross-origin',
      }).addTo(map);

      // Add attribution in small text
      L.control.attribution({ position: 'bottomright', prefix: false })
        .addAttribution('\u00a9 <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors')
        .addTo(map);

      mapInstanceRef.current = map;
      setMapReady(true);
    })();

    return () => {
      cancelled = true;
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
  }, []);

  // Add/update markers when map is ready and data changes
  useEffect(() => {
    if (!mapReady || !mapInstanceRef.current || !leafletRef.current) return;

    const L = leafletRef.current;
    const map = mapInstanceRef.current;

    // Clear existing markers
    map.eachLayer((layer: any) => {
      if (layer._isMarker) map.removeLayer(layer);
    });

    // Add circle markers for each location group, split by clearance type AND
    // person type (§5: shape must be unambiguous per marker).
    for (const loc of geocoded) {
      const byGroup = new Map<string, { type: string; personType: MapPersonType; cands: CandidateLocation[] }>();
      for (const c of loc.candidates) {
        const pt = personTypeOf(c);
        const key = `${c.clearanceRequired}|${pt}`;
        if (!byGroup.has(key)) byGroup.set(key, { type: c.clearanceRequired, personType: pt, cands: [] });
        byGroup.get(key)!.cands.push(c);
      }

      let offsetIndex = 0;
      const totalAtLocation = loc.candidates.length;

      for (const group of Array.from(byGroup.values())) {
        const { type, personType, cands } = group;
        const color = getClearanceColor(type);
        const offsetLat = totalAtLocation > 1 ? (offsetIndex * 0.15) - ((byGroup.size - 1) * 0.075) : 0;
        const offsetLng = totalAtLocation > 1 ? (offsetIndex * 0.12) : 0;

        const radius = Math.min(6 + cands.length * 1.5, 14);

        // §5: candidate = filled circle (white hairline); employee = hollow ring
        // in the same clearance colour with a transparent centre.
        const marker = L.circleMarker([loc.lat + offsetLat, loc.lng + offsetLng], personType === 'employee'
          ? { radius, fillColor: color, fillOpacity: 0, color, weight: 2.5, opacity: 1 }
          : { radius, fillColor: color, fillOpacity: 0.85, color: '#fff', weight: 2, opacity: 1 });

        marker._isMarker = true;

        // §7: one block per person — Name / Contract / Location / Clearance type.
        const rows = (c: CandidateLocation) => [
          ['Name', `${c.firstName} ${c.lastName}`],
          ['Contract', c.contractName || '—'],
          ['Location', c.location || '—'],
          ['Clearance type', c.clearanceRequired || 'Unspecified'],
        ].map(([k, v]) => `<div style="display:flex;gap:8px;font-size:11px;line-height:16px;"><span style="color:#9CA3AF;width:88px;flex-shrink:0;">${k}</span><span style="color:#1E2A45;">${escapeHtml(String(v))}</span></div>`).join('');
        const shown = cands.slice(0, 5);
        const tooltipContent = `
          <div style="font-family:system-ui;min-width:200px;">
            ${shown.map((c, i) => `<div style="${i > 0 ? 'border-top:1px solid #E5E7EB;margin-top:6px;padding-top:6px;' : ''}">${rows(c)}</div>`).join('')}
            ${cands.length > 5 ? `<div style="font-size:10px;color:#9CA3AF;margin-top:4px;">+${cands.length - 5} more</div>` : ''}
          </div>
        `;

        marker.bindTooltip(tooltipContent, {
          direction: 'top',
          offset: [0, -8],
          className: 'leaflet-tooltip-custom',
        });

        marker.addTo(map);

        // §7: keyboard-focusable marker; same tooltip on focus.
        const el: SVGElement | null = typeof marker.getElement === 'function' ? marker.getElement() : null;
        if (el) {
          el.setAttribute('tabindex', '0');
          el.setAttribute('role', 'img');
          el.setAttribute('aria-label', shown.map(c => `${c.firstName} ${c.lastName}`).join(', '));
          el.addEventListener('focus', () => marker.openTooltip());
          el.addEventListener('blur', () => marker.closeTooltip());
        }
        offsetIndex++;
      }
    }

    // Only fit bounds on the very first time markers are placed — not on subsequent re-renders
    if (geocoded.length > 0 && !markersPlacedRef.current) {
      markersPlacedRef.current = true;
      const bounds = L.latLngBounds(geocoded.map(g => [g.lat, g.lng]));
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 6 });
    }
  }, [mapReady, geocoded]);

  if (candidates.length === 0) {
    return (
      <div>
        <div className="flex items-center gap-2 mb-4">
          <MapPin className="w-4 h-4 text-[#1E2A45]" />
          <span className="font-heading text-base font-semibold text-[#1E2A45]">Candidate Locations</span>
        </div>
        <p className="text-sm text-gray-400 py-8">No location data available</p>
      </div>
    );
  }

  // §8: count line describes the filtered feed.
  const noun = FILTER_NOUN[personTypeFilter ? filter : 'both'];
  const countLine = personTypeFilter
    ? `${mappable.length} ${mappable.length === 1 ? noun[0] : noun[1]} mapped · ${unmappable.length} unmappable`
    : `${mappable.length} mapped · ${unmappable.length} unmappable`;

  const segment = (value: PersonTypeFilter) => {
    const active = filter === value;
    return (
      <button
        key={value}
        type="button"
        role="radio"
        aria-checked={active}
        data-testid={`map-filter-${value}`}
        onClick={() => { if (!active) setFilter(value); }}
        className={`px-2.5 py-0.5 text-[11px] font-medium leading-5 transition-colors ${
          active ? 'bg-[#1E2A45] text-white' : 'bg-white text-[#1E2A45] hover:bg-slate-50'
        }`}
      >
        {FILTER_LABEL[value]}
      </button>
    );
  };

  return (
    <div>
      <div className="flex items-center gap-3 mb-4">
        <MapPin className="w-4 h-4 text-[#1E2A45]" />
        <span className="font-heading text-base font-semibold text-[#1E2A45]">Candidate Locations</span>
        {personTypeFilter && (
          <span
            role="radiogroup"
            aria-label="Person type"
            data-testid="map-filter"
            className="inline-flex overflow-hidden rounded border border-[#1E2A45] divide-x divide-[#1E2A45]"
          >
            {segment('candidate')}
            {segment('employee')}
            {segment('both')}
          </span>
        )}
        <button
          type="button"
          data-testid="map-count-line"
          onClick={() => unmappable.length > 0 && setShowUnmappable(v => !v)}
          className={`text-xs ml-auto tabular-nums ${unmappable.length > 0 ? 'text-amber-600 hover:text-amber-700 underline decoration-dotted cursor-pointer' : 'text-gray-400 cursor-default'}`}
          title={unmappable.length > 0 ? 'Click to see who couldn\u2019t be mapped' : undefined}
        >
          {countLine}
        </button>
      </div>

      {showUnmappable && unmappable.length > 0 && (
        <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
          <p className="text-[11px] font-semibold text-amber-800 uppercase tracking-wider mb-1.5">Couldn&apos;t be mapped</p>
          <div className="space-y-0.5">
            {unmappable.map(c => (
              <p key={c.id} className="text-xs text-amber-800">
                {c.firstName} {c.lastName} — {c.location || 'no location'}
              </p>
            ))}
          </div>
        </div>
      )}

      <div className="relative">
        {/* Map container */}
        <div
          ref={mapRef}
          className="w-full rounded-lg overflow-hidden border border-gray-200/70"
          style={{ height }}
        />

        {/* Legend overlay — §6: two stacked groups */}
        <div className="absolute bottom-3 left-3 bg-white rounded-lg border border-gray-200 px-3 py-2.5 z-[1000]" data-testid="map-legend">
          <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1.5">Person Type</p>
          <div className="space-y-1 mb-2.5">
            {showCandidateRow && (
              <div className="flex items-center gap-2" data-testid="legend-candidate">
                <span className="w-3 h-3 rounded-full flex-shrink-0 bg-[#1E2A45]" />
                <span className="text-[11px] text-gray-700 font-medium">Candidate</span>
              </div>
            )}
            {showEmployeeRow && (
              <div className="flex items-center gap-2" data-testid="legend-employee">
                <span className="w-3 h-3 rounded-full flex-shrink-0 border-2 border-[#1E2A45] bg-transparent" />
                <span className="text-[11px] text-gray-700 font-medium">Employee</span>
              </div>
            )}
          </div>
          <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1.5">Clearance Type</p>
          <div className="space-y-1">
            {clearanceTypes.map(type => (
              <div key={type} className="flex items-center gap-2">
                <span
                  className="w-3 h-3 rounded-full flex-shrink-0 border border-white"
                  style={{ backgroundColor: getClearanceColor(type), boxShadow: '0 0 0 1px rgba(0,0,0,0.1)' }}
                />
                <span className="text-[11px] text-gray-700 font-medium">{type}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
