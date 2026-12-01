import './dashboard.css';
import { SERVICES } from './budget.js';
import { submissionsCSV, csvCell, AREA_FILTERS, areaLabel, describeFilters, filtersActive, submissionQuery, filterPlanRows } from './dashboard-data.js';
import { dashboardDate as date, dashboardDay, shiftDay, dashboardTimestamp, DASHBOARD_TIME_ZONE } from './dashboard-time.js';

const $ = selector => document.querySelector(selector);
const icons = {
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="8" cy="7" r="3"/><circle cx="16" cy="17" r="3"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  inbox: '<path d="M4 4h16l2 12v4H2v-4L4 4Z"/><path d="M2 15h6l2 3h4l2-3h6M8 8h8m-8 3h8"/>',
  chart: '<path d="M4 3v17h17M8 15v-4m5 4V7m5 8V3"/>',
  users: '<circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3m0-17a3 3 0 0 1 0 6m3 4a5 5 0 0 1 3 5v2"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18"/>',
  refresh: '<path d="M20 10a8 8 0 0 0-14-5L3 8m0-6v6h6m-5 6a8 8 0 0 0 14 5l3-3m0 6v-6h-6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  logout: '<path d="M9 4H4v16h5m4-12 4 4-4 4m-5-4h13"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  check: '<path d="m5 12 4 4L19 6"/><circle cx="12" cy="12" r="10"/>',
  dollar: '<path d="M12 2v20m5-15c0-4-10-4-10 1s10 3 10 8-10 5-10 1"/>',
  insight: '<path d="M9 18h6m-6 3h6M8 14a7 7 0 1 1 8 0l-1 2H9l-1-2Z"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8L3 5Z"/>',
  alert: '<path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v4m0 3v.5"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.chart}</svg>`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const money = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
const compactMoney = value => value >= 1e6 ? `$${(value / 1e6).toFixed(2)}M` : value >= 1000 ? `$${Math.round(value / 1000)}K` : money(value);
const planCount = value => `${number(value)} ${value === 1 ? 'plan' : 'plans'}`;
const number = value => new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value);
const statusBadge = status => `<span class="badge ${status === 'reviewed' ? 'reviewed' : 'new'}">${status === 'reviewed' ? 'Reviewed' : 'New'}</span>`;
// Safeguard indicators carry their meaning in text, not only in color.
const signalBadges = row => `${row.supersededBy ? ' <span class="badge replaced">Replaced</span>' : ''}${row.networkPlans > 1 ? ` <span class="badge signal">Shared network: ${number(row.networkPlans)} plans</span>` : ''}`;
const networkText = row => row.networkPlans == null ? 'Network not recorded' : `Plans from this network (all dates, not replaced): ${number(row.networkPlans)}${row.networkPlans > 1 ? ', a shared network' : ''}`;
// `area` and `unique` are the controls; `filters` is what the API applied to the data on screen.
const state = { user: null, rows: [], summary: null, signals: null, filters: { area: 'all', unique: false }, area: 'all', unique: false, users: [], feedback: [], feedbackSearch: '', feedbackStatus: 'all', feedbackPage: 1, settings: null, range: null, view: 'overview', search: '', status: 'all', sort: 'recent', page: 1, editing: null, deleting: null, pdfBusy: false, request: 0 };
const activeRows = () => state.rows.filter(row => !row.supersededBy);
const views = {
  overview: ['Overview', 'Community overview', 'See how people are shaping their DeLand budget.'],
  submissions: ['Submissions', 'Every plan, in one place', 'Explore the choices behind each community budget submission.'],
  reports: ['Reports & insights', 'From responses to perspective', 'Understand the trade-offs people are making across City services.'],
  feedback: ['Feedback', 'What people are saying', 'Review helpfulness ratings and comments about the site.'],
  settings: ['Site settings', 'Site availability', 'Choose what visitors see when they open the site.'],
  users: ['Manage users', 'Your team, connected', 'Manage who can explore submissions and administer this workspace.'],
};
function notice(message = '') { $('#notice').textContent = message; $('#notice').hidden = !message; }
async function api(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', ...options, headers: { 'Content-Type': 'application/json', ...options.headers }, signal: AbortSignal.timeout(20000) });
  const data = await response.json();
  if (response.status === 401) { location.assign('/login?next=%2Fadmin%2F&staff=1'); throw new Error('Your session has ended. Please sign in again.'); }
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}
function hydrateIcons(root = document) { root.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); }); }
function empty(title, description, link = false) { return `<div class="empty-state"><div class="empty-symbol">${icon('inbox')}</div><h3>${title}</h3><p>${description}</p>${link ? '<a class="button secondary small" href="/" target="_blank" rel="noopener noreferrer">View site ↗</a>' : ''}</div>`; }
function filterStatus() {
  if (!filtersActive(state.filters)) return '';
  return `<div class="filter-status" role="note">${icon('filter')}<p><strong>Filtered view.</strong> ${esc(describeFilters(state.filters))} Every count, chart and export on this page uses these filters.</p></div>`;
}
function signals() {
  const g = state.signals;
  if (!g) return '';
  const item = (label, value) => `<div><dt>${esc(label)}</dt><dd>${number(value)}</dd></div>`;
  return `<section class="panel signals-panel" aria-labelledby="signals-title"><div class="panel-header"><div><h2 id="signals-title">Submission signals</h2><p>Every plan in this reporting period, before the location and network filters</p></div></div><div class="panel-body"><div class="signal-groups"><div><h3>Plans by location</h3><dl class="signal-list">${AREA_FILTERS.filter(area => area !== 'all').map(area => item(areaLabel(area), g.areas[area] ?? 0)).join('')}</dl></div><div><h3>Repeat activity</h3><dl class="signal-list">${item('Share a network with another plan', g.sharedNetwork)}${item('Replaced by a newer plan from the same browser', g.superseded)}</dl></div></div><p class="chart-foot">Locations are approximate and come from network addresses, and a shared network can be a household, campus or phone carrier, so these are signals for interpretation, not proof. Location counts leave out replaced plans; plans saved before these safeguards were added count as location unknown.</p></div></section>`;
}
function metric(label, value, note, symbol) { return `<article class="metric"><div class="metric-top">${label}<span class="metric-icon">${icon(symbol)}</span></div><div class="metric-value">${value}</div><div class="metric-note">${note}</div></article>`; }
function metrics() {
  const s = state.summary;
  return `<section class="metrics" aria-label="Key metrics">${metric('Budget submissions', number(s.count), 'Plans received in this period', 'inbox')}${metric('Average gap closed', s.count ? compactMoney(s.averageGapClosed) : '—', 'Cuts + revenue · $5.2M target', 'dollar')}${metric('Average cuts selected', s.count ? number(s.averageCuts) : '—', 'Service choices per plan', 'chart')}${metric('Reviewed submissions', number(s.reviewed), `<span class="accent">${number(s.count - s.reviewed)} awaiting review</span>`, 'check')}</section>`;
}
function trend() {
  const days = new Map(state.summary.days.map(day => [day.date, day.count]));
  const start = Date.parse(state.range.from), end = Date.parse(state.range.to);
  const group = end - start > 60 * 86400000 ? 7 : 1;
  const buckets = [];
  for (let t = start; t <= end; t += group * 86400000) {
    let count = 0;
    for (let d = 0; d < group && t + d * 86400000 <= end; d++) count += days.get(new Date(t + d * 86400000).toISOString().slice(0, 10)) || 0;
    buckets.push({ date: new Date(t).toISOString().slice(0, 10), count });
  }
  const max = Math.max(1, ...buckets.map(bucket => bucket.count));
  return `<section class="panel"><div class="panel-header"><div><h2>Submission activity</h2><p>${group === 7 ? 'Weekly groups starting on the first date' : 'Daily participation'} · Eastern Time</p></div><span class="legend">Submissions</span></div><div class="panel-body">${state.summary.count ? `<div class="trend" role="group" aria-label="Submission counts by ${group === 7 ? 'week' : 'day'}">${buckets.map(bucket => `<div class="trend-column" tabindex="0" aria-label="${date(bucket.date)}${group === 7 ? ', week starting' : ''}: ${bucket.count} submissions"><div class="trend-bar" style="height:${bucket.count / max * 95}%;${bucket.count ? '' : 'background:transparent'}"></div><span class="trend-tip">${date(bucket.date)} · ${bucket.count}</span></div>`).join('')}</div><div class="chart-axis"><span>${date(state.range.from)}</span><span>${number(max)} at peak</span><span>${date(state.range.to)}</span></div><p class="chart-foot">${planCount(state.summary.count)} submitted across this reporting period.</p>` : state.rows.length ? empty('No plans to chart', 'Every plan in this view has been replaced by a newer plan from the same browser.') : empty('Your community story starts here', 'New budget submissions will appear in this chart. No submissions in the selected period.')}</div></section>`;
}
function departmentChart() {
  const s = state.summary;
  return `<section class="panel"><div class="panel-header"><div><h2>Where people make reductions</h2><p>Average cut as a share of each department’s budget</p></div></div><div class="panel-body">${s.departments.map(dept => `<div class="dept-row"><span class="dept-name">${esc(dept.name)}</span><div class="bar-track" aria-hidden="true"><div class="bar-fill" style="width:${dept.percent}%"></div></div><span class="dept-value">${s.count ? `${number(dept.percent)}%` : '—'}</span></div>`).join('')}<p class="chart-foot">Includes plans with no cuts to a department.</p></div></section>`;
}
function insight() {
  const s = state.summary;
  const largest = [...s.departments].sort((a, b) => b.percent - a.percent)[0];
  return `<div class="insight-banner">${icon('insight')}<p>${s.count ? `<strong>${esc(largest.name)} has the largest average proportional reduction (${number(largest.percent)}%).</strong> This reflects ${planCount(s.count)} submitted in this period, not a representative survey of residents.` : '<strong>A place to listen before you plan.</strong> As submissions arrive, this workspace will show the service trade-offs people select.'}</p></div>`;
}
function table(rows) {
  if (!rows.length) {
    if (state.rows.length) return empty('No matching submissions', 'Try another search, status, location filter, or date range.');
    if (filtersActive(state.filters)) return empty('No plans match these filters', 'Choose another location, turn off One plan per network, or try another date range.');
    return empty('No submissions yet', 'Completed budget plans will appear here after they are submitted.', true);
  }
  return `<div class="table-wrap"><table><thead><tr><th scope="col">Submission</th><th scope="col">Received · Eastern Time</th><th scope="col">Location</th><th scope="col">Gap closed</th><th scope="col">Cuts</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows.map(row => `<tr><td><button class="row-open table-id" data-detail="${row.id}" aria-label="View submission ${row.id}">#${row.id.slice(0, 8).toUpperCase()}</button></td><td class="table-date">${date(row.submittedAt, { year: 'numeric' })}<br /><small>${date(row.submittedAt, { hour: '2-digit', minute: '2-digit' }).split(', ').at(-1)}</small></td><td>${esc(areaLabel(row.area))}</td><td>${compactMoney(row.gapClosed ?? row.reduction)}</td><td>${row.cuts.length}</td><td>${statusBadge(row.status)}${signalBadges(row)}</td><td><button class="row-open" data-detail="${row.id}" aria-label="Open submission ${row.id}">View <span aria-hidden="true">↗</span></button>${state.user.role === 'admin' ? ` <button class="row-open danger-text" data-delete-kind="submissions" data-delete-id="${row.id}">Delete</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}
function overview() {
  const active = activeRows();
  return `${filterStatus()}${metrics()}<div class="chart-grid">${trend()}${departmentChart()}</div>${signals()}${insight()}<section class="panel table-panel"><div class="panel-header"><div><h2>Recent submissions</h2><p>A closer look at the latest community priorities</p></div><a class="subtle-link" href="#submissions">View all submissions →</a></div>${table(active.slice(0, 5))}<div class="table-footer"><span>Showing ${Math.min(5, active.length)} of ${number(active.length)} submissions</span><span>Selected reporting period${filtersActive(state.filters) ? ' and filters' : ''}</span></div></section>`;
}
// Replaced plans stay hidden unless the status filter is set to Replaced.
const filteredRows = () => filterPlanRows(state.rows, state);
function submissionResults() {
  const rows = filteredRows();
  const pages = Math.max(1, Math.ceil(rows.length / 10));
  state.page = Math.min(state.page, pages);
  const start = (state.page - 1) * 10;
  return `${table(rows.slice(start, start + 10))}<div class="table-footer"><span>${rows.length ? `${start + 1}–${Math.min(start + 10, rows.length)} of ${number(rows.length)}` : '0'} ${state.status === 'replaced' ? (rows.length === 1 ? 'replaced plan' : 'replaced plans') : 'submissions'}</span><div class="pagination"><button class="icon-button" data-page="-1" aria-label="Previous page" ${state.page === 1 ? 'disabled' : ''}>←</button><span>${state.page} / ${pages}</span><button class="icon-button" data-page="1" aria-label="Next page" ${state.page >= pages ? 'disabled' : ''}>→</button></div></div>`;
}
function submissions() {
  return `${filterStatus()}<section class="panel"><div class="table-filters"><label class="search-field">${icon('search')}<span class="sr-only">Search submissions</span><input id="submission-search" placeholder="Search by ID, service, or revenue option…" value="${esc(state.search)}" /></label><label class="sr-only" for="status-filter">Review status</label><select id="status-filter"><option value="all">All statuses</option><option value="new" ${state.status === 'new' ? 'selected' : ''}>New</option><option value="reviewed" ${state.status === 'reviewed' ? 'selected' : ''}>Reviewed</option><option value="replaced" ${state.status === 'replaced' ? 'selected' : ''}>Replaced</option></select><label class="sr-only" for="sort-filter">Sort submissions</label><select id="sort-filter"><option value="recent">Newest first</option><option value="oldest" ${state.sort === 'oldest' ? 'selected' : ''}>Oldest first</option><option value="reduction" ${state.sort === 'reduction' ? 'selected' : ''}>Largest gap closed</option></select></div><div id="submission-results">${submissionResults()}</div></section><div class="methodology"><h3>About these submissions</h3><p>The budget exercise does not ask for names, contact details, or property searches. Each plan saved since the submission safeguards were added also keeps an approximate location category and a network code (never the address), which the Location and Shared network labels come from. Plans saved earlier show Location unknown and have no network information.</p><p>A person can still submit more than one plan; totals measure submissions, not unique residents. When a browser sends a new plan, the earlier one is kept as a record and marked Replaced. Replaced plans are not counted and are hidden from this list unless you choose Replaced in the status filter.</p></div>`;
}
function reports() {
  const s = state.summary;
  return `<div class="report-stack">${filterStatus()}${metrics()}${insight()}<section class="panel revenue-report"><div class="panel-header"><div><h2>Potential revenue choices</h2><p>Options selected to add funding back to the budget</p></div><div class="revenue-average"><span>Average revenue added</span><strong>${money(s.averageRevenue)}</strong></div></div><div class="panel-body revenue-options">${s.revenues.map(item => `<article class="revenue-option"><div class="revenue-option-icon">${icon('dollar')}</div><div class="rank-content"><h3>${esc(item.name)}</h3><p>${money(item.amount)} estimated annually</p></div><span class="revenue-count">${planCount(item.count)}</span></article>`).join('') || '<p class="muted">No revenue options selected in this period.</p>'}</div></section><div class="report-grid"><section class="panel"><div class="panel-header"><div><h2>Most selected service cuts</h2><p>Share of all submissions in the reporting period</p></div></div><div class="panel-body">${s.cuts.length ? s.cuts.slice(0, 8).map((cut, i) => `<div class="rank-row"><span class="rank-number">${i + 1}</span><div class="rank-content"><strong>${esc(cut.name)}</strong><small>${esc(cut.serviceName)} · ${money(cut.savings)}${s.catalogVersions.length > 1 ? ` · ${esc(cut.catalogVersion)}` : ''}</small></div><div class="rank-value">${number(cut.count / s.count * 100)}%<small>${planCount(cut.count)}</small></div></div>`).join('') : empty('Patterns will appear here', 'This report ranks the service cuts selected in submitted plans.')}</div></section><div>${departmentChart()}<div class="methodology"><h3>Reading the report</h3><p>The median reduction is <strong>${s.count ? compactMoney(s.medianReduction) : '—'}</strong> per plan. Department averages include every submission, including plans that retain all funding in that department.</p><p>The chart compares proportional cuts, so departments with different budgets can be compared fairly. It does not predict actual service outcomes.</p></div></div></div><section class="panel table-panel"><div class="panel-header"><div><h2>The bigger budget picture</h2><p>Proposed funding compared with the average submitted plan</p></div><span class="badge neutral">Annual dollars</span></div><div class="table-wrap"><table class="report-table"><thead><tr><th>Department</th><th>Proposed budget</th><th>Average cut</th><th>Average retained</th><th>Plans with cuts</th></tr></thead><tbody>${s.departments.map(dept => `<tr><td>${esc(dept.name)}</td><td>${money(dept.proposed)}</td><td>${s.count ? money(dept.average) : '—'}</td><td>${s.count ? money(dept.proposed - dept.average) : '—'}</td><td>${s.count ? `${number(dept.selections)} / ${number(s.count)}` : '—'}</td></tr>`).join('')}</tbody></table></div></section><div class="methodology"><h3>Scope &amp; methodology</h3><p>${number(s.count)} submissions · ${date(state.range.from, { year: 'numeric' })}–${date(state.range.to, { year: 'numeric' })} (Eastern Time). ${esc(describeFilters(state.filters))} Every accepted plan meets the $5.2M target. Counts are plans, not unique people, and are not representative polling. Plans replaced by a newer plan from the same browser are not counted. Review status is a staff workflow and does not endorse a plan.</p><p>Current amounts use FY 26/27 Cost Center - Everything figures. Potential revenues are estimates. Older catalogs may contain illustrative amounts. Catalog versions: ${s.catalogVersions.map(esc).join(', ') || 'No submissions'}. Reports use saved submission snapshots. Feedback is shown in its own section.</p></div></div>`;
}
function users() {
  return `<div class="user-intro"><p>${state.users.length} staff account${state.users.length === 1 ? '' : 's'}<br /><small>Administrators manage users. Viewers have read-only access.</small></p><button class="button" id="add-user">${icon('plus')} Add user</button></div><section class="panel"><div class="table-wrap"><table><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Added</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${state.users.map(user => `<tr><td><div class="user-cell"><span class="avatar">${esc(user.name.split(/\s+/).map(word => word[0]).slice(0, 2).join('').toUpperCase())}</span><div><strong>${esc(user.name)}${user.id === state.user.id ? ' (you)' : ''}</strong><small>${esc(user.email)}</small></div></div></td><td><span class="badge ${user.role === 'admin' ? 'admin' : 'neutral'}">${user.role === 'admin' ? 'Administrator' : 'Viewer'}</span></td><td><span class="badge ${user.active ? 'reviewed' : 'neutral'}">${user.active ? 'Active' : 'Disabled'}</span></td><td class="table-date">${date(user.createdAt, { year: 'numeric' })}</td><td>${user.id !== state.user.id ? `<button class="row-open" data-edit-user="${user.id}">Manage</button>` : '—'}</td></tr>`).join('')}</tbody></table></div>${!state.users.length ? empty('Bring your team into the picture', 'Add staff accounts so colleagues can review submissions and explore reports.') : ''}</section><div class="methodology"><h3>Staff access</h3><p>Disabling an account, changing its role, or resetting its password ends its existing sessions. Creating a user does not send an email invitation.</p></div>`;
}
const ratingLabel = rating => ({ yes: 'Yes', somewhat: 'Somewhat', no: 'No' })[rating];
function filteredFeedback() {
  const search = state.feedbackSearch.trim().toLowerCase();
  return state.feedback.filter(row => (state.feedbackStatus === 'all' || row.status === state.feedbackStatus) && (!search || `${row.id} ${row.comment} ${ratingLabel(row.helpful)}`.toLowerCase().includes(search)));
}
function feedbackResults() {
  const rows = filteredFeedback(), pages = Math.max(1, Math.ceil(rows.length / 10));
  state.feedbackPage = Math.min(state.feedbackPage, pages);
  const start = (state.feedbackPage - 1) * 10;
  return `${rows.length ? `<div class="feedback-list">${rows.slice(start, start + 10).map(row => `<article class="feedback-entry"><header class="feedback-meta"><span class="feedback-rating ${esc(row.helpful)}">${icon(row.helpful === 'yes' ? 'check' : row.helpful === 'no' ? 'close' : 'insight')}<strong>Helpful: ${ratingLabel(row.helpful)}</strong></span>${statusBadge(row.status)}<time datetime="${esc(row.submitted_at)}">${date(row.submitted_at, { year: 'numeric', hour: '2-digit', minute: '2-digit' })} Eastern Time</time></header><p class="feedback-text">${row.comment ? esc(row.comment) : '<span class="muted">No comment provided.</span>'}</p><footer class="feedback-footer"><span class="feedback-id">Response #${row.id.slice(0, 8).toUpperCase()}</span>${state.user.role === 'admin' ? `<div class="feedback-actions"><button class="button secondary small" data-review-feedback="${row.id}" data-status="${row.status === 'new' ? 'reviewed' : 'new'}">${icon(row.status === 'new' ? 'check' : 'refresh')}Mark as ${row.status === 'new' ? 'reviewed' : 'new'}</button><button class="button secondary small danger-text" data-delete-kind="feedback" data-delete-id="${row.id}">Delete</button></div>` : ''}</footer></article>`).join('')}</div>` : empty('No feedback found', 'Feedback will appear here after visitors send a response. Try another date range or filter.')}<div class="table-footer"><span>${rows.length ? `${start + 1}–${Math.min(start + 10, rows.length)} of ${rows.length}` : '0'} ${rows.length === 1 ? 'response' : 'responses'}</span><div class="pagination"><button class="icon-button" data-feedback-page="-1" aria-label="Previous feedback page" ${state.feedbackPage === 1 ? 'disabled' : ''}>←</button><span>${state.feedbackPage} / ${pages}</span><button class="icon-button" data-feedback-page="1" aria-label="Next feedback page" ${state.feedbackPage === pages ? 'disabled' : ''}>→</button></div></div>`;
}
function feedback() {
  const awaiting = state.feedback.filter(row => row.status === 'new').length;
  return `<section class="metrics" aria-label="Feedback summary">${metric('Feedback responses', state.feedback.length, 'Responses in this period', 'inbox')}${['yes', 'somewhat', 'no'].map(rating => metric(ratingLabel(rating), state.feedback.filter(row => row.helpful === rating).length, 'Was this information helpful?', rating === 'yes' ? 'check' : rating === 'no' ? 'close' : 'insight')).join('')}</section><section class="panel feedback-panel"><div class="panel-header"><div><h2>Community feedback</h2><p>Ratings and comments from visitors</p></div><span class="badge ${awaiting ? 'new' : 'reviewed'}">${number(awaiting)} awaiting review</span></div><div class="table-filters"><label class="search-field">${icon('search')}<span class="sr-only">Search feedback</span><input id="feedback-search" placeholder="Search comments, ratings, or IDs…" value="${esc(state.feedbackSearch)}" /></label><label class="sr-only" for="feedback-status">Review status</label><select id="feedback-status"><option value="all">All statuses</option><option value="new" ${state.feedbackStatus === 'new' ? 'selected' : ''}>New</option><option value="reviewed" ${state.feedbackStatus === 'reviewed' ? 'selected' : ''}>Reviewed</option></select></div><div id="feedback-results">${feedbackResults()}</div></section>`;
}
function settings() {
  if (!state.settings) return empty('Settings are unavailable', 'Reload this page to try again.');
  return `<section class="panel settings-panel"><div class="panel-header"><div><h2>Coming-soon page</h2><p>Current visitor experience: <strong>${state.settings.comingSoon ? 'Coming soon' : 'Site open'}</strong></p></div><span class="badge ${state.settings.comingSoon ? 'new' : 'reviewed'}">${state.settings.comingSoon ? 'Enabled' : 'Disabled'}</span></div><form id="site-settings-form" class="panel-body"><label class="setting-switch"><input type="checkbox" role="switch" id="coming-soon-toggle" ${state.settings.comingSoon ? 'checked' : ''} /><span>Show the coming-soon page</span></label><p class="muted">When enabled, visitors see the coming-soon page and staff can preview the site after signing in. When disabled, anyone can view the site and submit plans or feedback. The staff dashboard always requires sign-in.</p><button class="button" id="save-settings" type="submit">Save setting</button></form></section>`;
}
function render() {
  if (!state.user) return;
  const view = views[state.view];
  $('#breadcrumb').textContent = view[0]; $('#page-title').textContent = view[1]; $('#page-description').textContent = view[2];
  document.title = `${view[0]} | City of DeLand`;
  document.querySelectorAll('[data-view]').forEach(link => { if (link.dataset.view === state.view) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
  $('#date-toolbar').hidden = ['users', 'settings'].includes(state.view); $('#export-button').hidden = ['users', 'settings'].includes(state.view);
  // Feedback has no location or network, so the plan filters do not apply there.
  $('#plan-filters').hidden = state.view === 'feedback';
  $('#pdf-button').hidden = state.view !== 'reports'; $('#pdf-button').disabled = !state.summary || state.pdfBusy;
  $('#export-button').disabled = !(state.view === 'feedback' ? state.feedback.length : state.rows.length);
  $('#content').innerHTML = state.view === 'users' ? users() : state.view === 'settings' ? settings() : !state.summary ? empty('Data is unavailable', 'Check the message above, then refresh to try again.') : ({ overview, submissions, reports, feedback })[state.view]();
  $('#content').hidden = false; $('#loading').hidden = true;
  $('#nav-count').textContent = state.summary ? number(state.summary.count) : '';
  $('#nav-count').title = state.summary ? `${planCount(state.summary.count)} counted in this period${filtersActive(state.filters) ? ' with the current filters' : ''}; replaced plans are not counted` : '';
}
async function loadData() {
  const revision = ++state.request;
  $('#refresh-button').disabled = true; $('#export-button').disabled = true; $('#pdf-button').disabled = true;
  $('#content').setAttribute('aria-busy', 'true');
  notice();
  try {
    const params = new URLSearchParams({ from: $('#date-from').value, to: $('#date-to').value });
    const query = submissionQuery({ from: params.get('from'), to: params.get('to'), area: state.area, unique: state.unique });
    const [data, feedbackData] = await Promise.all([api(`/api/admin/submissions?${query}`), api(`/api/admin/feedback?${params}`)]);
    if (revision !== state.request) return;
    state.feedback = feedbackData.feedback; state.feedbackPage = 1; state.rows = data.submissions; state.summary = data.summary; state.signals = data.signals ?? null; state.filters = data.filters ?? { area: 'all', unique: false }; state.range = data.range; state.page = 1;
    $('#range-label').textContent = `${date(data.range.from, { year: 'numeric' })} – ${date(data.range.to, { year: 'numeric' })} · Eastern Time`;
    $('#updated-label').textContent = `Updated ${new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: DASHBOARD_TIME_ZONE })} · Dates in Eastern Time`;
  } catch (error) {
    if (revision !== state.request) return;
    state.feedback = []; state.rows = []; state.summary = null; state.signals = null; state.range = null;
    $('#range-label').textContent = ''; notice(error.message);
  } finally {
    if (revision === state.request) { $('#refresh-button').disabled = false; $('#content').removeAttribute('aria-busy'); render(); }
  }
}
async function navigate() {
  const next = location.hash.slice(1);
  state.view = Object.hasOwn(views, next) && (!['users', 'settings'].includes(next) || state.user?.role === 'admin') ? next : 'overview';
  if (state.summary) notice();
  if (state.view === 'users') {
    try { const data = await api('/api/admin/users'); state.users = data.users; }
    catch (error) { notice(error.message); }
  }
  if (state.view === 'settings') {
    state.settings = null;
    try { state.settings = await api('/api/admin/settings'); } catch (error) { notice(error.message); }
  }
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}
function setPeriod(days) {
  $('#date-to').value = dashboardDay();
  $('#date-from').value = shiftDay($('#date-to').value, 1 - days);
}
function openDetail(id) {
  const row = state.rows.find(row => row.id === id);
  if (!row) return;
  $('#detail-title').textContent = `Plan #${row.id.slice(0, 8).toUpperCase()}`;
  const planLink = planId => state.rows.some(item => item.id === planId) ? `<button class="row-open table-id" data-detail="${esc(planId)}" aria-label="Open plan ${esc(planId)}">#${esc(planId.slice(0, 8).toUpperCase())}</button>` : `<strong>#${esc(planId.slice(0, 8).toUpperCase())}</strong>`;
  const replaces = state.rows.filter(item => item.supersededBy === row.id);
  const replacedNote = row.supersededBy ? `<div class="detail-replaced" role="note"><strong>Replaced.</strong> A newer plan from the same browser replaced this one. It is kept as a record but is not counted in totals or reports.<br />Replaced by ${planLink(row.supersededBy)} <small class="detail-id">${esc(row.supersededBy)}</small></div>` : '';
  const replacesNote = replaces.length ? `<p class="detail-meta">This plan replaced ${replaces.map(item => planLink(item.id)).join(', ')} from the same browser.</p>` : '';
  $('#detail-content').innerHTML = `<div class="detail-meta">${date(row.submittedAt, { year: 'numeric', hour: '2-digit', minute: '2-digit' })} Eastern Time · ${statusBadge(row.status)}${signalBadges(row)}<br />Catalog ${esc(row.catalogVersion)} · ${row.illustrative ? 'Illustrative service cuts' : 'Service cuts'}<br />Location: ${esc(areaLabel(row.area))} (approximate) · ${esc(networkText(row))}<br /><small class="detail-id">Plan ID ${esc(row.id)}</small></div>${replacedNote}${replacesNote}<div class="detail-summary"><div><small>Annual gap closed</small><strong>${money(row.gapClosed ?? row.reduction)}</strong></div><div><small>Services selected for cuts</small><strong>${row.cuts.length}</strong></div></div>${SERVICES.map(service => {
    const cuts = row.cuts.filter(cut => cut.serviceId === service.id);
    return `<h3 class="detail-group">${esc(service.name)} · ${money(row.budget[service.id] * 1e6)} retained</h3>${cuts.length ? cuts.map(cut => `<div class="detail-cut"><span class="cut-price">${money(cut.savings)}</span><strong>${esc(cut.name)}</strong><p>${esc(cut.impact)}</p></div>`).join('') : '<p class="muted">No cuts selected.</p>'}`;
  }).join('')}<h3 class="detail-group">Potential revenue · ${money(row.revenue || 0)}</h3>${(row.revenues || []).map(item => `<div class="detail-cut"><span class="cut-price">+${money(item.amount)}</span><strong>${esc(item.name)}</strong><p>${esc(item.description)} ${esc(item.assumption)}</p></div>`).join('') || '<p class="muted">No revenue selected.</p>'}<p id="detail-error" class="form-error" role="alert" hidden></p><div class="detail-actions"><p>Reviewing marks this plan as read.</p>${state.user.role === 'admin' ? `<button class="button" id="review-submission" data-id="${id}" data-status="${row.status === 'new' ? 'reviewed' : 'new'}">${row.status === 'new' ? 'Mark as reviewed' : 'Mark as new'}</button><button class="button secondary danger-text" data-delete-kind="submissions" data-delete-id="${id}">Delete submission</button>` : '<span class="badge neutral">Read-only access</span>'}</div>`;
  if (!$('#detail-dialog').open) $('#detail-dialog').showModal();
}
function openUser(id = null) {
  const user = state.users.find(user => user.id === id);
  state.editing = user || null;
  const form = $('#user-form'); form.reset();
  $('#user-title').textContent = user ? 'Manage user' : 'Add a user';
  $('#user-description').textContent = user ? `${user.name} · ${user.email}` : 'Give a colleague access to community submissions and reports.';
  ['name', 'email'].forEach(key => { form.elements[key].closest('label').hidden = Boolean(user); form.elements[key].required = !user; form.elements[key].value = user?.[key] || ''; });
  form.elements.role.value = user?.role || 'viewer'; form.elements.active.value = String(user?.active ?? true);
  $('#active-label').hidden = !user;
  form.elements.password.required = !user;
  $('#password-label').textContent = user ? 'Reset password (optional)' : 'Password';
  $('#password-help').textContent = user ? 'Leave blank to keep the current password. Access changes end existing sessions.' : 'At least 12 characters. Share credentials with your colleague securely. No email is sent.';
  $('#save-user').textContent = user ? 'Save changes' : 'Create user'; $('#user-error').hidden = true;
  $('#user-dialog').showModal();
}
function openDelete(kind, id) {
  if (state.user.role !== 'admin' || !['submissions', 'feedback'].includes(kind)) return;
  const row = (kind === 'feedback' ? state.feedback : state.rows).find(row => row.id === id);
  if (!row) return;
  state.deleting = { kind, id };
  $('#delete-title').textContent = kind === 'feedback' ? 'Delete feedback?' : 'Delete submission?';
  // Deleting a counted plan brings the plan it replaced back into the counts; say so before it happens.
  const restored = kind === 'submissions' && !row.supersededBy ? state.rows.filter(item => item.supersededBy === id) : [];
  const restoredNote = restored.length ? ` The plan it replaced (${restored.map(item => `#${item.id.slice(0, 8).toUpperCase()}`).join(', ')}) will be counted again. Delete that plan too if it should not count.` : '';
  $('#delete-description').textContent = `Delete ${kind === 'feedback' ? 'feedback' : 'submission'} #${id.slice(0, 8).toUpperCase()}, received ${date(row.submittedAt || row.submitted_at, { year: 'numeric', hour: '2-digit', minute: '2-digit' })} Eastern Time?${restoredNote}`;
  $('#delete-error').hidden = true; $('#confirm-delete').disabled = false;
  $('#delete-dialog').showModal();
}
async function downloadPDF() {
  if (!state.summary || !state.range || state.pdfBusy) return;
  const snapshot = { summary: state.summary, range: state.range, filters: state.filters };
  state.pdfBusy = true; $('#pdf-button').disabled = true;
  notice('Preparing your PDF report…');
  try {
    const { createDashboardPDF } = await import('./dashboard-pdf.js');
    const report = createDashboardPDF(snapshot);
    report.save(`deland-report-${snapshot.range.from}-to-${snapshot.range.to}.pdf`);
    notice('PDF downloaded. Open it to print the report.');
  } catch (error) { notice('The PDF could not be created. Please try again.'); }
  finally { state.pdfBusy = false; $('#pdf-button').disabled = !state.summary; }
}
function downloadCSV() {
  let csv;
  if (state.view === 'feedback') {
    csv = '\ufeff' + [['ID', 'Received (Eastern Time)', 'Helpful', 'Comment', 'Status'], ...filteredFeedback().map(row => [row.id, dashboardTimestamp(row.submitted_at), ratingLabel(row.helpful), row.comment, row.status])].map(row => row.map(csvCell).join(',')).join('\r\n');
  } else if (state.view === 'reports') {
    const s = state.summary;
    const rows = [['Build Your DeLand — submission analytics'], ['From (Eastern Time)', state.range.from, 'Through (Eastern Time)', state.range.to], ['Filters', describeFilters(state.filters)], ['Submissions (not unique people)', s.count], ['Average reduction ($)', s.averageReduction], ['Median reduction ($)', s.medianReduction], ['Average potential revenue ($)', s.averageRevenue], ['Average gap closed ($)', s.averageGapClosed], ['Average cuts per plan', s.averageCuts], ['Reviewed submissions', s.reviewed], [], ['Department', 'Proposed ($)', 'Average cut ($)', 'Average retained ($)', 'Average reduction (%)', 'Plans with cuts'], ...s.departments.map(dept => [dept.name, dept.proposed, dept.average, dept.proposed - dept.average, dept.percent, dept.selections]), [], ['Selected cut', 'Department', 'Catalog', 'Count', 'Share of submissions (%)'], ...s.cuts.map(cut => [cut.name, cut.serviceName, cut.catalogVersion, cut.count, cut.count / s.count * 100]), [], ['Potential revenue', 'Catalog', 'Annual estimate ($)', 'Selections'], ...s.revenues.map(item => [item.name, item.catalogVersion, item.amount, item.count]), [], ['Methodology', 'No names or contact details are collected; one person can submit more than one plan. Plans replaced by a newer plan from the same browser are not counted. Current amounts use workbook net costs and potential revenue estimates; older catalogs may be illustrative. Not representative polling or adopted City decisions. Department averages include all plans.']];
    csv = '\ufeff' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  } else {
    // The plan list keeps its single header row; the period and filters follow the data, like the report CSV's sections.
    const listView = state.view === 'submissions';
    const status = { all: 'All statuses (replaced plans left out)', new: 'New', reviewed: 'Reviewed', replaced: 'Replaced' }[state.status];
    const filters = `${describeFilters(state.filters)}${listView ? ` Review status: ${status}.${state.search.trim() ? ` Search: "${state.search.trim()}".` : ''}` : ''}`;
    csv = submissionsCSV(listView ? filteredRows() : state.rows, [['Reporting period (Eastern Time)', `${state.range.from} to ${state.range.to}`], ['Filters', filters], ['Replaced plans', listView && state.status !== 'replaced' ? 'Not included. Choose Replaced in the status filter to export them.' : 'Included and marked in the Replaced by column. They are not counted in dashboard totals.']]);
  }
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = `deland-${state.view === 'reports' ? 'report' : state.view === 'feedback' ? 'feedback' : 'submissions'}-${state.range.from}-to-${state.range.to}.csv`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notice(state.view === 'feedback' ? 'CSV exported for the selected reporting period.' : `CSV exported for the selected reporting period and ${state.view === 'submissions' ? 'current filters' : 'filters'}.`);
}
hydrateIcons();
document.addEventListener('click', async event => {
  const deletion = event.target.closest('[data-delete-id]'); if (deletion) openDelete(deletion.dataset.deleteKind, deletion.dataset.deleteId);
  const close = event.target.closest('[data-close]'); if (close) $(`#${close.dataset.close}`).close();
  const feedbackPage = event.target.closest('[data-feedback-page]');
  if (feedbackPage) { state.feedbackPage += Number(feedbackPage.dataset.feedbackPage); $('#feedback-results').innerHTML = feedbackResults(); }
  const feedbackReview = event.target.closest('[data-review-feedback]');
  if (feedbackReview) {
    feedbackReview.disabled = true;
    try {
      await api(`/api/admin/feedback/${feedbackReview.dataset.reviewFeedback}`, { method: 'PATCH', body: JSON.stringify({ status: feedbackReview.dataset.status }) });
      await loadData(); notice('Feedback review status updated.');
    } catch (error) { notice(error.message); feedbackReview.disabled = false; }
  }
  const detail = event.target.closest('[data-detail]'); if (detail) openDetail(detail.dataset.detail);
  const page = event.target.closest('[data-page]'); if (page) { state.page += Number(page.dataset.page); $('#submission-results').innerHTML = submissionResults(); }
  if (event.target.closest('#add-user')) openUser();
  const edit = event.target.closest('[data-edit-user]'); if (edit) openUser(edit.dataset.editUser);
  const review = event.target.closest('#review-submission');
  if (review) {
    review.disabled = true;
    try {
      await api(`/api/admin/submissions/${review.dataset.id}`, { method: 'PATCH', body: JSON.stringify({ status: review.dataset.status }) });
      $('#detail-dialog').close(); await loadData(); notice('Submission review status updated.');
    } catch (error) { $('#detail-error').textContent = error.message; $('#detail-error').hidden = false; review.disabled = false; }
  }
});
document.addEventListener('input', event => {
  if (event.target.id === 'feedback-search') { state.feedbackSearch = event.target.value; state.feedbackPage = 1; $('#feedback-results').innerHTML = feedbackResults(); return; }
  if (event.target.id !== 'submission-search') return;
  state.search = event.target.value; state.page = 1; $('#submission-results').innerHTML = submissionResults();
});
document.addEventListener('change', event => {
  if (event.target.id === 'feedback-status') { state.feedbackStatus = event.target.value; state.feedbackPage = 1; $('#feedback-results').innerHTML = feedbackResults(); return; }
  if (!['status-filter', 'sort-filter'].includes(event.target.id)) return;
  state[event.target.id === 'status-filter' ? 'status' : 'sort'] = event.target.value; state.page = 1; $('#submission-results').innerHTML = submissionResults();
});
document.addEventListener('submit', async event => {
  if (event.target.id !== 'site-settings-form') return;
  event.preventDefault();
  const button = $('#save-settings'); if (button.disabled) return;
  button.disabled = true;
  try {
    state.settings = await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ comingSoon: $('#coming-soon-toggle').checked }) });
    render(); notice(state.settings.comingSoon ? 'Coming-soon page enabled.' : 'The site is now open to visitors.');
  } catch (error) { notice(error.message); button.disabled = false; }
});
$('#delete-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!state.deleting || $('#confirm-delete').disabled) return;
  const { kind, id } = state.deleting;
  $('#confirm-delete').disabled = true; $('#delete-error').hidden = true;
  try {
    await api(`/api/admin/${kind}/${id}`, { method: 'DELETE' });
    $('#delete-dialog').close();
    if (kind === 'submissions') $('#detail-dialog').close();
    state.deleting = null; await loadData(); notice(kind === 'feedback' ? 'Feedback deleted.' : 'Submission deleted.');
  } catch (error) { $('#delete-error').textContent = error.message; $('#delete-error').hidden = false; $('#confirm-delete').disabled = false; }
});
$('#pdf-button').addEventListener('click', downloadPDF);
$('#user-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('#save-user'); if (button.disabled) return;
  button.disabled = true; $('#user-error').hidden = true;
  const values = Object.fromEntries(new FormData(event.target));
  const body = state.editing ? { role: values.role, active: values.active === 'true', ...(values.password ? { password: values.password } : {}) } : { name: values.name, email: values.email, role: values.role, password: values.password };
  try {
    const data = await api(`/api/admin/users${state.editing ? `/${state.editing.id}` : ''}`, { method: state.editing ? 'PATCH' : 'POST', body: JSON.stringify(body) });
    state.users = [data.user, ...state.users.filter(user => user.id !== data.user.id)];
    $('#user-dialog').close(); event.target.reset(); render(); notice(state.editing ? 'User access updated.' : 'User created. Share their sign-in credentials securely; no email was sent.');
  } catch (error) { $('#user-error').textContent = error.message; $('#user-error').hidden = false; }
  finally { button.disabled = false; }
});
$('#user-dialog').addEventListener('close', () => { $('#user-form').elements.password.value = ''; });
$('#period').addEventListener('change', () => { const custom = $('#period').value === 'custom'; $('#custom-dates').hidden = !custom; if (!custom) { setPeriod(Number($('#period').value)); loadData(); } });
$('#apply-dates').addEventListener('click', () => { if ($('#date-from').reportValidity() && $('#date-to').reportValidity()) loadData(); });
// The location and network filters are kept when the dates change; both reload from the API.
$('#area-filter').addEventListener('change', event => { state.area = event.target.value; loadData(); });
$('#unique-filter').addEventListener('change', event => { state.unique = event.target.checked; loadData(); });
$('#refresh-button').addEventListener('click', loadData);
$('#export-button').addEventListener('click', downloadCSV);
window.addEventListener('hashchange', navigate);
// Shown to every signed-in role, on every page, until the deployment is fixed.
function showSafeguards(safeguards) {
  const messages = {
    off: 'The bot check is off. Add the two Turnstile keys to turn it on.',
    misconfigured: 'Only one Turnstile key is set, so plan submissions are being refused.',
  };
  const status = safeguards?.botCheck, warning = $('#safeguard-warning');
  warning.hidden = !messages[status];
  if (!messages[status]) return;
  warning.classList.toggle('urgent', status === 'misconfigured');
  warning.setAttribute('role', status === 'misconfigured' ? 'alert' : 'status');
  warning.innerHTML = `${icon('alert')}<span><strong>Warning:</strong> ${messages[status]} See “Turn on the bot check” in DEPLOYMENT.md.</span>`;
}
async function init() {
  setPeriod(30);
  $('#area-filter').innerHTML = AREA_FILTERS.map(area => `<option value="${area}">${esc(areaLabel(area))}</option>`).join('');
  $('#area-filter').value = state.area; $('#unique-filter').checked = state.unique;
  try {
    const session = await api('/api/admin/session'); state.user = session.user;
    showSafeguards(session.safeguards);
    $('#account-name').textContent = state.user.name; $('#account-role').textContent = state.user.role === 'admin' ? 'Administrator' : 'Viewer';
    $('#avatar').textContent = state.user.name.split(/\s+/).map(word => word[0]).slice(0, 2).join('').toUpperCase();
    $('#administration-nav').hidden = state.user.role !== 'admin'; $('#users-nav').hidden = state.user.role !== 'admin'; $('#settings-nav').hidden = state.user.role !== 'admin';
    await loadData(); await navigate();
  } catch (error) { $('#loading').hidden = true; notice(error.message); }
}
init();
