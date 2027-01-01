import { z } from 'zod';
import { defineTool } from '../tool-kit.js';
import { assertReadOnlySql } from '../guard.js';
import { clampInt, isoTimestamp } from '../util.js';
import { bridgeMissing } from './health.js';

/**
 * Read-only SQL is still SQL: one SELECT can read every customer record on the
 * site, so this tool is off by default even though it cannot write.
 */
export async function runSql(ctx, { query, limit }) {
  if (!ctx.config.allowMutations) {
    throw new Error(
      'Refused: the sql tool is disabled because ERP_MCP_ALLOW_MUTATIONS is not set to 1. It only accepts SELECT, but arbitrary SELECTs can read personal data, so it is opt-in.',
    );
  }

  const safeQuery = assertReadOnlySql(query);
  const max = Math.min(
    clampInt(limit, { min: 1, max: ctx.config.maxSqlRows, fallback: Math.min(100, ctx.config.maxSqlRows) }),
    ctx.config.maxSqlRows,
  );

  let response;
  try {
    response = await ctx.bridge('sql', { query: safeQuery, limit: max });
  } catch (error) {
    if (bridgeMissing(error)) {
      error.message = `The companion bridge (${ctx.config.bridgeModule}) is not installed on this site, so SQL cannot be run.`;
      error.hint = 'Install bridge/erp_mcp_bridge.py as described in the README.';
    }
    throw error;
  }

  const data = response?.message ?? {};
  return {
    site: ctx.config.site,
    checked_at: isoTimestamp(),
    query: safeQuery,
    columns: data.columns ?? [],
    row_count: data.row_count ?? (data.rows ?? []).length,
    truncated: Boolean(data.truncated),
    rows: data.rows ?? [],
    note: data.truncated
      ? `Result was capped at ${max} rows. Add a LIMIT or a tighter WHERE clause.`
      : 'Read-only query. Nothing was written.',
  };
}

export function registerSql(server, ctx) {
  defineTool(server, {
    name: 'sql',
    title: 'Guarded read-only SQL',
    description:
      'Run a single SELECT (or WITH ... SELECT) against the site database and get rows back. Disabled unless ERP_MCP_ALLOW_MUTATIONS=1. Anything that is not a SELECT, contains a writing keyword, or contains a second statement is refused before it leaves this process.',
    inputSchema: {
      query: z
        .string()
        .min(1)
        .max(4000)
        .describe('A single SELECT statement. No semicolon-separated statements, no DDL or DML.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(5000)
        .optional()
        .describe('Max rows to return. Capped by ERP_MCP_MAX_SQL_ROWS.'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: (args) => runSql(ctx, args),
  });
}
