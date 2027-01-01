"""
Host-level endpoints for erpnext-mcp-server.

Five things the plain Frappe REST API cannot answer live on the machine, not in
the database: whether the bench processes are running, what the logs say, how old
the newest backup is, how to restart a program, and read-only SQL.

Every endpoint here requires the System Manager role, and the two mutating ones
(restart, sql) additionally require an explicit opt-in on the host. The same
guards run again inside the MCP server, so a client that talks itself into it
still cannot get past them.

Install: see bridge/README.md.
"""

import datetime
import os
import shutil
import subprocess
import time

import frappe

LOG_FILES = ("web.log", "worker.log", "schedule.log", "frappe.log", "bench.log")
MAX_LOG_LINES = 500
MAX_SQL_ROWS = 200
DEFAULT_BACKUP_THRESHOLD_HOURS = 24
BANNED_SQL_WORDS = {
    "insert", "update", "delete", "replace", "drop", "alter", "create", "truncate",
    "grant", "revoke", "rename", "call", "execute", "handler", "load_file", "outfile",
    "dumpfile", "lock", "unlock", "prepare", "flush", "kill", "shutdown", "attach",
    "detach", "pragma", "vacuum", "begin", "commit", "rollback", "savepoint",
}


# --------------------------------------------------------------------------- #
# shared helpers
# --------------------------------------------------------------------------- #

def _require_ops_user():
    frappe.only_for(("System Manager",))


def _flag(value):
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


def _mutations_allowed():
    """Mutations need an opt-in on the host itself, not only in the client."""
    if _flag(os.environ.get("ERP_MCP_ALLOW_MUTATIONS")):
        return True
    return _flag(frappe.conf.get("erp_mcp_allow_mutations"))


def _restart_allowlist():
    raw = os.environ.get("ERP_MCP_RESTART_ALLOWLIST") or frappe.conf.get("erp_mcp_restart_allowlist") or ""
    if isinstance(raw, (list, tuple)):
        return [str(item).strip() for item in raw if str(item).strip()]
    return [item.strip() for item in str(raw).split(",") if item.strip()]


def _bench_path():
    return os.path.abspath(frappe.utils.get_bench_path())


def _log_dir():
    return os.path.realpath(os.path.join(_bench_path(), "logs"))


def _backup_dir():
    return os.path.join(_bench_path(), "sites", frappe.local.site, "private", "backups")


def _supervisor_status():
    """Read `supervisorctl status` once. No supervisor installed is not an error."""
    try:
        completed = subprocess.run(
            ["supervisorctl", "status"],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    programs = []
    for line in (completed.stdout or "").splitlines():
        parts = line.split()
        if len(parts) < 2:
            continue
        programs.append({"program": parts[0], "status": parts[1], "detail": " ".join(parts[2:])})
    return programs


def _assert_read_only_sql(query):
    """Mirror of src/guard.js: one statement, SELECT/WITH only, no writing words."""
    text = str(query or "").strip()
    if not text:
        frappe.throw("query is required", frappe.ValidationError)
    if len(text) > 4000:
        frappe.throw("query is longer than 4000 characters", frappe.ValidationError)

    stripped = _strip_sql_noise(text)
    if ";" in stripped and not stripped.rstrip().endswith(";"):
        frappe.throw("only a single statement is allowed", frappe.ValidationError)
    if not stripped.lstrip("( \n\t").lower().startswith(("select", "with")):
        frappe.throw("only SELECT queries are allowed", frappe.ValidationError)

    banned = set(_words(stripped)) & BANNED_SQL_WORDS
    if banned:
        frappe.throw(
            "keyword not allowed in a read-only query: %s" % ", ".join(sorted(banned)),
            frappe.ValidationError,
        )
    return text


def _strip_sql_noise(sql):
    """Remove string literals and comments so keyword checks cannot be fooled."""
    out = []
    index = 0
    length = len(sql)
    while index < length:
        char = sql[index]
        following = sql[index + 1] if index + 1 < length else ""
        if char in ("'", '"', "`"):
            quote = char
            index += 1
            while index < length:
                if sql[index] == "\\":
                    index += 2
                    continue
                if sql[index] == quote:
                    if index + 1 < length and sql[index + 1] == quote:
                        index += 2
                        continue
                    index += 1
                    break
                index += 1
            out.append(" ")
            continue
        if char == "-" and following == "-":
            while index < length and sql[index] != "\n":
                index += 1
            out.append(" ")
            continue
        if char == "#":
            while index < length and sql[index] != "\n":
                index += 1
            out.append(" ")
            continue
        if char == "/" and following == "*":
            index += 2
            while index < length and not (
                sql[index] == "*" and index + 1 < length and sql[index + 1] == "/"
            ):
                index += 1
            index += 2
            out.append(" ")
            continue
        out.append(char)
        index += 1
    return "".join(out)


def _words(text):
    current = []
    for char in text.lower():
        if char.isalpha() or char == "_":
            current.append(char)
        elif current:
            yield "".join(current)
            current = []
    if current:
        yield "".join(current)


# --------------------------------------------------------------------------- #
# endpoints
# --------------------------------------------------------------------------- #

@frappe.whitelist(methods=["GET", "POST"])
def health():
    """Process status and site identity. Cheap enough to call often."""
    _require_ops_user()
    return {
        "site": frappe.local.site,
        "frappe_version": getattr(frappe, "__version__", None),
        "processes": _supervisor_status(),
        "server_time": frappe.utils.now(),
    }


@frappe.whitelist(methods=["GET", "POST"])
def logs(file="web.log", lines=100):
    """Tail one log file. The name is checked against a fixed list, and the
    resolved path must stay inside the bench log directory."""
    _require_ops_user()

    name = str(file or "").strip()
    if name not in LOG_FILES:
        frappe.throw(
            "Refused: %r is not an allowed log file. Allowed: %s" % (name, ", ".join(LOG_FILES)),
            frappe.PermissionError,
        )

    try:
        wanted = max(1, min(int(lines), MAX_LOG_LINES))
    except (TypeError, ValueError):
        wanted = 100

    root = _log_dir()
    path = os.path.realpath(os.path.join(root, name))
    if os.path.dirname(path) != root or not os.path.isfile(path):
        frappe.throw(
            "Refused: %r does not resolve to a file in the log directory" % name,
            frappe.PermissionError,
        )

    try:
        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            block = min(size, max(4096, wanted * 400))
            handle.seek(size - block)
            chunk = handle.read().decode("utf-8", "replace")
    except OSError as error:
        frappe.throw("Could not read %s: %s" % (name, error), frappe.ValidationError)

    tail = chunk.splitlines()[-wanted:]
    return {
        "file": name,
        "lines": tail,
        "returned": len(tail),
        "file_size_bytes": size,
        "note": None if tail else "The file is empty.",
    }


@frappe.whitelist(methods=["GET", "POST"])
def backup_status():
    """Age of the newest database backup, how many are kept, and disk space."""
    _require_ops_user()

    directory = _backup_dir()
    threshold = int(frappe.conf.get("erp_mcp_backup_threshold_hours") or DEFAULT_BACKUP_THRESHOLD_HOURS)

    if not os.path.isdir(directory):
        return {
            "newest": None,
            "count": 0,
            "age_hours": None,
            "threshold_hours": threshold,
            "disk": None,
            "note": "The site backup directory does not exist.",
        }

    entries = []
    for name in os.listdir(directory):
        if not name.endswith("-database.sql.gz"):
            continue
        full = os.path.join(directory, name)
        try:
            stat = os.stat(full)
        except OSError:
            continue
        entries.append({"file": name, "size_bytes": stat.st_size, "mtime": stat.st_mtime})

    newest = max(entries, key=lambda item: item["mtime"]) if entries else None
    disk = shutil.disk_usage(directory)

    newest_payload = None
    if newest:
        newest_payload = {
            "file": newest["file"],
            "size_bytes": newest["size_bytes"],
            "modified": datetime.datetime.fromtimestamp(newest["mtime"]).strftime("%Y-%m-%d %H:%M:%S"),
        }

    return {
        "newest": newest_payload,
        "count": len(entries),
        "age_hours": round((time.time() - newest["mtime"]) / 3600, 1) if newest else None,
        "threshold_hours": threshold,
        "disk": {
            "total_bytes": disk.total,
            "free_bytes": disk.free,
            "used_pct": round((disk.used / disk.total) * 100, 1) if disk.total else None,
        },
    }


@frappe.whitelist(methods=["POST"])
def restart(program=None):
    """Restart one supervisor program, if the host opted in and allows that name."""
    _require_ops_user()

    if not _mutations_allowed():
        frappe.throw(
            "Refused: mutations are disabled on this bridge. Set ERP_MCP_ALLOW_MUTATIONS=1 "
            "on the host (or erp_mcp_allow_mutations in site_config) to enable restarts.",
            frappe.PermissionError,
        )

    allowed = _restart_allowlist()
    name = str(program or "").strip()
    if not allowed:
        frappe.throw("Refused: ERP_MCP_RESTART_ALLOWLIST is empty on this host.", frappe.PermissionError)
    if name not in allowed:
        frappe.throw(
            "Refused: %r is not in ERP_MCP_RESTART_ALLOWLIST (allowed: %s)" % (name, ", ".join(allowed)),
            frappe.PermissionError,
        )

    try:
        completed = subprocess.run(
            ["sudo", "-n", "supervisorctl", "restart", name],
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError) as error:
        return {"program": name, "status": "failed", "output": str(error)}

    output = ((completed.stdout or "") + (completed.stderr or "")).strip()[:2000]
    return {
        "program": name,
        "status": "restarted" if completed.returncode == 0 else "failed",
        "returncode": completed.returncode,
        "output": output,
    }


@frappe.whitelist(methods=["POST"])
def sql(query=None, limit=100):
    """Run one guarded SELECT. The query is checked here as well as in the MCP
    server, because this endpoint is the one that reaches the database."""
    _require_ops_user()

    if not _mutations_allowed():
        frappe.throw(
            "Refused: the sql endpoint is disabled. Set ERP_MCP_ALLOW_MUTATIONS=1 on the host "
            "(or erp_mcp_allow_mutations in site_config) to enable it.",
            frappe.PermissionError,
        )

    statement = _assert_read_only_sql(query)

    try:
        cap = max(1, min(int(limit), MAX_SQL_ROWS))
    except (TypeError, ValueError):
        cap = min(100, MAX_SQL_ROWS)

    rows = frappe.db.sql(statement, as_dict=True)
    truncated = len(rows) > cap
    rows = rows[:cap]
    columns = list(rows[0].keys()) if rows else []
    return {
        "columns": columns,
        "rows": [[row.get(column) for column in columns] for row in rows],
        "row_count": len(rows),
        "truncated": truncated,
    }
