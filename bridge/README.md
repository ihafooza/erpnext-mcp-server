# The companion bridge

Five of the nine tools need facts that live on the host, not in the database: whether the bench processes are running, what is in the logs, how old the last backup is, how to restart a program, and read-only SQL. Frappe's REST API cannot answer those, so the bridge adds five whitelisted endpoints.

It is one file, `erp_mcp/api.py`, and it needs nothing beyond Frappe.

## Install

Pick one of the two routes.

### A. As its own app (keeps the default module path)

```bash
cd /path/to/frappe-bench
cp -r /path/to/erpnext-mcp-server/bridge/erp_mcp apps/erp_mcp
echo "erp_mcp" >> sites/apps.txt
bench --site erp.example.com install-app erp_mcp
bench restart
```

The endpoints are then at `erp_mcp.api.*`, which is what `ERP_MCP_BRIDGE_MODULE` defaults to.

### B. As a file in an app you already have

```bash
cp /path/to/erpnext-mcp-server/bridge/erp_mcp/api.py \
   /path/to/frappe-bench/apps/<your_app>/<your_app>/erp_mcp_bridge.py
bench restart
```

Then set the module path in the MCP server's environment:

```
ERP_MCP_BRIDGE_MODULE=<your_app>.erp_mcp_bridge
```

Check it from the bench:

```bash
bench --site erp.example.com execute erp_mcp.api.health
```

## Permissions

Every endpoint calls `frappe.only_for(("System Manager",))`, so the API user needs that role. If you would rather not give an assistant System Manager, the honest alternative is not installing the bridge and using only `orders`, `catalog` and `alerts`.

## Turning on the mutating endpoints

`restart` and `sql` are refused by default on **both** sides. To enable them, do all three:

1. Set `ERP_MCP_ALLOW_MUTATIONS=1` in the MCP server's environment.
2. Set it on the host too, in `sites/<site>/site_config.json`:

   ```json
   {
     "erp_mcp_allow_mutations": 1,
     "erp_mcp_restart_allowlist": ["frappe-web", "frappe-worker-default"],
     "erp_mcp_backup_threshold_hours": 24
   }
   ```

   (Environment variables `ERP_MCP_ALLOW_MUTATIONS` and `ERP_MCP_RESTART_ALLOWLIST` work as well, if the bench processes see them.)

3. For `restart`, give the bench user permission to run `supervisorctl restart` without a password:

   ```
   # /etc/sudoers.d/erp-mcp
   erpnext_user ALL=(root) NOPASSWD: /usr/bin/supervisorctl restart frappe-web, /usr/bin/supervisorctl restart frappe-worker-default
   ```

   List each program separately. A wildcard there hands away the whole supervisor.

## What each endpoint does

| Endpoint | Reads / does | Guard |
| --- | --- | --- |
| `health()` | `supervisorctl status`, site name, Frappe version | System Manager |
| `logs(file, lines)` | Tails one log file in `logs/` | Fixed file list, resolved path must stay inside `logs/`, max 500 lines |
| `backup_status()` | Newest `-database.sql.gz` in the site backup directory, count, disk | System Manager |
| `restart(program)` | `sudo -n supervisorctl restart <program>` | System Manager + mutations flag + allowlist, on the host |
| `sql(query, limit)` | `frappe.db.sql` with `as_dict` | System Manager + mutations flag + SELECT-only guard, max 200 rows |

## Notes

- `logs` reads the bench-wide `logs/` directory, which is where `web.log`, `worker.log` and `schedule.log` live on a standard bench.
- `backup_status` looks in `sites/<site>/private/backups`. A bench with a custom backup path will report no backups rather than the wrong ones.
- `sql` returns rows as arrays plus a column list, capped at 200 rows. Values are whatever the database returns; datetimes are serialized by Frappe's JSON encoder.
- Nothing here writes to the database. The only side effect in the whole bridge is the supervisor restart.
