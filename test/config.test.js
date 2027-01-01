import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

test('the defaults are placeholders and mutations are off', () => {
  const config = loadConfig({});
  assert.equal(config.url, 'http://erp.example.com');
  assert.equal(config.site, 'erp.example.com');
  assert.equal(config.allowMutations, false);
  assert.deepEqual(config.restartAllowlist, []);
  assert.equal(config.maxSqlRows, 200);
  assert.equal(config.bridgeModule, 'erp_mcp.api');
});

test('a URL without a scheme still works', () => {
  assert.equal(loadConfig({ ERP_MCP_URL: 'erp.internal:8080' }).url, 'http://erp.internal:8080');
  assert.equal(loadConfig({ ERP_MCP_URL: 'https://erp.example.com/' }).url, 'https://erp.example.com');
});

test('the site name falls back to the URL host and can be overridden', () => {
  assert.equal(loadConfig({ ERP_MCP_URL: 'https://erp.example.com' }).site, 'erp.example.com');
  assert.equal(loadConfig({ ERP_MCP_URL: 'https://erp.example.com', ERP_MCP_SITE: 'other.local' }).site, 'other.local');
});

test('the mutation flag accepts only explicit truthy values', () => {
  for (const value of ['1', 'true', 'yes', 'on']) {
    assert.equal(loadConfig({ ERP_MCP_ALLOW_MUTATIONS: value }).allowMutations, true, value);
  }
  for (const value of ['0', '', 'false', 'no', 'maybe']) {
    assert.equal(loadConfig({ ERP_MCP_ALLOW_MUTATIONS: value }).allowMutations, false, value);
  }
});

test('the restart allowlist is split and trimmed', () => {
  assert.deepEqual(
    loadConfig({ ERP_MCP_RESTART_ALLOWLIST: ' frappe-web , frappe-worker-default ,, ' }).restartAllowlist,
    ['frappe-web', 'frappe-worker-default'],
  );
});

test('numeric settings are clamped to their bounds', () => {
  assert.equal(loadConfig({ ERP_MCP_MAX_SQL_ROWS: '99999' }).maxSqlRows, 5000);
  assert.equal(loadConfig({ ERP_MCP_MAX_SQL_ROWS: '0' }).maxSqlRows, 1);
  assert.equal(loadConfig({ ERP_MCP_TIMEOUT_MS: '10' }).timeoutMs, 1000);
});

test('a bad bridge module path fails loudly at startup', () => {
  assert.throws(() => loadConfig({ ERP_MCP_BRIDGE_MODULE: 'not a path' }), /not a dotted python path/);
  assert.throws(() => loadConfig({ ERP_MCP_BRIDGE_MODULE: 'import os' }), /not a dotted python path/);
});

test('a bad URL fails loudly instead of crashing later', () => {
  assert.throws(() => loadConfig({ ERP_MCP_URL: 'http://bad host' }), /not a valid URL/);
});
