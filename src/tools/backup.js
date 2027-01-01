import { defineTool } from '../tool-kit.js';
import { formatBytes, isoTimestamp } from '../util.js';
import { bridgeMissing } from './health.js';

export const BACKUP_THRESHOLD_HOURS = 24;

export async function runBackupStatus(ctx) {
  const response = await ctx.bridge('backup_status');
  const data = response?.message ?? {};
  const newest = data.newest ?? null;
  const ageHours = typeof data.age_hours === 'number' ? data.age_hours : null;
  const threshold = Number(data.threshold_hours) || BACKUP_THRESHOLD_HOURS;

  let verdict = 'ok';
  if (!newest) verdict = 'critical';
  else if (ageHours !== null && ageHours > threshold * 2) verdict = 'critical';
  else if (ageHours !== null && ageHours > threshold) verdict = 'warn';

  return {
    site: ctx.config.site,
    checked_at: isoTimestamp(),
    verdict,
    threshold_hours: threshold,
    newest_backup: newest
      ? {
          file: newest.file,
          age_hours: ageHours,
          size: formatBytes(newest.size_bytes),
          modified: newest.modified,
        }
      : null,
    backups_kept: data.count ?? null,
    disk: data.disk
      ? {
          used_percent: data.disk.used_pct,
          free: formatBytes(data.disk.free_bytes),
        }
      : null,
    message: !newest
      ? 'No database backup file was found in the site backup directory.'
      : verdict === 'ok'
        ? `Newest backup is ${ageHours}h old (threshold ${threshold}h).`
        : `Newest backup is ${ageHours}h old, over the ${threshold}h threshold.`,
  };
}

export function registerBackupStatus(server, ctx) {
  defineTool(server, {
    name: 'backup_status',
    title: 'Backup status',
    description:
      'Report the newest database backup for the site: its age in hours, its size, how many backups are kept, and free disk space. Flags a backup older than the threshold. Needs the companion bridge.',
    inputSchema: {},
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      try {
        return await runBackupStatus(ctx);
      } catch (error) {
        if (bridgeMissing(error)) {
          error.message = `The companion bridge (${ctx.config.bridgeModule}) is not installed on this site, so backups cannot be inspected.`;
          error.hint = 'Install bridge/erp_mcp_bridge.py as described in the README.';
        }
        throw error;
      }
    },
  });
}
