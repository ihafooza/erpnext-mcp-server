/**
 * Configuration is read once, from the environment, and never at import time
 * beyond defaults. Nothing here touches the network, so the server starts and
 * answers tools/list even when the ERPNext site is down or unconfigured.
 */

export const DEFAULTS = {
  url: 'http://erp.example.com',
  site: 'erp.example.com',
  apiKey: '',
  apiSecret: '',
  allowMutations: false,
  restartAllowlist: [],
  timeoutMs: 15000,
  maxSqlRows: 200,
  bridgeModule: 'erp_mcp.api',
};

function asBool(value) {
  if (value === undefined || value === null || value === '') return false;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function asInt(value, fallback, { min, max }) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function normalizeModule(value) {
  const candidate = String(value ?? '').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(candidate)) {
    throw new Error(
      `ERP_MCP_BRIDGE_MODULE "${candidate}" is not a dotted python path, for example erp_mcp.api or myapp.erp_mcp_bridge.`,
    );
  }
  return candidate;
}

function asList(value) {
  return String(value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function normalizeUrl(raw) {
  const value = String(raw || DEFAULTS.url).trim().replace(/\/+$/, '');
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  try {
    new URL(withScheme);
  } catch {
    throw new Error(`ERP_MCP_URL "${value}" is not a valid URL, for example https://erp.example.com.`);
  }
  return withScheme;
}

export function loadConfig(env = process.env) {
  const url = normalizeUrl(env.ERP_MCP_URL);
  const allowMutations = asBool(env.ERP_MCP_ALLOW_MUTATIONS);
  const site = String(env.ERP_MCP_SITE || '').trim() || new URL(url).host || DEFAULTS.site;
  return {
    url,
    site,
    apiKey: String(env.ERP_MCP_API_KEY || '').trim(),
    apiSecret: String(env.ERP_MCP_API_SECRET || '').trim(),
    allowMutations,
    // The allowlist only has meaning when mutations are on; keep it readable so
    // the refusal message can tell the operator what they configured.
    restartAllowlist: asList(env.ERP_MCP_RESTART_ALLOWLIST),
    timeoutMs: asInt(env.ERP_MCP_TIMEOUT_MS, DEFAULTS.timeoutMs, { min: 1000, max: 120000 }),
    maxSqlRows: asInt(env.ERP_MCP_MAX_SQL_ROWS, DEFAULTS.maxSqlRows, { min: 1, max: 5000 }),
    // Dotted python path of the companion bridge. A single-file drop-in becomes
    // "<your_app>.erp_mcp_bridge"; the bundled app keeps the default.
    bridgeModule: normalizeModule(env.ERP_MCP_BRIDGE_MODULE || DEFAULTS.bridgeModule),
  };
}

export function assertCredentials(config) {
  if (!config.apiKey || !config.apiSecret) {
    const error = new Error(
      'ERP_MCP_API_KEY and ERP_MCP_API_SECRET are not set, so no authenticated call can be made.',
    );
    error.hint = 'Create an API key/secret for a dedicated API user and put both values in the environment. See .env.example.';
    throw error;
  }
}
