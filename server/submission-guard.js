// Safeguards for public plan submissions: the Turnstile bot check, the signed browser
// receipt cookie and the keyed network hash. Web Crypto only, so it runs in Workers and Node.
import { BROWSER_RECEIPT_DAYS } from '../src/submission-safeguards.js';

const encoder = new TextEncoder();
const RECEIPT_COOKIE = 'budget_plan';
const RECEIPT_SECONDS = BROWSER_RECEIPT_DAYS * 24 * 60 * 60;
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const decode = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const hmac = material => crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export const signingReady = env => typeof env.REVIEWER_SESSION_SECRET === 'string' && env.REVIEWER_SESSION_SECRET.length >= 32;

// A separate key for each purpose, derived from REVIEWER_SESSION_SECRET, so a receipt or a
// network hash can never be mistaken for (or used to forge) a staff or reviewer cookie.
async function purposeKey(env, purpose) {
  const root = await hmac(encoder.encode(env.REVIEWER_SESSION_SECRET));
  return hmac(await crypto.subtle.sign('HMAC', root, encoder.encode(`community-budget:${purpose}`)));
}

// ---- Bot check (Cloudflare Turnstile) ----
// 'off' when neither key is set, 'misconfigured' when only one is, 'on' when both are.
export function botCheckState(env) {
  const site = Boolean(env.TURNSTILE_SITE_KEY), secret = Boolean(env.TURNSTILE_SECRET_KEY);
  return site && secret ? 'on' : site || secret ? 'misconfigured' : 'off';
}

async function siteverify(token, remoteip, env) {
  const body = { secret: env.TURNSTILE_SECRET_KEY, response: token, ...(remoteip ? { remoteip } : {}) };
  const response = await fetch(SITEVERIFY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Turnstile siteverify returned ${response.status}`);
  return response.json();
}

// Resolves to 'passed', 'rejected' (the token is missing, invalid, expired or reused) or
// 'unavailable' (the service could not be reached or refused our secret). Tests inject
// env.TURNSTILE_VERIFY(token, remoteip, env) so no test touches the network.
export async function verifyBotCheck(token, remoteip, env) {
  if (typeof token !== 'string' || !token || token.length > 2048) return 'rejected';
  let result;
  try { result = await (env.TURNSTILE_VERIFY || siteverify)(token, remoteip, env); }
  catch { return 'unavailable'; }
  if (result?.success === true) return 'passed';
  const codes = Array.isArray(result?.['error-codes']) ? result['error-codes'] : [];
  if (!result || typeof result.success !== 'boolean' || codes.some(code => ['internal-error', 'missing-input-secret', 'invalid-input-secret'].includes(code))) return 'unavailable';
  return 'rejected';
}

// ---- Browser receipt: the plan this browser sent last ----
export async function receiptCookie(request, id, env) {
  const payload = encode(encoder.encode(JSON.stringify({ id, exp: Math.floor(Date.now() / 1000) + RECEIPT_SECONDS })));
  const signature = encode(await crypto.subtle.sign('HMAC', await purposeKey(env, 'plan-receipt'), encoder.encode(payload)));
  return `${RECEIPT_COOKIE}=${payload}.${signature}; Path=/api/submissions; HttpOnly; SameSite=Lax; Max-Age=${RECEIPT_SECONDS}${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
}

// The plan id from a valid, unexpired receipt, or null for a missing, forged or expired one.
export async function receiptPlan(request, env) {
  if (!signingReady(env)) return null;
  const token = request.headers.get('Cookie')?.split(';').map(s => s.trim()).find(s => s.startsWith(`${RECEIPT_COOKIE}=`))?.slice(RECEIPT_COOKIE.length + 1);
  if (!token || token.length > 1024) return null;
  try {
    const [payload, signature, extra] = token.split('.');
    if (!signature || extra !== undefined || !await crypto.subtle.verify('HMAC', await purposeKey(env, 'plan-receipt'), decode(signature), encoder.encode(payload))) return null;
    const receipt = JSON.parse(new TextDecoder().decode(decode(payload)));
    const now = Math.floor(Date.now() / 1000);
    if (!uuid(receipt.id) || !Number.isInteger(receipt.exp) || receipt.exp <= now || receipt.exp > now + RECEIPT_SECONDS) return null;
    return receipt.id;
  } catch { return null; }
}

// ---- Network hash ----
// IPv4: the whole address. IPv6: only the /64 prefix, so rotating privacy addresses count as
// one network. Returns null for anything that is not an IP address, and for loopback
// addresses (127.x.x.x and ::1), which only a local development server ever reports.
export function networkKey(address) {
  if (typeof address !== 'string') return null;
  let text = address.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const ipv4 = value => {
    const parts = value.split('.');
    return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255) ? parts.map(Number).join('.') : null;
  };
  const v4Key = value => value && !value.startsWith('127.') ? `v4:${value}` : null;
  if (!text.includes(':')) return v4Key(ipv4(text));
  // An embedded IPv4 tail (for example ::ffff:192.0.2.1) becomes two hextets.
  const tail = text.match(/:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) {
    const v4 = ipv4(tail[1]);
    if (!v4) return null;
    const [a, b, c, d] = v4.split('.').map(Number);
    text = `${text.slice(0, -tail[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groups = half => half ? half.split(':') : [];
  const head = groups(halves[0]), rest = halves.length === 2 ? groups(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (!all.every(group => /^[0-9a-f]{1,4}$/.test(group))) return null;
  const hextets = all.map(group => group.padStart(4, '0'));
  // IPv4-mapped addresses (::ffff:a.b.c.d) are IPv4 clients.
  if (hextets.slice(0, 5).every(group => group === '0000') && hextets[5] === 'ffff') {
    const n = parseInt(hextets[6] + hextets[7], 16);
    return v4Key([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
  }
  if (hextets.slice(0, 7).every(group => group === '0000') && hextets[7] === '0001') return null;
  return `v6:${hextets.slice(0, 4).join(':')}::/64`;
}

// A keyed hash of the client's network: 32 hex characters, or null when the address is
// missing, is a local development address, or cannot be parsed. The address itself is never kept.
export async function networkHash(request, env) {
  const key = networkKey(request.headers.get('CF-Connecting-IP'));
  if (!key) return null;
  const digest = await crypto.subtle.sign('HMAC', await purposeKey(env, 'network-hash'), encoder.encode(key));
  return [...new Uint8Array(digest).slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
