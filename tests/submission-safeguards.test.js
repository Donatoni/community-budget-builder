import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { localDatabase } from '../server/dashboard-local.js';
import { handleDashboardRequest, validateSubmission } from '../server/dashboard-api.js';
import { dashboardStore } from '../server/dashboard-store.js';
import { authenticateStaff, staffCookie } from '../server/staff-auth.js';
import { reviewerGate } from '../server/reviewer-access.js';
import { networkHash, networkKey, receiptCookie } from '../server/submission-guard.js';
import { ALL_COST_CENTERS, COST_CENTER_VERSION } from '../src/cost-centers.js';
import { submissionsCSV } from '../src/dashboard-data.js';
import {
  ALLOWED_COUNTRIES, HOME_REGION_CODE, LOCAL_POSTAL_CODES, LOCAL_CENTER, LOCAL_RADIUS_MILES,
  NETWORK_DAILY_LIMIT, BROWSER_RECEIPT_DAYS, SUBMISSION_AREAS, submissionArea, countryAllowed, milesBetween,
} from '../src/submission-safeguards.js';
import { cutsReaching } from './support/catalog.js';

const origin = 'https://budget.example.gov';
const SECRET = 'test-dashboard-signing-secret-at-least-32';
const plan = (cuts = ALL_COST_CENTERS.map(cut => cut.id)) => ({ id: crypto.randomUUID(), costCenterVersion: COST_CENTER_VERSION, cuts });
function environment(t, extra = {}) {
  const env = { DASHBOARD_DB: localDatabase(':memory:'), ADMIN_EMAIL: 'admin@example.gov', ADMIN_PASSWORD: 'test-administrator-password', REVIEWER_SESSION_SECRET: SECRET, REVIEWER_PASSWORD: 'reviewer-password', ...extra };
  t.after(() => env.DASHBOARD_DB.close());
  return env;
}
// Cloudflare adds request.cf in the Pages runtime; Node's Request has none, so tests attach it.
function request(path, { method = 'GET', body, cookie, ip, cf, headers = {} } = {}) {
  const req = new Request(origin + path, { method, headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(ip ? { 'CF-Connecting-IP': ip } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (cf) Object.defineProperty(req, 'cf', { value: cf });
  return req;
}
const submit = (env, body, options = {}) => handleDashboardRequest(request('/api/submissions', { method: 'POST', body, ...options }), env);
const receipt = response => response.headers.get('Set-Cookie')?.split(';')[0];
async function staff(env) {
  const user = await authenticateStaff(env.ADMIN_EMAIL, env.ADMIN_PASSWORD, env);
  return (await staffCookie(request('/'), user, env)).split(';')[0];
}
const admin = async (env, query = '') => {
  const response = await handleDashboardRequest(request(`/api/admin/submissions${query}`, { cookie: await staff(env) }), env);
  return { status: response.status, data: await response.json() };
};
const row = (env, id) => dashboardStore(env).submission(id);
// A point due north of LOCAL_CENTER at the given distance in miles.
const north = miles => ({ latitude: String(LOCAL_CENTER.latitude + miles / 69.05), longitude: String(LOCAL_CENTER.longitude) });
const HOME_COUNTRY = ALLOWED_COUNTRIES[0] || 'US';
const otherRegion = HOME_REGION_CODE === 'ZZ' ? 'YY' : 'ZZ';

test('location buckets come from postal code, distance and region, and unlisted countries are refused', async t => {
  assert.equal(submissionArea(undefined), 'unknown');
  assert.equal(submissionArea({}), 'unknown');
  assert.equal(submissionArea({ country: 'XX', postalCode: LOCAL_POSTAL_CODES[0] }), 'unknown');
  if (LOCAL_POSTAL_CODES.length) assert.equal(submissionArea({ country: HOME_COUNTRY, postalCode: LOCAL_POSTAL_CODES[0], regionCode: otherRegion, ...north(LOCAL_RADIUS_MILES * 4) }), 'local');
  assert.equal(submissionArea({ country: HOME_COUNTRY, postalCode: '00000-not-local', regionCode: otherRegion, ...north(LOCAL_RADIUS_MILES * 0.9) }), 'local');
  assert.ok(Math.abs(milesBetween(LOCAL_CENTER, { latitude: Number(north(LOCAL_RADIUS_MILES).latitude), longitude: LOCAL_CENTER.longitude }) - LOCAL_RADIUS_MILES) < 0.2);
  assert.equal(submissionArea({ country: HOME_COUNTRY, regionCode: HOME_REGION_CODE, ...north(LOCAL_RADIUS_MILES * 1.2) }), 'state');
  assert.equal(submissionArea({ country: HOME_COUNTRY, regionCode: otherRegion, ...north(LOCAL_RADIUS_MILES * 1.2) }), 'outside');
  assert.equal(submissionArea({ country: HOME_COUNTRY, regionCode: otherRegion, latitude: 'not a number', longitude: '' }), 'outside');
  assert.equal(countryAllowed(undefined), true);
  assert.equal(countryAllowed({ country: 'XX' }), true);
  for (const country of ALLOWED_COUNTRIES) assert.equal(countryAllowed({ country }), true);
  if (!ALLOWED_COUNTRIES.length) return;
  for (const country of ['T1', 'ZZ'].filter(code => !ALLOWED_COUNTRIES.includes(code))) assert.equal(countryAllowed({ country }), false, country);

  const env = environment(t);
  const refused = await submit(env, plan(), { cf: { country: 'T1' } });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, 'location');
  // Each stored row keeps only the bucket: no postal code, coordinates or country.
  const cases = [[{ country: HOME_COUNTRY, regionCode: HOME_REGION_CODE, ...north(LOCAL_RADIUS_MILES * 0.5) }, 'local'], [{ country: HOME_COUNTRY, regionCode: HOME_REGION_CODE, ...north(LOCAL_RADIUS_MILES * 3) }, 'state'], [{ country: HOME_COUNTRY, regionCode: otherRegion }, 'outside'], [undefined, 'unknown']];
  for (const [cf, area] of cases) {
    const body = plan();
    assert.equal((await submit(env, body, { cf })).status, 201);
    const saved = await row(env, body.id);
    assert.equal(saved.area, area);
    assert.deepEqual(Object.keys(saved).sort(), ['area', 'catalog_version', 'id', 'network_hash', 'reduction', 'snapshot', 'status', 'submitted_at', 'superseded_by']);
  }
});

test('the bot check is off, misconfigured or enforced with an injected verifier', async t => {
  const config = async env => (await handleDashboardRequest(request('/api/submissions/config'), env)).json();
  const session = async env => (await (await handleDashboardRequest(request('/api/admin/session', { cookie: await staff(env) }), env)).json()).safeguards;
  const off = environment(t);
  assert.deepEqual(await config(off), { turnstileSiteKey: null });
  assert.deepEqual(await session(off), { botCheck: 'off' });
  assert.equal((await submit(off, plan())).status, 201);
  for (const keys of [{ TURNSTILE_SITE_KEY: 'site-key' }, { TURNSTILE_SECRET_KEY: 'secret-key' }]) {
    const env = environment(t, { ...keys, TURNSTILE_VERIFY: () => assert.fail('must not verify') });
    const response = await submit(env, { ...plan(), turnstileToken: 'token' });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'unavailable');
    assert.deepEqual(await config(env), { turnstileSiteKey: null });
    assert.deepEqual(await session(env), { botCheck: 'misconfigured' });
  }

  const calls = [];
  let reply;
  const on = environment(t, { TURNSTILE_SITE_KEY: 'public-site-key', TURNSTILE_SECRET_KEY: 'server-secret', TURNSTILE_VERIFY: async (token, remoteip, env) => { calls.push({ token, remoteip, secret: env.TURNSTILE_SECRET_KEY }); return reply(); } });
  assert.deepEqual(await config(on), { turnstileSiteKey: 'public-site-key' });
  assert.deepEqual(await session(on), { botCheck: 'on' });
  const missing = await submit(on, plan());
  assert.equal(missing.status, 403);
  assert.equal((await missing.json()).code, 'bot-check');
  assert.equal(calls.length, 0);
  const outcomes = [
    [() => ({ success: false, 'error-codes': ['invalid-input-response'] }), 403],
    [() => ({ success: false, 'error-codes': ['timeout-or-duplicate'] }), 403],
    [() => { throw new TypeError('fetch failed'); }, 503],
    [() => ({ success: false, 'error-codes': ['internal-error'] }), 503],
    [() => ({ success: false, 'error-codes': ['invalid-input-secret'] }), 503],
    [() => 'not json', 503],
    [() => ({ success: true, hostname: 'budget.example.gov' }), 201],
  ];
  for (const [result, status] of outcomes) {
    reply = result;
    const body = plan();
    const response = await submit(on, { ...body, turnstileToken: 'a-token' }, { ip: '198.51.100.9' });
    assert.equal(response.status, status, String(result));
    assert.equal(Boolean(await row(on, body.id)), status === 201);
  }
  assert.deepEqual(calls.at(-1), { token: 'a-token', remoteip: '198.51.100.9', secret: 'server-secret' });
  // An invalid plan is refused before the single-use token is spent.
  const before = calls.length;
  assert.equal((await submit(on, { ...plan(), cuts: ['unknown'], turnstileToken: 'a-token' })).status, 400);
  assert.equal(calls.length, before);
});

test('the submission settings endpoint sits behind the same coming-soon gate as submissions', async t => {
  const env = environment(t), loadPage = async name => new Response(name);
  for (const path of ['/api/submissions', '/api/submissions/config']) assert.equal((await reviewerGate(request(path), env, loadPage)).status, 401, path);
  await dashboardStore(env).setSetting('coming_soon', 'false');
  for (const path of ['/api/submissions', '/api/submissions/config']) assert.equal(await reviewerGate(request(path), env, loadPage), null, path);
  const response = await handleDashboardRequest(request('/api/submissions/config/'), env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  assert.equal((await handleDashboardRequest(request('/api/submissions/config', { method: 'POST', body: {} }), env)).status, 401, 'only GET is public');
});

test('a signing secret is required before plans are accepted', async t => {
  for (const REVIEWER_SESSION_SECRET of [undefined, '', 'too-short-secret']) {
    const response = await submit(environment(t, { REVIEWER_SESSION_SECRET }), plan());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'unavailable');
  }
});

test('a new plan from the same browser replaces the earlier one and keeps its record', async t => {
  const env = environment(t);
  const first = plan(), second = plan(cutsReaching()), third = plan();
  const one = await submit(env, first);
  assert.equal(one.status, 201);
  assert.equal((await one.json()).replaced, false);
  const cookie = one.headers.get('Set-Cookie');
  assert.match(cookie, new RegExp(`^budget_plan=[^;]+; Path=/api/submissions; HttpOnly; SameSite=Lax; Max-Age=${BROWSER_RECEIPT_DAYS * 86400}; Secure$`));
  assert.doesNotMatch(await receiptCookie(new Request('http://localhost:5173/'), first.id, env), /Secure/);

  const two = await submit(env, second, { cookie: receipt(one) });
  assert.equal(two.status, 201);
  assert.deepEqual(Object.keys(await two.json()).sort(), ['id', 'replaced', 'submittedAt']);
  assert.equal((await submit(env, second, { cookie: receipt(one) })).status, 201, 'a retry of the replacement is idempotent');
  const retried = await submit(env, second, { cookie: receipt(one) });
  assert.equal((await retried.json()).replaced, true, 'a retry still reports that the first save replaced a plan');
  const old = await row(env, first.id);
  assert.equal(old.superseded_by, second.id);
  assert.equal(old.snapshot, validateSubmission(first).snapshot, 'the earlier plan is kept unchanged');
  assert.equal((await row(env, second.id)).superseded_by, null);

  // The earlier receipt now points at a replaced plan, so it counts as a first submission.
  const stale = await submit(env, third, { cookie: receipt(one) });
  assert.equal((await stale.json()).replaced, false);
  assert.equal((await row(env, second.id)).superseded_by, null);

  const { data } = await admin(env);
  assert.equal(data.submissions.length, 3);
  assert.equal(data.submissions.find(item => item.id === first.id).supersededBy, second.id);
  assert.equal(data.summary.count, 2, 'replaced plans never count in the summary');
  assert.equal(data.signals.superseded, 1);

  // The same id with different content is still refused, and the receipt is not consulted.
  assert.equal((await submit(env, { ...second, cuts: ALL_COST_CENTERS.map(cut => cut.id) }, { cookie: receipt(two) })).status, 409);
});

test('forged, foreign or orphaned receipts are treated as a first submission', async t => {
  const env = environment(t);
  const first = plan();
  const one = await submit(env, first);
  const [payload, signature] = receipt(one).slice('budget_plan='.length).split('.');
  const forgedPayload = btoa(JSON.stringify({ id: first.id, exp: Math.floor(Date.now() / 1000) + 3600 })).replaceAll('=', '');
  const staffValue = (await staff(env)).split('=')[1];
  const otherSecret = (await receiptCookie(request('/'), first.id, { REVIEWER_SESSION_SECRET: 'a-completely-different-signing-secret' })).split(';')[0];
  for (const cookie of [`budget_plan=${payload}.${signature.slice(0, -2)}AA`, `budget_plan=${forgedPayload}.${signature}`, `budget_plan=${staffValue}`, otherSecret, `budget_plan=${payload}`, 'budget_plan=']) {
    const response = await submit(env, plan(), { cookie });
    assert.equal(response.status, 201, cookie);
    assert.equal((await response.json()).replaced, false, cookie);
    assert.equal((await row(env, first.id)).superseded_by, null, cookie);
  }
  // Staff deleted the plan the receipt points to.
  await handleDashboardRequest(request(`/api/admin/submissions/${first.id}`, { method: 'DELETE', cookie: await staff(env) }), env);
  const orphan = await submit(env, plan(), { cookie: receipt(one) });
  assert.equal(orphan.status, 201);
  assert.equal((await orphan.json()).replaced, false);
});

test('each network is capped per rolling day, counting replaced plans, with Retry-After', async t => {
  const env = environment(t);
  const ip = '203.0.113.7';
  const hash = await networkHash(request('/', { ip }), env);
  assert.match(hash, /^[0-9a-f]{32}$/);
  // Plans older than 24 hours no longer count.
  const store = dashboardStore(env);
  for (let i = 0; i < NETWORK_DAILY_LIMIT; i++) await store.createSubmission({ ...validateSubmission(plan()), submitted_at: new Date(Date.now() - 86400000 - 60000 * (i + 1)).toISOString(), network_hash: hash });
  let cookie, last;
  for (let i = 0; i < NETWORK_DAILY_LIMIT; i++) {
    last = plan();
    const response = await submit(env, last, { ip, cookie });
    assert.equal(response.status, 201, `plan ${i + 1}`);
    // Every second plan replaces the one before it; replaced plans still count toward the cap.
    cookie = i % 2 ? undefined : receipt(response);
  }
  const refused = await submit(env, plan(), { ip });
  assert.equal(refused.status, 429);
  const body = await refused.json();
  assert.equal(body.code, 'rate-limited');
  const wait = Number(refused.headers.get('Retry-After'));
  assert.ok(Number.isInteger(wait) && wait > 86000 && wait <= 86400, String(wait));
  assert.equal(refused.headers.get('Set-Cookie'), null);
  // A retry of a plan that was already saved is still accepted at the cap.
  assert.equal((await submit(env, last, { ip })).status, 201);
  assert.equal((await submit(env, plan(), { ip: '203.0.113.8' })).status, 201, 'another network is unaffected');
  const rows = (await store.submissions('2000-01-01', '2100-01-01')).filter(item => item.network_hash === hash);
  assert.equal(rows.length, NETWORK_DAILY_LIMIT * 2);
});

test('IPv6 addresses group by /64, IPv4 by address, and missing addresses skip the cap', async t => {
  assert.equal(networkKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), 'v6:2001:0db8:0001:0002::/64');
  assert.equal(networkKey('2001:DB8:1:2::1'), 'v6:2001:0db8:0001:0002::/64');
  assert.equal(networkKey('[2001:db8:1:2::1%eth0]'), 'v6:2001:0db8:0001:0002::/64');
  assert.equal(networkKey('::2'), 'v6:0000:0000:0000:0000::/64');
  for (const loopback of ['::1', '127.0.0.1', '127.8.9.10', '::ffff:127.0.0.1']) assert.equal(networkKey(loopback), null, `${loopback} is a local development address`);
  assert.equal(networkKey('::ffff:192.0.2.1'), 'v4:192.0.2.1');
  assert.equal(networkKey('::ffff:c000:201'), 'v4:192.0.2.1');
  assert.equal(networkKey('192.0.2.1'), 'v4:192.0.2.1');
  for (const value of [null, '', 'local', '256.1.1.1', '1.2.3', '1::2::3', '1:2:3:4:5:6:7:8:9', 'g::1', 'not-an-ip']) assert.equal(networkKey(value), null, String(value));

  const env = environment(t);
  const hashOf = ip => networkHash(request('/', { ip }), env);
  assert.equal(await hashOf('2001:db8:1:2::1'), await hashOf('2001:db8:1:2:ffff:eeee:dddd:cccc'));
  assert.notEqual(await hashOf('2001:db8:1:2::1'), await hashOf('2001:db8:1:3::1'));
  assert.notEqual(await hashOf('192.0.2.1'), await hashOf('192.0.2.2'));
  assert.equal(await networkHash(request('/', { ip: '192.0.2.1' }), { REVIEWER_SESSION_SECRET: 'another-secret-that-is-at-least-32-chars' }) === await hashOf('192.0.2.1'), false, 'the hash is keyed');
  for (let i = 0; i < NETWORK_DAILY_LIMIT; i++) assert.equal((await submit(env, plan(), { ip: `2001:db8:1:2::${(i + 1).toString(16)}` })).status, 201);
  assert.equal((await submit(env, plan(), { ip: '2001:db8:1:2:9999::1' })).status, 429, 'a rotated address in the same /64 shares the cap');
  assert.equal((await submit(env, plan(), { ip: '2001:db8:1:3::1' })).status, 201);
  for (const ip of [undefined, 'local']) {
    for (let i = 0; i <= NETWORK_DAILY_LIMIT; i++) {
      const body = plan();
      assert.equal((await submit(env, body, { ip })).status, 201);
      assert.equal((await row(env, body.id)).network_hash, null);
    }
  }
});

test('the network hash and address never appear in any response or export', async t => {
  const env = environment(t);
  const ip = '198.51.100.23';
  const hash = await networkHash(request('/', { ip }), env);
  const bodies = [];
  const first = await submit(env, plan(), { ip });
  bodies.push(await first.text(), first.headers.get('Set-Cookie'));
  const second = await submit(env, plan(), { ip, cookie: receipt(first) });
  bodies.push(await second.text(), second.headers.get('Set-Cookie'));
  const refused = await submit(env, plan(), { ip, cf: { country: 'T1' } });
  bodies.push(await refused.text());
  const cookie = await staff(env);
  for (const path of ['/api/admin/submissions', '/api/admin/submissions?unique=1', '/api/admin/submissions?area=unknown', '/api/admin/session', '/api/submissions/config']) {
    const response = await handleDashboardRequest(request(path, { cookie }), env);
    bodies.push(await response.text(), [...response.headers].join('\n'));
  }
  const { data } = await admin(env);
  bodies.push(submissionsCSV(data.submissions));
  for (const text of bodies) {
    assert.ok(!text.includes(hash), 'hash leaked');
    assert.ok(!text.includes(ip), 'address leaked');
    assert.ok(!/network_?hash/i.test(text), 'hash field leaked');
  }
  assert.equal(data.submissions[0].networkPlans, 1, 'a replaced plan does not count as a second plan on the network');
});

test('admin list filters by area and network, reports signals, and keeps replaced plans out of the summary', async t => {
  const env = environment(t);
  const cf = area => ({ local: { country: HOME_COUNTRY, regionCode: HOME_REGION_CODE, ...north(1) }, state: { country: HOME_COUNTRY, regionCode: HOME_REGION_CODE, ...north(LOCAL_RADIUS_MILES * 3) }, outside: { country: HOME_COUNTRY, regionCode: otherRegion } })[area];
  const send = async (area, ip, cookie) => {
    // Distinct timestamps keep "most recent" unambiguous.
    await new Promise(resolve => setTimeout(resolve, 3));
    const body = plan();
    const response = await submit(env, body, { ip, cookie, cf: cf(area) });
    assert.equal(response.status, 201);
    return { id: body.id, cookie: receipt(response) };
  };
  // Network A: a local plan replaced by another local plan, then a second browser's state plan.
  const a1 = await send('local', '192.0.2.10');
  const a2 = await send('local', '192.0.2.10', a1.cookie);
  const a3 = await send('state', '192.0.2.10');
  // Network B: one outside plan. No address: two unknown plans.
  const b1 = await send('outside', '192.0.2.20');
  const u1 = await send(undefined), u2 = await send(undefined);
  // A legacy row from before the migration has NULL area and hash.
  const legacy = plan();
  await dashboardStore(env).createSubmission(validateSubmission(legacy));

  const { data } = await admin(env);
  assert.equal(data.submissions.length, 7);
  const byId = Object.fromEntries(data.submissions.map(item => [item.id, item]));
  assert.deepEqual([a1, a2, a3, b1, u1].map(({ id }) => [byId[id].area, byId[id].networkPlans, byId[id].supersededBy]),
    [['local', 2, a2.id], ['local', 2, null], ['state', 2, null], ['outside', 1, null], ['unknown', null, null]]);
  assert.equal(byId[legacy.id].area, 'unknown');
  assert.equal(data.summary.count, 6);
  assert.deepEqual(data.signals, { areas: { local: 1, state: 1, outside: 1, unknown: 3 }, sharedNetwork: 2, superseded: 1 });
  assert.deepEqual(Object.keys(data.signals.areas), SUBMISSION_AREAS);

  const ids = async query => {
    const { status, data: result } = await admin(env, query);
    assert.equal(status, 200, query);
    return { list: result.submissions.map(item => item.id).sort(), count: result.summary.count, signals: result.signals };
  };
  const sorted = (...items) => items.map(item => item.id).sort();
  assert.deepEqual(await ids('?area=local'), { list: sorted(a1, a2), count: 1, signals: data.signals });
  assert.deepEqual((await ids('?area=unknown')).list, sorted(u1, u2, legacy));
  assert.deepEqual((await ids('?area=all')).list.length, 7);
  // One most recent active plan per network; rows without a network are all kept.
  const unique = await ids('?unique=1');
  assert.deepEqual(unique.list, sorted(a3, b1, u1, u2, legacy));
  assert.equal(unique.count, 5);
  const localUnique = await ids('?area=local&unique=1');
  assert.deepEqual(localUnique.list, sorted(a2));
  assert.equal(localUnique.count, 1);
  for (const query of ['?area=nearby', '?area=', '?unique=yes', '?unique=2', '?area=LOCAL']) {
    const { status, data: result } = await admin(env, query);
    if (query === '?area=') { assert.equal(status, 200); continue; }
    assert.equal(status, 400, query);
    assert.ok(result.error);
  }

  // Deleting the newer plan brings the plan it replaced back into the counts.
  const cookie = await staff(env);
  assert.equal((await handleDashboardRequest(request(`/api/admin/submissions/${a2.id}`, { method: 'DELETE', cookie }), env)).status, 200);
  assert.equal((await row(env, a1.id)).superseded_by, null);
  const after = (await admin(env)).data;
  assert.equal(after.submissions.length, 6);
  assert.equal(after.summary.count, 6);
  assert.equal(after.signals.superseded, 0);
  assert.equal((await handleDashboardRequest(request(`/api/admin/submissions/${a1.id}`, { method: 'DELETE', cookie }), env)).status, 200);
  assert.equal((await admin(env)).data.submissions.length, 5);
});

test('deleting a plan passes its place to the plan it replaced, wherever it sits in the chain', async t => {
  const env = environment(t);
  const send = async cookie => {
    await new Promise(resolve => setTimeout(resolve, 3));
    const body = plan();
    const response = await submit(env, body, { ip: '192.0.2.30', cookie });
    assert.equal(response.status, 201);
    return { id: body.id, cookie: receipt(response) };
  };
  const remove = async id => handleDashboardRequest(request(`/api/admin/submissions/${id}`, { method: 'DELETE', cookie: await staff(env) }), env);
  const pointer = async item => (await row(env, item.id)).superseded_by;
  // One browser sends three plans in a row; another browser sends one of its own.
  const first = await send();
  const second = await send(first.cookie);
  const third = await send(second.cookie);
  const other = await send();
  assert.deepEqual([await pointer(first), await pointer(second), await pointer(third)], [second.id, third.id, null]);
  assert.equal((await admin(env)).data.summary.count, 2);

  // Deleting an already replaced plan: nothing new is counted, and its place stays empty.
  assert.equal((await remove(first.id)).status, 200);
  assert.deepEqual([await pointer(second), await pointer(third)], [third.id, null]);
  assert.equal((await admin(env)).data.summary.count, 2);

  // A fresh chain: the middle plan goes, and the oldest now points at the newest.
  const fourth = await send(third.cookie);
  assert.deepEqual([await pointer(second), await pointer(third), await pointer(fourth)], [third.id, fourth.id, null]);
  assert.equal((await remove(third.id)).status, 200);
  assert.deepEqual([await pointer(second), await pointer(fourth)], [fourth.id, null]);
  assert.equal((await admin(env)).data.summary.count, 2);

  // The newest goes, so the plan it replaced counts again. The other browser's plan is untouched.
  assert.equal((await remove(fourth.id)).status, 200);
  assert.equal(await pointer(second), null);
  assert.equal(await pointer(other), null);
  const { data } = await admin(env);
  assert.deepEqual(data.submissions.map(item => item.id).sort(), [second.id, other.id].sort());
  assert.equal(data.summary.count, 2);
  assert.equal(data.signals.superseded, 0);

  // Deleting a plan that replaced nothing changes no other row.
  assert.equal((await remove(other.id)).status, 200);
  assert.equal(await pointer(second), null);
  assert.equal((await remove(other.id)).status, 404);
});

test('the local migration runner applies each file once and upgrades an existing database', t => {
  const dir = mkdtempSync(join(tmpdir(), 'budget-migrations-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = readdirSync(new URL('../migrations/', import.meta.url)).filter(name => name.endsWith('.sql')).sort();
  const columns = db => db.prepare('PRAGMA table_info(submissions)').all().map(column => column.name);

  // A database made by the earlier runner: 0001 and 0002 applied, no tracking table.
  const legacyFile = join(dir, 'legacy.sqlite');
  const legacy = new DatabaseSync(legacyFile);
  for (const file of files.filter(name => name < '0003')) legacy.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  legacy.prepare('INSERT INTO submissions (id, submitted_at, catalog_version, reduction, snapshot) VALUES (?, ?, ?, ?, ?)').run('kept', '2026-01-01T00:00:00.000Z', 'v', 1, '{}');
  legacy.close();

  for (const file of [legacyFile, join(dir, 'fresh.sqlite')]) {
    for (let start = 0; start < 2; start++) {
      const db = localDatabase(file);
      db.close();
    }
    const check = new DatabaseSync(file);
    assert.deepEqual(check.prepare('SELECT name FROM local_migrations ORDER BY name').all().map(item => item.name), files);
    for (const column of ['network_hash', 'area', 'superseded_by']) assert.ok(columns(check).includes(column), column);
    if (file === legacyFile) assert.equal(check.prepare('SELECT COUNT(*) AS n FROM submissions WHERE id = ?').get('kept').n, 1);
    check.close();
  }
});
