"""Serialize Harbor revisions and dispatch grants for one local project copy."""
import sqlite3
from contextlib import contextmanager, closing
from pathlib import Path
from threading import local

from . import workpoint
from .service import ServiceError

_held = local()


@contextmanager
def coordination_lock(db):
    path = Path(db).resolve() / "coordination-gate.sqlite3"
    held = getattr(_held, "paths", set())
    if path in held:
        yield
        return
    for entry in (path, *(path.with_name(path.name + s) for s in ("-journal", "-wal", "-shm"))):
        if entry.exists() or entry.is_symlink():
            if workpoint._regular(entry).st_nlink != 1:
                raise ServiceError("INTEGRITY", "Unsafe coordination gate")
    # SQLite's OS lock releases if the owning process exits. No PID expiry or lock stealing.
    with closing(sqlite3.connect(str(path), isolation_level=None, timeout=20)) as conn:
        try:
            conn.execute("BEGIN IMMEDIATE")
        except sqlite3.Error as exc:
            raise ServiceError("BUSY", "A different process is updating this project") from exc
        _held.paths = held | {path}
        try:
            yield
        finally:
            _held.paths = held
            conn.rollback()
