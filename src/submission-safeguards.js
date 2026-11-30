// ============ Submission safeguards ============
// City-editable settings for who may submit a plan and how often.
// Used by the server (server/dashboard-api.js) and the tests. DeLand's values are the worked example.

// --- CONFIG: location ---
// Two-letter country codes (ISO 3166-1) that may submit plans. Cloudflare reports
// "T1" for Tor, so Tor is refused unless you add it. An empty list allows every country.
export const ALLOWED_COUNTRIES = ['US'];
// State or province code (ISO 3166-2, without the country) that counts as "in state".
export const HOME_REGION_CODE = 'FL';
// Postal codes that count as "local".
export const LOCAL_POSTAL_CODES = ['32720', '32721', '32723', '32724'];
// A plan located within this many miles of the center also counts as "local".
export const LOCAL_CENTER = { latitude: 29.0283, longitude: -81.3031 };
export const LOCAL_RADIUS_MILES = 25;

// --- CONFIG: limits ---
// Plans accepted from one network (IPv4 address or IPv6 /64) in any rolling 24 hours.
export const NETWORK_DAILY_LIMIT = 10;
// How long a browser remembers its plan, so a new plan replaces the earlier one.
export const BROWSER_RECEIPT_DAYS = 180;

export const SUBMISSION_AREAS = ['local', 'state', 'outside', 'unknown'];

const known = country => typeof country === 'string' && country !== '' && country.toUpperCase() !== 'XX';

// Haversine distance in miles between two points given in degrees.
export function milesBetween(a, b) {
  const rad = degrees => degrees * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude), dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// `cf` is Cloudflare's request.cf object (absent in Node and local development).
// Returns 'local', 'state', 'outside' or 'unknown'; nothing more precise is kept.
export function submissionArea(cf) {
  if (!cf || !known(cf.country)) return 'unknown';
  const postal = String(cf.postalCode ?? '').trim();
  if (postal && LOCAL_POSTAL_CODES.includes(postal)) return 'local';
  const latitude = Number.parseFloat(cf.latitude), longitude = Number.parseFloat(cf.longitude);
  if (Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    && milesBetween(LOCAL_CENTER, { latitude, longitude }) <= LOCAL_RADIUS_MILES) return 'local';
  if (typeof cf.regionCode === 'string' && cf.regionCode.toUpperCase() === HOME_REGION_CODE.toUpperCase()) return 'state';
  return 'outside';
}

// A missing or unknown ("XX") country is allowed; any other country must be listed.
export function countryAllowed(cf) {
  if (!known(cf?.country) || !ALLOWED_COUNTRIES.length) return true;
  return ALLOWED_COUNTRIES.some(code => code.toUpperCase() === cf.country.toUpperCase());
}
