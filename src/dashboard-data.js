import { SERVICES } from './budget.js';
import { dashboardDay, dashboardTimestamp } from './dashboard-time.js';
import { HOME_REGION_CODE, SUBMISSION_AREAS } from './submission-safeguards.js';

// Location filter values, in menu order. The API accepts exactly these.
export const AREA_FILTERS = ['all', ...SUBMISSION_AREAS];
// Labels follow the city's own state code from src/submission-safeguards.js.
export function areaLabel(area) {
  return { all: 'All locations', local: 'Local area', state: `Elsewhere in ${HOME_REGION_CODE}`, outside: `Outside ${HOME_REGION_CODE}` }[area] ?? 'Location unknown';
}
export const filtersActive = ({ area = 'all', unique = false } = {}) => area !== 'all' || Boolean(unique);
export function describeFilters({ area = 'all', unique = false } = {}) {
  return `Location: ${areaLabel(area)}. One plan per network: ${unique ? 'on' : 'off'}.`;
}
// The query string for GET /api/admin/submissions.
export function submissionQuery({ from, to, area = 'all', unique = false }) {
  return new URLSearchParams({ from, to, area, unique: unique ? '1' : '0' }).toString();
}
// The Submissions list: replaced plans appear only when the status filter is 'replaced'.
export function filterPlanRows(rows, { status = 'all', search = '', sort = 'recent' } = {}) {
  const term = search.trim().toLowerCase().replace(/^#/, '');
  const matchesStatus = row => status === 'replaced' ? Boolean(row.supersededBy) : !row.supersededBy && (status === 'all' || status === row.status);
  const gap = row => row.gapClosed ?? row.reduction;
  return rows.filter(row => matchesStatus(row) && (!term || `${row.id} ${row.cuts.map(cut => `${cut.name} ${cut.serviceName}`).join(' ')} ${(row.revenues || []).map(item => item.name).join(' ')}`.toLowerCase().includes(term)))
    .sort((a, b) => sort === 'reduction' ? gap(b) - gap(a) : sort === 'oldest' ? a.submittedAt.localeCompare(b.submittedAt) : b.submittedAt.localeCompare(a.submittedAt));
}

export function summarizeSubmissions(rows) {
  const count = rows.length;
  const reductions = rows.map(row => row.reduction).sort((a, b) => a - b);
  const cuts = new Map();
  const revenues = new Map();
  const days = new Map();
  const departments = SERVICES.map(service => ({ id: service.id, name: service.name, proposed: Math.round(service.proposed * 1e8) / 100, total: 0, selections: 0 }));
  for (const row of rows) {
    for (const item of row.revenues || []) {
      const key = `${row.catalogVersion}:${item.id}:${item.amount}`;
      const entry = revenues.get(key) || { ...item, catalogVersion: row.catalogVersion, count: 0 };
      entry.count++;
      revenues.set(key, entry);
    }
    const day = dashboardDay(row.submittedAt);
    days.set(day, (days.get(day) || 0) + 1);
    for (const department of departments) {
      const selected = row.cuts.filter(cut => cut.serviceId === department.id);
      department.total += selected.reduce((sum, cut) => sum + cut.savings, 0);
      if (selected.length) department.selections++;
    }
    for (const cut of row.cuts) {
      const key = `${row.catalogVersion}:${cut.id}`;
      const entry = cuts.get(key) || { ...cut, catalogVersion: row.catalogVersion, count: 0 };
      entry.count++;
      cuts.set(key, entry);
    }
  }
  return {
    count,
    averageRevenue: count ? rows.reduce((sum, row) => sum + (row.revenue || 0), 0) / count : 0,
    averageGapClosed: count ? rows.reduce((sum, row) => sum + (row.gapClosed ?? row.reduction), 0) / count : 0,
    revenues: [...revenues.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    reviewed: rows.filter(row => row.status === 'reviewed').length,
    averageReduction: count ? rows.reduce((sum, row) => sum + row.reduction, 0) / count : 0,
    medianReduction: count ? (reductions[Math.floor((count - 1) / 2)] + reductions[Math.floor(count / 2)]) / 2 : 0,
    averageCuts: count ? rows.reduce((sum, row) => sum + row.cuts.length, 0) / count : 0,
    departments: departments.map(department => ({ ...department, average: count ? department.total / count : 0, percent: count ? department.total / count / department.proposed * 100 : 0 })),
    cuts: [...cuts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    days: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
    catalogVersions: [...new Set(rows.map(row => row.catalogVersion))],
  };
}

// Quoting alone does not prevent spreadsheet formula injection.
export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
// `notes` are [label, value] rows added after a blank row, like the sections of the report CSV.
// The safeguard columns come last so existing spreadsheet references keep their places.
// "Plans from the same network" is blank when no network was recorded.
export function submissionsCSV(rows, notes = []) {
  const header = ['Submission ID', 'Submitted at (Eastern Time)', 'Review status', 'Catalog', 'Illustrative', 'Net service cuts ($)', 'Selected cuts', 'Potential revenue ($)', 'Gap closed ($)', 'Selected revenue options', ...SERVICES.map(service => `${service.name} retained ($)`), 'Location', 'Plans from the same network', 'Replaced by'];
  const lines = [header, ...rows.map(row => [row.id, dashboardTimestamp(row.submittedAt), row.status, row.catalogVersion, row.illustrative, row.reduction, row.cuts.map(cut => cut.name).join('; '), row.revenue || 0, row.gapClosed ?? row.reduction, (row.revenues || []).map(item => item.name).join('; '), ...SERVICES.map(service => Math.round(row.budget[service.id] * 1e6)), areaLabel(row.area), row.networkPlans ?? '', row.supersededBy ?? ''])];
  if (notes.length) lines.push([], ...notes);
  return '\ufeff' + lines.map(row => row.map(csvCell).join(',')).join('\r\n');
}
