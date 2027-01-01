# erpnext-mcp-server

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant look at a live Frappe/ERPNext site without a browser login: is it up, what is failing, what the logs say, what came in today, what is in stock, when the last backup ran, and which programs are down.

It is read-only by default. The two tools that can change something, `restart` and `sql`, refuse to run until the operator turns them on **on the server host**.

```
health          site up? database? credentials? bench processes?
diagnose        one call, every check, a ranked list of what is wrong
logs            tail web.log / worker.log / schedule.log / frappe.log / bench.log
orders          recent Sales Orders, fixed small field set
catalog         item lookup and stock per warehouse
backup_status   newest database backup age, count, free disk
alerts          open faults: failed checks, stale backup, Error Log, failed jobs
restart         restart one allowlisted supervisor program   (opt-in)
sql             one guarded SELECT                           (opt-in)
```

## The problem it solves

Supporting an ERPNext install usually means an SSH session, three browser tabs, and a person who knows which log to open. An assistant can help with that only if it can reach the same facts. This server exposes those facts as nine tools, with a boundary that is enforced in code rather than in a prompt.

## Security model

The point of this repo is the boundary, so it is worth being precise about what it does and does not do.

**Read-only by default.** Seven of the nine tools only read. `restart` and `sql` answer with a refusal unless `ERP_MCP_ALLOW_MUTATIONS=1` is set in the server's environment. The refusal happens before any HTTP request is made.

**`sql` is opt-in even though it cannot write.** A single `SELECT` can read every customer record on the site. Read-only is not the same as harmless, so it sits behind the same switch as `restart`.

**Two gates on `restart`.** Mutations must be enabled *and* the program must appear in `ERP_MCP_RESTART_ALLOWLIST`. The bridge on the host repeats both checks against its own environment, so a client that talks itself into restarting something still cannot.

**The SQL guard runs twice.** `src/guard.js` strips string literals and comments, then requires a single statement starting with `SELECT` or `WITH` and rejects a list of writing keywords (`insert`, `update`, `delete`, `drop`, `into outfile`, `for update`, `call`, ...). The bridge repeats the check in Python before the query reaches the database.

**Log names are an allowlist.** Five names, checked in the server and again in the bridge, where the resolved path must stay inside the bench `logs/` directory. `../../etc/passwd` is rejected before a request is sent.

**Reads are field-limited.** `orders` asks for eight named fields; it never returns line items, addresses, contact details or attachments. No tool returns a password hash, a token, or a file from the site.

**Least privilege on the site.** Both the REST API and the bridge require a dedicated API user with the System Manager role and no usable password. The bridge endpoints each call `frappe.only_for(("System Manager",))`.

**No secrets in output.** The API secret is never echoed in a result or an error message; only the status code, the path and Frappe's own message are returned.

What this does **not** do: stop an operator who already has database credentials and a shell. The guards exist to make an assistant's mistakes and a client's bad ideas impossible, not to defend the site from its own administrator. See [Limitations](#limitations).

## Requirements

- Node.js 20 or newer.
- A Frappe/ERPNext v14 or v15 site you can reach over HTTP(S).
- Optional, for `logs`, `backup_status`, process checks and the mutating tools: the small companion app in [`bridge/`](bridge/README.md), installed on the host that runs the bench.

The four data tools (`health` partly, `orders`, `catalog`, `alerts`) work against the plain Frappe REST API with nothing installed on the site.

## Install

```bash
git clone https://github.com/ihafooza/erpnext-mcp-server.git
cd erpnext-mcp-server
npm install
cp .env.example .env      # then edit it
```

Create an API user and its keys on the site:

```bash
bench --site erp.example.com console
# >>> user = frappe.get_doc({"doctype": "User", "email": "erp-mcp@example.com",
# ...   "first_name": "ERP MCP", "send_welcome_email": 0})
# >>> user.insert()
# >>> user.add_roles("System Manager")
# >>> frappe.db.commit()
bench --site erp.example.com execute frappe.core.doctype.user.user.generate_keys \
  --args '["erp-mcp@example.com"]'
```

Put the key and secret in `.env`, then start it:

```bash
node --env-file=.env src/index.js     # or: npm start (reads the environment you export)
```

The server speaks MCP over stdio and prints one line to stderr when it is ready. stdout belongs to the protocol.

## Client configuration

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "erpnext": {
      "command": "node",
      "args": ["/absolute/path/to/erpnext-mcp-server/src/index.js"],
      "env": {
        "ERP_MCP_URL": "https://erp.example.com",
        "ERP_MCP_SITE": "erp.example.com",
        "ERP_MCP_API_KEY": "your_api_key",
        "ERP_MCP_API_SECRET": "your_api_secret",
        "ERP_MCP_ALLOW_MUTATIONS": "0"
      }
    }
  }
}
```

Cursor (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "erpnext": {
      "command": "node",
      "args": ["/absolute/path/to/erpnext-mcp-server/src/index.js"],
      "env": {
        "ERP_MCP_URL": "https://erp.example.com",
        "ERP_MCP_SITE": "erp.example.com",
        "ERP_MCP_API_KEY": "your_api_key",
        "ERP_MCP_API_SECRET": "your_api_secret",
        "ERP_MCP_ALLOW_MUTATIONS": "0"
      }
    }
  }
}
```

Both examples are in [`examples/`](examples). Use an absolute path for `args`; clients do not run in this directory.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `ERP_MCP_URL` | `http://erp.example.com` | Base URL of the site. `http://127.0.0.1:8000` for a local bench. |
| `ERP_MCP_SITE` | host of the URL | Site name, used in messages. Not a URL. |
| `ERP_MCP_API_KEY` | none | API key of the dedicated API user. |
| `ERP_MCP_API_SECRET` | none | API secret. |
| `ERP_MCP_ALLOW_MUTATIONS` | `0` | `1` unlocks `restart` and `sql`. |
| `ERP_MCP_RESTART_ALLOWLIST` | empty | Comma-separated supervisor programs `restart` may touch. Empty means none. |
| `ERP_MCP_TIMEOUT_MS` | `15000` | Per-request timeout. |
| `ERP_MCP_MAX_SQL_ROWS` | `200` | Hard ceiling on rows returned by `sql`. |
| `ERP_MCP_BRIDGE_MODULE` | `erp_mcp.api` | Dotted python path of the bridge module. |

Every default is a placeholder. Nothing in this repository points at a real host.

## Tools

### `health`
No parameters. Four independent checks: the site answers `/api/method/ping`, the credentials work, the database answers a trivial read, and the supervisor programs are running. The last one needs the bridge; without it the check reports `unknown` rather than pretending.

```json
{
  "ok": false,
  "summary": "2 ok, 1 warning, 1 failing, 0 unknown",
  "checks": [
    { "id": "site", "status": "ok", "detail": "pong from /api/method/ping" },
    { "id": "processes", "status": "fail", "detail": "not running: frappe-worker-default (FATAL)" }
  ]
}
```

### `diagnose`
No parameters. Runs `health`, `backup_status`, the Error Log and the Scheduler Log, then returns one ranked list. This is the call to make first when something looks wrong.

```json
{
  "verdict": "Broken: users are likely unable to work",
  "findings": [
    { "rank": 1, "severity": "critical", "area": "health",
      "problem": "Bench processes: not running: frappe-worker-default (FATAL)",
      "next_step": "Restart the affected supervisor programs and read worker.log." }
  ],
  "next_action": "Restart the affected supervisor programs and read worker.log."
}
```

### `logs`
| Parameter | Type | Default | Notes |
| --- | --- | --- | --- |
| `file` | enum | `web.log` | One of `web.log`, `worker.log`, `schedule.log`, `frappe.log`, `bench.log`. |
| `lines` | int 1–500 | `100` | Lines taken from the end of the file. |
| `filter` | string | none | Case-insensitive substring filter applied to the tail. |

Needs the bridge. Paths and traversal sequences are rejected before any request.

### `orders`
| Parameter | Type | Default | Notes |
| --- | --- | --- | --- |
| `limit` | int 1–100 | `20` | Rows to return. |
| `status` | string | none | Exact status, e.g. `To Deliver and Bill`. |
| `customer` | string | none | Customer name fragment. |
| `since` | `YYYY-MM-DD` | none | Transaction date on or after this day. |

Returns `name`, `transaction_date`, `delivery_date`, `customer`, `customer_name`, `grand_total`, `currency`, `status`, `docstatus`. Line items and addresses are not selected.

### `catalog`
| Parameter | Type | Default | Notes |
| --- | --- | --- | --- |
| `item_code` | string | none | Exact item, returns one item. |
| `query` | string | none | Fragment matched against item code and item name. |
| `limit` | int 1–50 | `10` | Items returned in a search. |
| `with_stock` | boolean | `true` | Include `Bin` rows per warehouse. |

Pass `item_code` or `query`; one of them is required.

### `backup_status`
No parameters. Newest `-database.sql.gz` in the site backup directory: age in hours, size, how many are kept, free disk. Verdict is `ok`, `warn` (older than the threshold, default 24h) or `critical` (older than twice the threshold, or no backup at all). Needs the bridge.

### `alerts`
| Parameter | Type | Default | Notes |
| --- | --- | --- | --- |
| `hours` | int 1–720 | `24` | Window for Error Log and Scheduler Log. |
| `limit` | int 1–50 | `10` | Max entries read per source. |

Each fault carries `severity` (`critical`, `high`, `medium`, `low`) and the area it came from. A source that does not exist on this Frappe version is listed under `sources_unavailable` instead of being counted as healthy.

### `restart`
| Parameter | Type | Notes |
| --- | --- | --- |
| `program` | string, required | Supervisor program name, must be in `ERP_MCP_RESTART_ALLOWLIST`. |

Refused unless `ERP_MCP_ALLOW_MUTATIONS=1`. Calls `supervisorctl restart <program>` on the host through the bridge, which needs a sudoers rule (see [bridge/README.md](bridge/README.md)).

### `sql`
| Parameter | Type | Notes |
| --- | --- | --- |
| `query` | string, required | One `SELECT` or `WITH ... SELECT`. |
| `limit` | int, optional | Rows to return, capped by `ERP_MCP_MAX_SQL_ROWS`. |

Refused unless `ERP_MCP_ALLOW_MUTATIONS=1`, and refused again if the statement is not a single SELECT. Returns `columns`, `rows`, `row_count`, `truncated`.

## The bridge

Frappe's REST API knows about documents. It does not know whether the worker process is alive, what is in `web.log`, or how old the last backup is. Those live on the machine, so five small endpoints do that work:

| Endpoint | Used by |
| --- | --- |
| `erp_mcp.api.health` | `health`, `diagnose`, `alerts` |
| `erp_mcp.api.logs` | `logs` |
| `erp_mcp.api.backup_status` | `backup_status`, `diagnose`, `alerts` |
| `erp_mcp.api.restart` | `restart` |
| `erp_mcp.api.sql` | `sql` |

It is one Python file, [`bridge/erp_mcp/api.py`](bridge/erp_mcp/api.py), about 360 lines, with no dependencies beyond Frappe. Installation takes two minutes and is described in [bridge/README.md](bridge/README.md). Without it the server still works; the five tools that need it say plainly that the bridge is missing.

## Tests

```bash
npm test
```

55 tests, `node:test` only, no site and no network: every HTTP call goes through a mocked `fetch` that records what was asked for.

They cover the happy path of each of the nine tools, `tools/list` with no configuration at all, a site that refuses to answer, a site that answers 403, a missing bridge, and the parts that matter most:

- `restart` refused with mutations off, with an empty allowlist, and for a program outside the allowlist, with zero requests sent in each case;
- `sql` refused with mutations off, and with mutations on still refusing `INSERT`, `DELETE`, `DROP`, two statements, `SELECT ... FOR UPDATE`, `SELECT ... INTO OUTFILE` and a writing CTE;
- `sql` accepting a real SELECT and clamping the row limit to `ERP_MCP_MAX_SQL_ROWS`;
- a writing word inside a string literal not tripping the guard;
- `logs` rejecting `../../etc/passwd`, `/etc/passwd`, `web.log/../../secret` and `logs/web.log` with zero requests sent;
- an API secret never appearing in an error message;
- configuration: placeholder defaults, the mutation flag accepting only explicit truthy values, the allowlist being split and trimmed, and a bad bridge module path failing at startup.

## Layout

```
src/
  index.js           stdio entry point
  server.js          wires the nine tools
  config.js          environment parsing, placeholder defaults
  http.js            Frappe REST client, error mapping
  guard.js           log-name allowlist, SQL guard
  tool-kit.js        result shape
  tools/             one file per tool
bridge/erp_mcp/      companion Frappe app (python)
test/                node:test suites and the fetch mock
examples/            Claude Desktop and Cursor config files
.github/workflows/   runs the tests on Node 20 and 22
```

## Limitations

Being straight about them:

- **The SQL guard is a keyword denylist over stripped text, not a SQL parser.** It will occasionally refuse a legitimate query (a column literally named `update`) and it cannot prove a query is cheap. It stops accidents and casual misuse; it is not a sandbox.
- **`sql` has no row-level permission model.** It runs as the site's database user. If that matters on your site, leave `ERP_MCP_ALLOW_MUTATIONS=0`.
- **No pagination.** `orders` and `catalog` return a page, not a total. There is no `offset`.
- **One site per process.** Two sites means two server entries with different environments.
- **Token auth only.** No OAuth, no per-user identity: every call is the API user.
- **Version drift.** Written against Frappe v15. On v14 the `Scheduler Log` doctype may not exist (reported as unavailable) and a few fields differ.
- **The bridge is Linux-shaped.** It uses `supervisorctl`, `sudo -n`, `shutil.disk_usage` and the standard bench directory layout. It has not been tested on Windows, and a bench with a custom backup path will report no backups.
- **`restart` needs a sudoers entry** for `supervisorctl`, otherwise it returns the sudo error and changes nothing.
- **No write tools.** Nothing creates or edits a document. That is deliberate; a write tool is a different threat model.
- **The bridge was tested by hand against Frappe v15, not by an automated suite.** Its guards are mirrored in `src/guard.js`, which is covered by the tests above.

## License

MIT. See [LICENSE](LICENSE).
