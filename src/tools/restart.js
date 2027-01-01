import { z } from 'zod';
import { defineTool } from '../tool-kit.js';
import { isoTimestamp } from '../util.js';

function refusal(message, hint) {
  const error = new Error(message);
  error.hint = hint;
  error.name = 'Refused';
  return error;
}

/**
 * Two gates on this side (mutations enabled, program allowlisted) and the same
 * two again in the bridge, which also needs its own opt-in. A model that talks
 * itself into restarting something still cannot.
 */
export async function runRestart(ctx, { program }) {
  if (!ctx.config.allowMutations) {
    throw refusal(
      'Refused: the restart tool is disabled because ERP_MCP_ALLOW_MUTATIONS is not set to 1.',
      'This server is read-only by default on purpose. Restarting a bench process is a mutation; enable it deliberately on the host that owns the site, not in the client config.',
    );
  }

  const name = String(program ?? '').trim();
  if (!name) throw refusal('program is required.', 'Pass one of the programs listed in ERP_MCP_RESTART_ALLOWLIST.');

  if (ctx.config.restartAllowlist.length === 0) {
    throw refusal(
      'Refused: ERP_MCP_RESTART_ALLOWLIST is empty, so no program may be restarted.',
      'List the supervisor programs this server is allowed to touch, for example ERP_MCP_RESTART_ALLOWLIST=frappe-web,frappe-worker-default.',
    );
  }

  if (!ctx.config.restartAllowlist.includes(name)) {
    throw refusal(
      `Refused: "${name}" is not in ERP_MCP_RESTART_ALLOWLIST.`,
      `Allowed programs: ${ctx.config.restartAllowlist.join(', ')}.`,
    );
  }

  const response = await ctx.bridge('restart', { program: name });
  const data = response?.message ?? {};
  return {
    site: ctx.config.site,
    checked_at: isoTimestamp(),
    program: name,
    action: 'restart',
    status: data.status ?? 'requested',
    output: data.output ?? null,
    note: 'The restart was requested on the host. Run health again in a few seconds to confirm the program came back.',
  };
}

export function registerRestart(server, ctx) {
  defineTool(server, {
    name: 'restart',
    title: 'Restart a bench program',
    description:
      'Restart one supervisor program by name. Disabled unless ERP_MCP_ALLOW_MUTATIONS=1, and the program must appear in ERP_MCP_RESTART_ALLOWLIST. Use health or diagnose first to confirm which program is down.',
    inputSchema: {
      program: z
        .string()
        .max(80)
        .describe('Supervisor program name, for example frappe-web or frappe-worker-default. Must be in the allowlist.'),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: (args) => runRestart(ctx, args),
  });
}
