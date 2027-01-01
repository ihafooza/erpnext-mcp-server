import { assertCredentials } from './config.js';
import { readableServerMessage } from './util.js';

export class FrappeError extends Error {
  constructor(message, { status, path, hint, detail } = {}) {
    super(message);
    this.name = 'FrappeError';
    this.status = status;
    this.path = path;
    this.hint = hint;
    this.detail = detail;
  }
}

const trim = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * A very small Frappe REST client. Only two things happen here: build a URL and
 * turn a failed response into a sentence a human can act on. The API secret is
 * never echoed back, not even inside error text.
 */
export function createFrappeClient(config, fetchImpl = globalThis.fetch) {
  const base = String(config.url || '').replace(/\/+$/, '');
  const doFetch = fetchImpl ?? globalThis.fetch;

  async function call(path, { method = 'GET', query, body, auth = true } = {}) {
    if (auth) assertCredentials(config);

    const url = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }

    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) headers.Authorization = `token ${config.apiKey}:${config.apiSecret}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    let response;
    try {
      response = await doFetch(url.toString(), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      const reason =
        error?.name === 'AbortError'
          ? `timed out after ${config.timeoutMs} ms`
          : error?.cause?.code || error?.code || error?.message || 'connection failed';
      throw new FrappeError(`Could not reach ${config.site} at ${base} (${reason}).`, {
        path,
        hint: 'Check ERP_MCP_URL, that the site is running, and that this machine can reach it (VPN if the site is private).',
      });
    } finally {
      clearTimeout(timer);
    }

    const raw = await response.text();
    let payload = null;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      const serverMessage = readableServerMessage(
        payload?._server_messages ?? payload?.exception ?? payload?.message,
      );
      const hint =
        response.status === 401 || response.status === 403
          ? 'The API user is missing, disabled, or lacks the role for this document. Check ERP_MCP_API_KEY / ERP_MCP_API_SECRET and the user\'s roles.'
          : response.status === 404
            ? 'The endpoint or document was not found. On older Frappe versions some doctypes used here do not exist; the tool says so instead of failing silently.'
            : undefined;
      throw new FrappeError(
        `${response.status} ${response.statusText || 'error'} from ${path}${serverMessage ? `: ${trim(serverMessage, 300)}` : ''}`,
        { status: response.status, path, hint },
      );
    }

    return payload;
  }

  return {
    base,
    config,
    get: (path, query) => call(path, { query }),
    post: (path, body) => call(path, { method: 'POST', body }),
    method: (name, body, query) =>
      call(`/api/method/${name}`, { method: body === undefined ? 'GET' : 'POST', body, query }),
    ping: () => call('/api/method/ping', { auth: false }),
    /** Reads a doctype list with an explicit field list. Never selects `*`. */
    list: (doctype, { fields, filters, orFilters, orderBy, limit } = {}) =>
      call(`/api/resource/${encodeURIComponent(doctype)}`, {
        query: {
          fields: fields ? JSON.stringify(fields) : undefined,
          filters: filters ? JSON.stringify(filters) : undefined,
          or_filters: orFilters ? JSON.stringify(orFilters) : undefined,
          order_by: orderBy,
          limit_page_length: limit,
        },
      }),
    /** Reads one document by name. */
    doc: (doctype, name, fields) =>
      call(`/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`, {
        query: fields ? { fields: JSON.stringify(fields) } : undefined,
      }),
  };
}
