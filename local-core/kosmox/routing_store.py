"""Conversation routing records in an independent project SQLite store."""
import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from . import workpoint
from .service import ServiceError


NAME = "conversation-routing-v1.sqlite3"
SCHEMA_VERSION = 1
DDL = (
    """CREATE TABLE routing_records (
        seq INTEGER PRIMARY KEY, project TEXT NOT NULL, copy TEXT NOT NULL,
        work TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
        UNIQUE(project, copy, work, kind, id))""",
    """CREATE TABLE routing_requests (
        project TEXT NOT NULL, copy TEXT NOT NULL, work TEXT NOT NULL,
        actor TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL,
        receipt TEXT NOT NULL, PRIMARY KEY(project, copy, work, actor, request))""",
)


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


class Store:
    def __init__(self, connection, scope):
        self.conn = connection
        self.scope = scope
        self.keys = tuple(scope[key] for key in ("project_id", "copy_id", "work_id"))

    def rows(self, kind):
        if self.conn is None:
            return []
        rows = self.conn.execute(
            "SELECT body FROM routing_records WHERE project=? AND copy=? AND work=? AND kind=? ORDER BY seq",
            (*self.keys, kind),
        )
        return [json.loads(row[0]) for row in rows]

    def get(self, kind, identity, *, required=True):
        row = self.conn.execute(
            "SELECT body FROM routing_records WHERE project=? AND copy=? AND work=? AND kind=? AND id=?",
            (*self.keys, kind, identity),
        ).fetchone() if self.conn is not None else None
        if row:
            return json.loads(row[0])
        if required:
            raise ServiceError("NOT_FOUND", f"{kind} unavailable in this Work")
        return None

    def put(self, kind, identity, body):
        self.conn.execute(
            """INSERT INTO routing_records (project,copy,work,kind,id,body) VALUES (?,?,?,?,?,?)
               ON CONFLICT(project,copy,work,kind,id) DO UPDATE SET body=excluded.body""",
            (*self.keys, kind, identity, _json(body)),
        )
        return body

    def replay(self, actor, request, fingerprint):
        row = self.conn.execute(
            "SELECT fingerprint,receipt FROM routing_requests WHERE project=? AND copy=? AND work=? AND actor=? AND request=?",
            (*self.keys, actor, request),
        ).fetchone()
        if row is None:
            return None
        if row[0] != fingerprint:
            raise ServiceError("CONFLICT", "Request already recorded a different routing command")
        return json.loads(row[1])

    def remember(self, actor, request, fingerprint, receipt):
        self.conn.execute("INSERT INTO routing_requests VALUES(?,?,?,?,?,?,?)",
                          (*self.keys, actor, request, fingerprint, _json(receipt)))


def open_store(db, write):
    path = db / NAME
    for file in (path, *(path.with_name(path.name + suffix) for suffix in ("-journal", "-wal", "-shm"))):
        if file.exists() or file.is_symlink():
            try:
                if workpoint._regular(file).st_nlink != 1:
                    raise ValueError("Multiple storage links")
            except (ValueError, OSError) as exc:
                raise ServiceError("INTEGRITY", "Invalid conversation routing store") from exc
    if not path.exists() and not write:
        return None
    name = str(path.absolute())
    if name.startswith("\\\\?\\UNC\\"):
        name = "\\\\" + name[8:]
    elif name.startswith("\\\\?\\"):
        name = name[4:]
    uri = Path(name).as_uri() + ("?mode=rwc" if write else "?mode=ro")
    try:
        conn = sqlite3.connect(uri, uri=True, isolation_level=None, timeout=20)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version == 0 and write:
                for statement in DDL:
                    conn.execute(statement)
                conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
                version = SCHEMA_VERSION
            if version not in (0, SCHEMA_VERSION):
                raise ServiceError("UNSUPPORTED_VERSION", "Conversation routing store uses another schema version")
            if not version:
                conn.close()
                return None
            return conn
        except BaseException:
            conn.close()
            raise
    except sqlite3.Error as exc:
        raise ServiceError("STORE_UNAVAILABLE", "Conversation routing store unavailable. Retry the same request") from exc


@contextmanager
def transaction(db, scope, *, write):
    conn = open_store(db, write)
    try:
        yield Store(conn, scope)
        if write:
            conn.commit()
    except sqlite3.Error as exc:
        raise ServiceError("STORE_UNAVAILABLE", "Conversation routing store unavailable. Retry the same request") from exc
    finally:
        if conn is not None:
            conn.close()
