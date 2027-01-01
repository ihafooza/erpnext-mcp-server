import { defineTool } from '../tool-kit.js';
import { isoTimestamp } from '../util.js';

async function attempt(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error };
  }
}

export function bridgeMissing(error) {
  if (!error) return false;
  if (error.status === 404) return true;
  const message = String(error.message || '');
  return /not found|does not exist|unknown method|no module named/i.test(message);
}

/**
 * Four independent checks: the site answers at all, our credentials work, the
 * database answers a trivial query, and the bench processes are alive. The last
 * one needs the companion bridge; without it the result says "unknown" rather
 * than pretending everything is fine.
 */
export async function runHealth(ctx) {
  const checks = [];

  const ping = await attempt(() => ctx.frappe.ping());
  checks.push({
    id: 'site',
    label: 'Site answers',
    status: ping.ok ? 'ok' : 'fail',
    detail: ping.ok ? 'pong from /api/method/ping' : ping.error.message,
  });

  if (!ping.ok) {
    for (const id of ['auth', 'database', 'processes']) {
      checks.push({
        id,
        label: { auth: 'API credentials', database: 'Database', processes: 'Bench processes' }[id],
        status: 'unknown',
        detail: 'skipped: the site did not answer',
      });
    }
    return {
      site: ctx.config.site,
      url: ctx.config.url,
      checked_at: isoTimestamp(),
      ok: false,
      summary: '0 ok, 0 warning, 1 failing, 3 unknown',
      checks,
    };
  }

  const auth = await attempt(() => ctx.frappe.method('frappe.auth.get_logged_user'));
  checks.push({
    id: 'auth',
    label: 'API credentials',
    status: auth.ok ? 'ok' : 'fail',
    detail: auth.ok ? `authenticated as ${auth.value?.message ?? 'unknown user'}` : auth.error.message,
    ...(auth.ok ? {} : { hint: auth.error.hint }),
  });

  const db = await attempt(() =>
    ctx.frappe.list('Company', { fields: ['name'], limit: 1 }),
  );
  if (db.ok) {
    checks.push({
      id: 'database',
      label: 'Database',
      status: 'ok',
      detail: `read ${(db.value?.data ?? []).length} company record(s)`,
    });
  } else if (db.error?.status === 403) {
    checks.push({
      id: 'database',
      label: 'Database',
      status: 'warn',
      detail: 'the database answered but the API user may not read Company records',
      hint: db.error.hint,
    });
  } else {
    checks.push({ id: 'database', label: 'Database', status: 'fail', detail: db.error?.message });
  }

  const processes = await attempt(() => ctx.bridge('health'));
  if (!processes.ok) {
    checks.push({
      id: 'processes',
      label: 'Bench processes',
      status: 'unknown',
      detail: bridgeMissing(processes.error)
        ? `the companion bridge (${ctx.config.bridgeModule}) is not installed on this site`
        : processes.error.message,
      ...(bridgeMissing(processes.error)
        ? { hint: 'Install bridge/erp_mcp_bridge.py as described in the README to check supervisor programs and read logs.' }
        : {}),
    });
  } else {
    const list = processes.value?.message?.processes ?? [];
    const down = list.filter((entry) => String(entry.status).toUpperCase() !== 'RUNNING');
    checks.push({
      id: 'processes',
      label: 'Bench processes',
      status: list.length === 0 ? 'unknown' : down.length === 0 ? 'ok' : 'fail',
      detail:
        list.length === 0
          ? 'the bridge reported no supervisor programs'
          : down.length === 0
            ? `${list.length} program(s) running`
            : `not running: ${down.map((entry) => `${entry.program} (${entry.status})`).join(', ')}`,
      processes: list,
    });
  }

  const failing = checks.filter((check) => check.status === 'fail').length;
  const warning = checks.filter((check) => check.status === 'warn').length;
  const unknown = checks.filter((check) => check.status === 'unknown').length;
  return {
    site: ctx.config.site,
    url: ctx.config.url,
    checked_at: isoTimestamp(),
    ok: failing === 0 && warning === 0,
    summary: `${checks.length - failing - warning - unknown} ok, ${warning} warning, ${failing} failing, ${unknown} unknown`,
    checks,
  };
}

export function registerHealth(server, ctx) {
  defineTool(server, {
    name: 'health',
    title: 'Site health',
    description:
      'Check whether the ERPNext site answers, whether the API credentials work, whether the database answers, and whether the bench processes are running. Safe to call at any time; it changes nothing.',
    inputSchema: {},
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: () => runHealth(ctx),
  });
}
