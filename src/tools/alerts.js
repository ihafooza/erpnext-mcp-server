import { z } from 'zod';
import { defineTool } from '../tool-kit.js';
import { clampInt, isoTimestamp } from '../util.js';
import { bridgeMissing, runHealth } from './health.js';
import { runBackupStatus } from './backup.js';

export const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

const firstLine = (text, max = 240) => {
  const plain = String(text ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
};

/** Frappe stores datetimes as "YYYY-MM-DD HH:MM:SS" in the site timezone. */
function frappeSince(hours) {
  const date = new Date(Date.now() - hours * 3_600_000);
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Faults come from four places: the health checks, the backup check, the Error
 * Log, and Scheduler Log rows marked Error. A source that does not exist on the
 * site is reported as unavailable instead of being treated as healthy.
 */
export async function runAlerts(ctx, { hours = 24, limit = 10, health, backup } = {}) {
  const windowHours = clampInt(hours, { min: 1, max: 720, fallback: 24 });
  const perSource = clampInt(limit, { min: 1, max: 50, fallback: 10 });
  const since = frappeSince(windowHours);
  const faults = [];
  const unavailable = [];

  const [healthResult, backupResult] = await Promise.all([
    health ? Promise.resolve(health) : runHealth(ctx),
    backup ? Promise.resolve(backup) : runBackupStatus(ctx).catch((error) => ({ error })),
  ]);

  for (const check of healthResult?.checks ?? []) {
    if (check.status === 'fail' || check.status === 'warn') {
      faults.push({
        id: `health-${check.id}`,
        severity: check.status === 'fail' ? (check.id === 'processes' ? 'high' : 'critical') : 'medium',
        area: 'health',
        problem: `${check.label}: ${check.detail}`,
        hint: check.hint,
      });
    }
  }

  if (backupResult?.error) {
    if (bridgeMissing(backupResult.error)) {
      unavailable.push('backup status: the companion bridge is not installed');
    } else {
      faults.push({
        id: 'backup-unreadable',
        severity: 'medium',
        area: 'backup',
        problem: `Backup status could not be read: ${backupResult.error.message}`,
      });
    }
  } else if (backupResult && backupResult.verdict !== 'ok') {
    faults.push({
      id: 'backup-stale',
      severity: backupResult.verdict === 'critical' ? 'critical' : 'high',
      area: 'backup',
      problem: backupResult.message,
      hint: 'Run a database backup from the bench host and check that the nightly scheduler job is still enabled.',
    });
  }

  const errorLog = await ctx.frappe
    .list('Error Log', {
      fields: ['name', 'method', 'creation', 'error'],
      filters: [['creation', '>', since]],
      orderBy: 'creation desc',
      limit: perSource,
    })
    .then((payload) => payload?.data ?? [])
    .catch((error) => ({ error }));

  if (Array.isArray(errorLog)) {
    for (const entry of errorLog) {
      faults.push({
        id: `error-log-${entry.name}`,
        severity: 'high',
        area: 'error log',
        problem: `${entry.method || 'unknown method'} failed at ${entry.creation}: ${firstLine(entry.error)}`,
      });
    }
  } else if (errorLog?.error) {
    unavailable.push(`error log: ${errorLog.error.message}`);
  }

  const schedulerLog = await ctx.frappe
    .list('Scheduler Log', {
      fields: ['name', 'status', 'creation', 'scheduled_job_type'],
      filters: [
        ['creation', '>', since],
        ['status', '=', 'Error'],
      ],
      orderBy: 'creation desc',
      limit: perSource,
    })
    .then((payload) => payload?.data ?? [])
    .catch((error) => ({ error }));

  if (Array.isArray(schedulerLog)) {
    for (const entry of schedulerLog) {
      faults.push({
        id: `scheduler-${entry.name}`,
        severity: 'medium',
        area: 'scheduler',
        problem: `Scheduled job ${entry.scheduled_job_type || entry.name} failed at ${entry.creation}`,
      });
    }
  } else if (schedulerLog?.error?.status === 404) {
    unavailable.push('scheduler log: this Frappe version has no Scheduler Log doctype');
  } else if (schedulerLog?.error) {
    unavailable.push(`scheduler log: ${schedulerLog.error.message}`);
  }

  faults.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));
  const counts = faults.reduce(
    (acc, fault) => ({ ...acc, [fault.severity]: (acc[fault.severity] ?? 0) + 1 }),
    {},
  );

  return {
    site: ctx.config.site,
    generated_at: isoTimestamp(),
    window_hours: windowHours,
    ok: faults.length === 0,
    counts,
    faults,
    sources_unavailable: unavailable,
    note:
      faults.length === 0
        ? 'No open faults found in this window.'
        : `${faults.length} open fault(s) in the last ${windowHours}h.`,
  };
}

export function registerAlerts(server, ctx) {
  defineTool(server, {
    name: 'alerts',
    title: 'Open operational faults',
    description:
      'List current open faults: failed health checks, a stale backup, recent Error Log entries, and failed scheduled jobs. Each fault carries a severity, so the answer can be triaged. Read-only.',
    inputSchema: {
      hours: z
        .number()
        .int()
        .min(1)
        .max(720)
        .default(24)
        .describe('How far back to look for errors and failed jobs, in hours.'),
      limit: z.number().int().min(1).max(50).default(10).describe('Max entries read per source.'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: (args) => runAlerts(ctx, args),
  });
}
