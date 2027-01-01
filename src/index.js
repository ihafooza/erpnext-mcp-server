#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

// stdout belongs to the protocol. Every log line goes to stderr.
const { server, ctx } = createServer();
const transport = new StdioServerTransport();
await server.connect(transport);

const mode = ctx.config.allowMutations
  ? `mutations ENABLED (restart allowlist: ${ctx.config.restartAllowlist.join(', ') || 'empty'})`
  : 'read-only (restart and sql disabled)';
console.error(`erpnext-mcp-server ready: site=${ctx.config.site} url=${ctx.config.url} ${mode}`);
if (!ctx.config.apiKey || !ctx.config.apiSecret) {
  console.error('warning: ERP_MCP_API_KEY / ERP_MCP_API_SECRET are not set, so authenticated calls will fail.');
}
