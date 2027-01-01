import { defineTool } from '../tool-kit.js';
import { isoTimestamp } from '../util.js';
import { runHealth } from './health.js';
import { runBackupStatus } from './backup.js';
import { runAlerts } from './alerts.js';

const NEXT_STEPS = {
  'health-site': 'Check the web and worker processes on the host, then the reverse proxy in front of the site.',
  'health-auth': 'Rotate the API key/secret and confirm the API user still has the System Manager role and is enabled.',
  'health-database': 'Check the database service on the host and its disk space.',
  'health-processes': 'Restart the affected supervisor programs (the restart tool, if enabled) and read worker.log.',
  'backup-stale': 'Run a database backup now, then check why the nightly backup job did not run.',
  'backup-unreadable': 'Confirm the bridge can read the site backup directory.',
};

/**
 * The one call a support person makes first: run every check, then answer with
 * a ranked list instead of four separate results to correlate by hand.
 */
export async function runDiagnose(ctx) {
  const health = await runHealth(ctx);
  const backup = await runBackupStatus(ctx).catch((error) => ({ error }));
  const alerts = await runAlerts(ctx, { hours: 24, health, backup });

  const findings = alerts.faults.map((fault, index) => ({
    rank: index + 1,
    severity: fault.severity,
    area: fault.area,
    problem: fault.problem,
    next_step: fault.hint ?? NEXT_STEPS[fault.id] ?? 'Read the related log for details.',
  }));

  const counts = alerts.counts;
  const worst = findings[0]?.severity;
  const verdict =
    findings.length === 0
      ? 'Healthy'
      : worst === 'critical'
        ? 'Broken: users are likely unable to work'
        : worst === 'high'
          ? 'Degraded: something is failing but the site still serves'
          : 'Minor issues only';

  return {
    site: ctx.config.site,
    url: ctx.config.url,
    checked_at: isoTimestamp(),
    verdict,
    ok: findings.length === 0,
    summary:
      findings.length === 0
        ? 'Every check passed.'
        : `${findings.length} finding(s): ${Object.entries(counts)
            .map(([severity, count]) => `${count} ${severity}`)
            .join(', ')}.`,
    findings,
    checks: health.checks.map((check) => ({
      id: check.id,
      status: check.status,
      detail: check.detail,
    })),
    sources_unavailable: alerts.sources_unavailable,
    next_action: findings.length === 0 ? 'Nothing to do.' : findings[0].next_step,
  };
}

export function registerDiagnose(server, ctx) {
  defineTool(server, {
    name: 'diagnose',
    title: 'Diagnose the site',
    description:
      'One call that runs the health checks, the backup check, the Error Log and the scheduler log, then returns a ranked list of what is wrong with a next step for each finding. Start here when something looks broken. Read-only.',
    inputSchema: {},
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: () => runDiagnose(ctx),
  });
}
