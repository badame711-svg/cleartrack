// Server-side geocoding for candidate locations.
// 1. Fast path: static lookup for common clearance-work locations (incl. spelling variants).
// 2. Fallback: OpenStreetMap Nominatim (free, no API key) for anything else, worldwide.
// Failures are non-fatal: the caller stores null coords and the candidate simply
// doesn't appear on the map (with the location string preserved).

const STATIC_COORDS: Record<string, [number, number]> = {
  'washington, dc': [38.9072, -77.0369],
  'fort meade, md': [39.1087, -76.7433],
  'annapolis junction, md': [39.1246, -76.7811],
  'springfield, va': [38.7893, -77.1872],
  'reston, va': [38.9586, -77.357],
  'chantilly, va': [38.8943, -77.4311],
  'norfolk, va': [36.8508, -76.2859],
  'tampa, fl': [27.9506, -82.4572],
  'el paso, tx': [31.7619, -106.485],
  'san antonio, tx': [29.4241, -98.4936],
  'lackland afb, tx': [29.3842, -98.617],
  'houston, tx': [29.7604, -95.3698],
  'colorado springs, co': [38.8339, -104.8214],
  'huntsville, al': [34.7304, -86.5861],
  'augusta, ga': [33.4735, -82.0105],
  'honolulu, hi': [21.3069, -157.8583],
  'pearl harbor, hi': [21.3537, -157.974],
  'jbphh': [21.3487, -157.9394],
  'jbphh, hi': [21.3487, -157.9394],
  'jbphh hawaii': [21.3487, -157.9394],
  'joint base pearl harbor-hickam': [21.3487, -157.9394],
  'joint base pearl harbor hickam': [21.3487, -157.9394],
  'hickam afb, hi': [21.3487, -157.9394],
  'fort bragg, nc': [35.139, -79.0064],
  'fort liberty, nc': [35.139, -79.0064],
  'san diego, ca': [32.7157, -117.1611],
  'los angeles, ca': [34.0522, -118.2437],
  'new york, ny': [40.7128, -74.006],
  'baltimore, md': [39.2904, -76.6122],
  'columbia, md': [39.2037, -76.861],
  'mclean, va': [38.9339, -77.1773],
  'arlington, va': [38.8816, -77.091],
  'alexandria, va': [38.8048, -77.0469],
  'quantico, va': [38.5221, -77.2934],
  'dahlgren, va': [38.3493, -77.0488],
  'st. louis, mo': [38.627, -90.1994],
  'denver, co': [39.7392, -104.9903],
  'las vegas, nv': [36.1699, -115.1398],
  'omaha, ne': [41.2565, -95.9345],
  'pensacola, fl': [30.4213, -87.2169],
  'jacksonville, fl': [30.3322, -81.6557],
  'orlando, fl': [28.5383, -81.3792],
  'miami, fl': [25.7617, -80.1918],
  'atlanta, ga': [33.749, -84.388],
  'charleston, sc': [32.7765, -79.9311],
  'phoenix, az': [33.4484, -112.074],
  'sierra vista, az': [31.5455, -110.2641],
  'dayton, oh': [39.7589, -84.1916],
  'wright-patterson afb, oh': [39.8261, -84.0483],
  'hawaii': [21.3069, -157.8583],
  'seattle, wa': [47.6062, -122.3321],
  'fort belvoir, va': [38.712, -77.1467],
  'tysons, va': [38.9187, -77.2311],
  // Common OCONUS duty locations
  'qatar': [25.3548, 51.1839],
  'doha, qatar': [25.2854, 51.531],
  'al udeid ab, qatar': [25.1173, 51.315],
  'kuwait': [29.3117, 47.4818],
  'ramstein ab, germany': [49.4369, 7.6003],
  'ramstein, germany': [49.4447, 7.5553],
  'wiesbaden, germany': [50.0782, 8.2398],
  'stuttgart, germany': [48.7758, 9.1829],
  'kaiserslautern, germany': [49.4401, 7.7491],
  'okinawa, japan': [26.3344, 127.8056],
  'yokota ab, japan': [35.7485, 139.3485],
  'camp humphreys, south korea': [36.9628, 127.031],
  'osan ab, south korea': [37.0906, 127.0296],
  'guam': [13.4443, 144.7937],
  'djibouti': [11.5721, 43.1456],
  'bahrain': [26.0667, 50.5577],
  'uae': [24.4539, 54.3773],
  'iraq': [33.3152, 44.3661],
  'baghdad, iraq': [33.3152, 44.3661],
};

// Normalize common abbreviations so variants match the static table and geocode better
function normalizeLocation(location: string): string {
  return location
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\bft\.?\s/g, 'fort ')
    .replace(/\bafb\b/g, 'afb')
    .replace(/\ba\.?f\.?b\.?\b/g, 'afb');
}

export function staticGeocode(location: string): { lat: number; lng: number } | null {
  if (!location) return null;
  const key = normalizeLocation(location);
  if (STATIC_COORDS[key]) {
    const [lat, lng] = STATIC_COORDS[key];
    return { lat, lng };
  }
  // Partial match on city segment
  const city = key.split(',')[0]?.trim();
  if (city) {
    for (const [k, v] of Object.entries(STATIC_COORDS)) {
      if (k.startsWith(city + ',')) return { lat: v[0], lng: v[1] };
    }
  }
  return null;
}

// Phase 4A §7.3c: bias the remote geocoder to the US unless the location
// string explicitly names a non-US country. Historical mis-geocodes ('Vienna,
// VA' plotting in Europe, a mid-Pacific marker) came from unbiased worldwide
// lookups.
const NON_US_COUNTRIES = [
  'qatar', 'kuwait', 'germany', 'japan', 'south korea', 'korea', 'guam',
  'djibouti', 'bahrain', 'uae', 'united arab emirates', 'iraq', 'afghanistan',
  'italy', 'spain', 'united kingdom', 'uk', 'england', 'poland', 'romania',
  'turkey', 'greece', 'belgium', 'netherlands', 'canada', 'mexico',
  'philippines', 'australia', 'saudi arabia', 'jordan', 'egypt', 'israel',
];

export function namesNonUsCountry(location: string): boolean {
  const norm = normalizeLocation(location);
  return NON_US_COUNTRIES.some(
    (c) => norm === c || norm.endsWith(', ' + c) || norm.endsWith(' ' + c) || norm.includes(c + ',')
  );
}

// Full geocode: static table first, then OpenStreetMap Nominatim (US-biased
// unless the string names another country).
export async function geocodeLocation(location: string): Promise<{ lat: number; lng: number } | null> {
  if (!location || !location.trim()) return null;

  const fromStatic = staticGeocode(location);
  if (fromStatic) return fromStatic;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const bias = namesNonUsCountry(location) ? '' : '&countrycodes=us';
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1${bias}&q=${encodeURIComponent(location.trim())}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'ClearTrack-Recruiting/1.0 (candidate location mapping)',
        'Accept': 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const data = await res.json();
    if (Array.isArray(data) && data.length > 0 && data[0]?.lat && data[0]?.lon) {
      const lat = parseFloat(data[0].lat);
      const lng = parseFloat(data[0].lon);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    }
    return null;
  } catch (e) {
    console.error('Geocoding failed for location:', location, e);
    return null;
  }
}
