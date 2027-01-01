import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadConfig } from './config.js';
import { createFrappeClient } from './http.js';
import { registerHealth } from './tools/health.js';
import { registerDiagnose } from './tools/diagnose.js';
import { registerLogs } from './tools/logs.js';
import { registerOrders } from './tools/orders.js';
import { registerCatalog } from './tools/catalog.js';
import { registerBackupStatus } from './tools/backup.js';
import { registerAlerts } from './tools/alerts.js';
import { registerRestart } from './tools/restart.js';
import { registerSql } from './tools/sql.js';

export const SERVER_INFO = { name: 'erpnext-mcp-server', version: '0.1.0' };

export const INSTRUCTIONS = [
  'This server exposes one Frappe/ERPNext site to an assistant: health, diagnose, logs, orders, catalog, backup_status, alerts, restart and sql.',
  'It is read-only by default. restart and sql answer with a refusal unless the operator set ERP_MCP_ALLOW_MUTATIONS=1 on the server host.',
  'Start with diagnose when something looks broken; it runs every check and returns a ranked list. Use health for a quick yes/no, logs to read the tail of one log file, and alerts to list open faults.',
  'Never invent an order, an item or a backup that the tools did not return. If a tool refuses, report the refusal; do not look for another route to the same effect.',
].join(' ');

/**
 * Builds the MCP server. No network call happens here, so tools/list works with
 * an unreachable or unconfigured site, which is what the tests rely on.
 */
export function createServer({ config = loadConfig(), fetchImpl } = {}) {
  const frappe = createFrappeClient(config, fetchImpl);
  const ctx = {
    config,
    frappe,
    /** Calls a whitelisted method on the companion bridge. */
    bridge: (endpoint, body) => frappe.method(`${config.bridgeModule}.${endpoint}`, body ?? {}),
  };
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  registerHealth(server, ctx);
  registerDiagnose(server, ctx);
  registerLogs(server, ctx);
  registerOrders(server, ctx);
  registerCatalog(server, ctx);
  registerBackupStatus(server, ctx);
  registerAlerts(server, ctx);
  registerRestart(server, ctx);
  registerSql(server, ctx);

  return { server, ctx };
}
