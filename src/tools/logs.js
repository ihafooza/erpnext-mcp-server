import { z } from 'zod';
import { defineTool } from '../tool-kit.js';
import { assertLogFile, LOG_FILES } from '../guard.js';
import { clampInt } from '../util.js';
import { bridgeMissing } from './health.js';

export async function runLogs(ctx, { file, lines, filter }) {
  // Rejected here, before any request: the bridge checks again on its side.
  const safeFile = assertLogFile(file);
  const limit = clampInt(lines, { min: 1, max: 500, fallback: 100 });

  let response;
  try {
    response = await ctx.bridge('logs', { file: safeFile, lines: limit });
  } catch (error) {
    if (bridgeMissing(error)) {
      error.message = `The companion bridge (${ctx.config.bridgeModule}) is not installed on this site, so log files cannot be read.`;
      error.hint = 'Install bridge/erp_mcp_bridge.py as described in the README. Logs live on the host and are not reachable over the plain REST API.';
    }
    throw error;
  }

  const data = response?.message ?? {};
  let tail = Array.isArray(data.lines) ? data.lines : [];
  if (filter) {
    const needle = String(filter).toLowerCase();
    tail = tail.filter((line) => line.toLowerCase().includes(needle));
  }

  return {
    site: ctx.config.site,
    file: safeFile,
    requested_lines: limit,
    returned_lines: tail.length,
    filter: filter ?? null,
    available_files: LOG_FILES,
    lines: tail,
    note:
      data.note ??
      (tail.length === 0 ? 'No matching lines in the requested tail.' : undefined),
  };
}

export function registerLogs(server, ctx) {
  defineTool(server, {
    name: 'logs',
    title: 'Read a log tail',
    description:
      'Return the last N lines of a Frappe log file (web.log, worker.log, schedule.log, frappe.log or bench.log), optionally filtered by a substring. Only those five names are accepted; paths are rejected before any request is made. Needs the companion bridge.',
    inputSchema: {
      file: z
        .enum(LOG_FILES)
        .default('web.log')
        .describe('Which log file to read.'),
      lines: z
        .number()
        .int()
        .min(1)
        .max(500)
        .default(100)
        .describe('How many lines to take from the end of the file (max 500).'),
      filter: z
        .string()
        .max(200)
        .optional()
        .describe('Only return lines containing this text, case-insensitive.'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: (args) => runLogs(ctx, args),
  });
}
