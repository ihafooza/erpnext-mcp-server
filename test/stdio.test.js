import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const entryPoint = fileURLToPath(new URL('../src/index.js', import.meta.url));

test('the real stdio server starts, registers its tools and stops cleanly', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entryPoint],
    env: { PATH: process.env.PATH, ERP_MCP_URL: 'http://erp.invalid:8000', ERP_MCP_SITE: 'erp.invalid' },
    stderr: 'pipe',
  });

  const client = new Client({ name: 'stdio-test', version: '1.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 9);
    assert.deepEqual(client.getServerVersion(), { name: 'erpnext-mcp-server', version: '0.1.0' });
  } finally {
    await client.close();
  }
});
