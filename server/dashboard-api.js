import { ALL_COST_CENTERS, POTENTIAL_REVENUES, COST_CENTER_VERSION, costCenterPlan } from '../src/cost-centers.js';
import { SERVICES } from '../src/budget.js';
import { summarizeSubmissions } from '../src/dashboard-data.js';
import { dashboardDay, dashboardDayStart, shiftDay } from '../src/dashboard-time.js';
import { dashboardStore } from './dashboard-store.js';
import { hashPassword, publicUser, staffSession } from './staff-auth.js';
import { NETWORK_DAILY_LIMIT, SUBMISSION_AREAS, countryAllowed, submissionArea } from '../src/submission-safeguards.js';
import { botCheckState, networkHash, receiptCookie, receiptPlan, signingReady, verifyBotCheck } from './submission-guard.js';

// `code` lets the public page show a specific message for each kind of refusal.
const fail = (message, status = 400, code, headers) => { throw Object.assign(new Error(message), { status, code, headers }); };
const DAY = 24 * 60 * 60 * 1000;
const UNAVAILABLE = 'Plans cannot be saved right now. Please try again later.';
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
async function readBody(request) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) fail('Use a JSON request body.', 415);
  const reader = request.body?.getReader();
  let length = 0;
  const chunks = [];
  if (reader) while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 32768) { await reader.cancel(); fail('Request is too large.', 413); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!data || Array.isArray(data) || typeof data !== 'object') fail('Invalid JSON request.');
    return data;
  } catch { fail('Invalid JSON request.'); }
}
export function validateSubmission(data) {
  if (!uuid(data.id)) fail('A valid submission identifier is required.');
  if (data.costCenterVersion !== COST_CENTER_VERSION) fail('This budget catalog has changed. Reload the page before submitting.', 409);
  if (!Array.isArray(data.cuts) || data.cuts.length > ALL_COST_CENTERS.length) fail('Select valid service cuts.');
  const ids = data.cuts.map(cut => typeof cut === 'string' ? cut : cut?.id);
  if (new Set(ids).size !== ids.length || ids.some(id => !ALL_COST_CENTERS.some(cut => cut.id === id))) fail('The selected service cuts are invalid.');
  const revenueIds = data.revenues ?? [];
  if (!Array.isArray(revenueIds) || revenueIds.length > POTENTIAL_REVENUES.length || new Set(revenueIds).size !== revenueIds.length || revenueIds.some(id => !POTENTIAL_REVENUES.some(item => item.id === id))) fail('The selected potential revenues are invalid.');
  let plan;
  try { plan = costCenterPlan(ids, revenueIds, data.millageRate); }
  catch (error) { fail(error.message); }
  if (!plan.targetMet) fail('Your plan must meet the $5.2 million gap target.');
  // All names, costs, totals and timestamps are established on the server.
  return { id: data.id, submitted_at: new Date().toISOString(), catalog_version: COST_CENTER_VERSION, reduction: plan.reduction,
    snapshot: JSON.stringify({ illustrative: false, cuts: plan.items, revenues: plan.revenues, millageRate: plan.millageRate, revenue: plan.revenue, gapClosed: plan.gapClosed, budget: Object.fromEntries(SERVICES.map((service, i) => [service.id, plan.values[i]])) }) };
}
// Only the fields listed here leave the server: never the network hash itself.
function deserialize(row) {
  return { ...JSON.parse(row.snapshot), id: row.id, submittedAt: row.submitted_at, status: row.status, catalogVersion: row.catalog_version, reduction: row.reduction,
    area: SUBMISSION_AREAS.includes(row.area) ? row.area : 'unknown', networkPlans: row.network_hash == null ? null : Number(row.active_network_plans), supersededBy: row.superseded_by ?? null };
}
async function submitPlan(request, env) {
  if (!signingReady(env)) fail(UNAVAILABLE, 503, 'unavailable');
  const botCheck = botCheckState(env);
  if (botCheck === 'misconfigured') fail(UNAVAILABLE, 503, 'unavailable');
  if (!countryAllowed(request.cf)) fail('Plans cannot be submitted from your current location. If you use a VPN or proxy, turn it off and try again.', 403, 'location');
  const data = await readBody(request);
  const row = validateSubmission(data);
  const store = dashboardStore(env);
  if (botCheck === 'on') {
    const address = request.headers.get('CF-Connecting-IP');
    const verdict = await verifyBotCheck(data.turnstileToken, address && address !== 'local' ? address : undefined, env);
    if (verdict === 'unavailable') fail('We could not complete the security check right now. Please try again in a few minutes.', 503, 'unavailable');
    if (verdict !== 'passed') fail('We could not confirm that this plan was sent by a person. Please complete the security check and submit again.', 403, 'bot-check');
  }
  Object.assign(row, { network_hash: await networkHash(request, env), area: submissionArea(request.cf) });
  const now = Date.parse(row.submitted_at), since = new Date(now - DAY).toISOString();
  const { inserted, replaced } = await store.saveSubmission(row, { replaces: await receiptPlan(request, env), since, limit: NETWORK_DAILY_LIMIT });
  const saved = inserted ? row : await store.submission(row.id);
  if (!saved) {
    const oldest = await store.networkWindow(row.network_hash, since, NETWORK_DAILY_LIMIT);
    const wait = oldest ? Math.max(1, Math.ceil((Date.parse(oldest.submitted_at) + DAY - now) / 1000)) : 3600;
    fail('This network has already sent the most plans allowed in one day. Please try again later.', 429, 'rate-limited', { 'Retry-After': String(wait) });
  }
  if (saved.snapshot !== row.snapshot || saved.catalog_version !== row.catalog_version) fail('This submission identifier has already been used for another plan.', 409);
  // A retry of a plan that was already saved reports whether that first save replaced an earlier plan.
  const wasReplacement = inserted ? replaced : Boolean(await store.replacedBy(saved.id));
  return Response.json({ id: saved.id, submittedAt: saved.submitted_at, replaced: wasReplacement }, { status: 201, headers: { 'Set-Cookie': await receiptCookie(request, saved.id, env) } });
}
// Area and unique filters for the submissions list and summary; anything else is refused.
function submissionFilters(params) {
  const area = params.get('area') || 'all';
  const unique = params.get('unique') ?? '0';
  if (area !== 'all' && !SUBMISSION_AREAS.includes(area)) fail('Choose a valid area filter.');
  if (!['0', '1'].includes(unique)) fail('Choose a valid unique filter.');
  return { area, unique: unique === '1' };
}
function filterSubmissions(rows, { area, unique }) {
  const inArea = rows.filter(row => area === 'all' || (SUBMISSION_AREAS.includes(row.area) ? row.area : 'unknown') === area);
  if (!unique) return inArea;
  // Rows arrive newest first, so the first active row for each network is its most recent plan.
  const seen = new Set();
  return inArea.filter(row => {
    if (row.network_hash == null) return true;
    if (row.superseded_by != null || seen.has(row.network_hash)) return false;
    seen.add(row.network_hash);
    return true;
  });
}
function submissionSignals(rows) {
  const active = rows.filter(row => row.superseded_by == null);
  const areas = Object.fromEntries(SUBMISSION_AREAS.map(area => [area, 0]));
  for (const row of active) areas[SUBMISSION_AREAS.includes(row.area) ? row.area : 'unknown']++;
  return { areas, sharedNetwork: active.filter(row => row.network_hash != null && Number(row.active_network_plans) > 1).length, superseded: rows.length - active.length };
}
export function dateRange(params) {
  const from = params.get('from') || shiftDay(dashboardDay(), -29);
  const to = params.get('to') || dashboardDay();
  const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!valid(from) || !valid(to) || from > to) fail('Choose a valid start and end date.');
  if (Date.parse(to) - Date.parse(from) > 365 * 86400000) fail('Choose a date range of up to 366 days.');
  return { from, to, start: dashboardDayStart(from), end: dashboardDayStart(shiftDay(to, 1)) };
}
export async function handleDashboardRequest(request, env) {
  let response;
  try {
    const path = new URL(request.url).pathname.replace(/\/$/, '');
    const method = request.method;
    if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) fail('Method not allowed.', 405);
    if (method !== 'GET' && request.headers.get('Origin') !== new URL(request.url).origin) fail('Refresh the page and try again.', 403);
    if (path === '/api/submissions' && method === 'POST') {
      response = await submitPlan(request, env);
    } else if (path === '/api/submissions/config' && method === 'GET') {
      response = Response.json({ turnstileSiteKey: botCheckState(env) === 'on' ? env.TURNSTILE_SITE_KEY : null });
    } else if (path === '/api/feedback' && method === 'POST') {
      const data = await readBody(request);
      if (data.botcheck) fail('The feedback could not be accepted.');
      if (!uuid(data.id)) fail('A valid feedback identifier is required.');
      if (!['yes', 'somewhat', 'no'].includes(data.helpful)) fail('Choose a helpfulness rating.');
      if (typeof data.comment !== 'string' || data.comment.length > 500) fail('Use a comment of up to 500 characters.');
      const row = { id: data.id, helpful: data.helpful, comment: data.comment.trim(), submitted_at: new Date().toISOString() };
      const store = dashboardStore(env);
      await store.createFeedback(row);
      const saved = await store.feedbackById(row.id);
      if (saved.helpful !== row.helpful || saved.comment !== row.comment) fail('This feedback identifier has already been used.', 409);
      response = Response.json({ success: true, id: saved.id }, { status: 201 });
    } else {
      const user = await staffSession(request, env);
      if (!user) fail('Sign in with a staff account to open the dashboard.', 401);
      if (path === '/api/admin/session' && method === 'GET') {
        response = Response.json({ user: publicUser(user), storage: env.DASHBOARD_DB ? 'connected' : 'unavailable', safeguards: { botCheck: botCheckState(env) } });
      } else {
        const store = dashboardStore(env);
        if (method === 'DELETE' && /^\/api\/admin\/(?:submissions|feedback)\/[^/]+$/.test(path)) {
          if (user.role !== 'admin') fail('Administrator access is required.', 403);
          const id = path.split('/').at(-1);
          if (!uuid(id)) fail('A valid response identifier is required.');
          const feedback = path.startsWith('/api/admin/feedback/');
          if (!await (feedback ? store.feedbackById(id) : store.submission(id))) fail('Response not found.', 404);
          await (feedback ? store.deleteFeedback(id) : store.deleteSubmission(id));
          response = Response.json({ id, deleted: true });
        } else if (path === '/api/admin/settings') {
          if (user.role !== 'admin') fail('Administrator access is required.', 403);
          if (method === 'PATCH') {
            const data = await readBody(request);
            if (typeof data.comingSoon !== 'boolean') fail('Choose whether the coming-soon page is enabled.');
            await store.setSetting('coming_soon', String(data.comingSoon));
          } else if (method !== 'GET') fail('Method not allowed.', 405);
          response = Response.json({ comingSoon: (await store.setting('coming_soon'))?.value !== 'false' });
        } else if (path === '/api/admin/feedback' && method === 'GET') {
          const range = dateRange(new URL(request.url).searchParams);
          response = Response.json({ feedback: await store.feedback(range.start, range.end), range: { from: range.from, to: range.to } });
        } else if (path.startsWith('/api/admin/feedback/') && method === 'PATCH') {
          if (user.role !== 'admin') fail('Administrator access is required.', 403);
          const id = path.split('/').at(-1);
          const data = await readBody(request);
          if (!['new', 'reviewed'].includes(data.status)) fail('Invalid review status.');
          if (!await store.feedbackById(id)) fail('Feedback not found.', 404);
          await store.reviewFeedback(id, data.status);
          response = Response.json({ id, status: data.status });
        } else if (path === '/api/admin/submissions' && method === 'GET') {
          const params = new URL(request.url).searchParams;
          const range = dateRange(params);
          const filters = submissionFilters(params);
          const all = await store.submissions(range.start, range.end);
          const rows = filterSubmissions(all, filters);
          // Replaced plans stay readable in the list but never count in the summary.
          response = Response.json({ submissions: rows.map(deserialize), summary: summarizeSubmissions(rows.filter(row => row.superseded_by == null).map(deserialize)), signals: submissionSignals(all), range: { from: range.from, to: range.to }, filters });
        } else if (path.startsWith('/api/admin/submissions/') && method === 'PATCH') {
          if (user.role !== 'admin') fail('Administrator access is required.', 403);
          const id = path.split('/').at(-1);
          const data = await readBody(request);
          if (!['new', 'reviewed'].includes(data.status)) fail('Invalid review status.');
          if (!await store.submission(id)) fail('Submission not found.', 404);
          await store.review(id, data.status);
          response = Response.json({ id, status: data.status });
        } else if (path === '/api/admin/users' && method === 'GET') {
          if (user.role !== 'admin') fail('Administrator access is required.', 403);
          response = Response.json({ users: (await store.users()).map(publicUser) });
        } else if (path === '/api/admin/users' && method === 'POST') {
          if (user.role !== 'admin') fail('Administrator access is required.', 403);
          const data = await readBody(request);
          const name = typeof data.name === 'string' ? data.name.trim() : '';
          const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
          if (!name || name.length > 100 || email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter a name and a valid email address.');
          if (!['admin', 'viewer'].includes(data.role)) fail('Choose an administrator or viewer role.');
          if (typeof data.password !== 'string' || data.password.length < 12 || data.password.length > 256) fail('Use a password between 12 and 256 characters.');
          if (email === env.ADMIN_EMAIL?.toLowerCase() || email === (env.REVIEWER_USERNAME || 'reviewer').toLowerCase() || await store.userByEmail(email)) fail('An account already uses this email.', 409);
          const created = { id: crypto.randomUUID(), name, email, role: data.role, active: 1, password_hash: await hashPassword(data.password), created_at: new Date().toISOString() };
          try { await store.createUser(created); } catch (error) { if (/unique/i.test(error.message)) fail('An account already uses this email.', 409); throw error; }
          response = Response.json({ user: publicUser(created) }, { status: 201 });
        } else if (path.startsWith('/api/admin/users/') && method === 'PATCH') {
          if (user.role !== 'admin') fail('Administrator access is required.', 403);
          const id = path.split('/').at(-1);
          if (id === user.id || id === 'bootstrap') fail('You cannot change your own access here.');
          const target = await store.user(id);
          if (!target) fail('User not found.', 404);
          const data = await readBody(request);
          if (data.role !== undefined) {
            if (!['admin', 'viewer'].includes(data.role)) fail('Invalid role.');
            target.role = data.role;
          }
          if (data.active !== undefined) {
            if (typeof data.active !== 'boolean') fail('Invalid account status.');
            target.active = Number(data.active);
          }
          if (data.password !== undefined) {
            if (typeof data.password !== 'string' || data.password.length < 12 || data.password.length > 256) fail('Use a password between 12 and 256 characters.');
            target.password_hash = await hashPassword(data.password);
          }
          await store.updateUser(target);
          response = Response.json({ user: publicUser(target) });
        } else fail('Not found.', 404);
      }
    }
  } catch (error) {
    response = Response.json({ error: error.status ? error.message : 'The request could not be completed. Please try again.', ...(error.status && error.code ? { code: error.code } : {}) }, { status: error.status || 500, headers: error.status ? error.headers : undefined });
  }
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  return response;
}
