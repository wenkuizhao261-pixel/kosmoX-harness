"""Connection-owned local jobs for the registered Floquet operation."""
from __future__ import annotations

import os
from heapq import nlargest
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Lock, Thread

from . import core, service


OPERATIONS = {"job.submit", "job.read", "job.cancel", "job.list"}


class _WindowsChildren:
    """Windows closes our non-inheritable Job Object even when the host is killed."""

    def __init__(self):
        import ctypes as c
        from ctypes import wintypes as w

        class Limits(c.Structure):
            _fields_ = [
                ("process_time", c.c_longlong), ("job_time", c.c_longlong), ("flags", w.DWORD),
                ("min_working_set", c.c_size_t), ("max_working_set", c.c_size_t),
                ("active_processes", w.DWORD), ("affinity", c.c_size_t),
                ("priority", w.DWORD), ("scheduling", w.DWORD),
            ]

        class Extended(c.Structure):
            _fields_ = [("basic", Limits), ("io", c.c_ulonglong * 6), ("memory", c.c_size_t * 4)]

        self.kernel = c.WinDLL("kernel32", use_last_error=True)
        self.kernel.CreateJobObjectW.argtypes = [w.LPVOID, w.LPCWSTR]
        self.kernel.CreateJobObjectW.restype = w.HANDLE
        self.kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, w.LPVOID, w.DWORD]
        self.kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
        self.kernel.CloseHandle.argtypes = [w.HANDLE]
        self.handle = self.kernel.CreateJobObjectW(None, None)
        if not self.handle:
            raise c.WinError(c.get_last_error())
        limits = Extended()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not self.kernel.SetInformationJobObject(self.handle, 9, c.byref(limits), c.sizeof(limits)):
            error = c.WinError(c.get_last_error())
            self.close()
            raise error

    def assign(self, process):
        import ctypes as c
        if not self.kernel.AssignProcessToJobObject(self.handle, int(process._handle)):
            raise c.WinError(c.get_last_error())

    def close(self):
        if self.handle:
            self.kernel.CloseHandle(self.handle)
            self.handle = None


def _publish(directory, record):
    with TemporaryDirectory(dir=directory.parent, prefix="job-stage-") as temp:
        stage = Path(temp) / "record"
        stage.mkdir()
        core.write_record(stage / "record.json", record)
        return core.publish_dir(stage, directory)


def _matches_run(job, receipt):
    args = job["args"]
    return (
        receipt["work_id"] == job["work_id"]
        and receipt.get("session_ref") == job["session_ref"]
        and receipt.get("agreement_ref") == job.get("agreement_ref")
        and receipt["input"]["artifact_id"] == args["artifact_id"]
        and receipt["input"]["revision"] == args["revision"]
        and receipt["input"]["selection"] == {"harmonic": args["harmonic"], "polarization": args["polarization"]}
    )


class JobManager:
    """One manager per host stdio connection. Scope and session are supplied by its caller."""

    def __init__(self, project):
        self.project = Path(project).resolve()
        self.children = {}
        self.lock = Lock()
        self.closed = False
        self.group = None

    def _submit(self, db, project, work, args, actor, origin):
        required = {"work_id", "request_id", "artifact_id", "revision", "harmonic"}
        if not required <= args.keys() or set(args) - required - {"polarization","step_id","agreement_revision"}:
            raise service.ServiceError("INVALID_ARGUMENT", "Incorrect job arguments")
        request_id = service._text(args["request_id"], "request_id", 128)
        pol = args.get("polarization", "all")
        if type(args["harmonic"]) is not int or not -16 <= args["harmonic"] <= 16 or pol not in ("all", "TE", "TM"):
            raise service.ServiceError("INVALID_ARGUMENT", "Unsupported harmonic or polarization")
        service._scope_input(db, project, args["artifact_id"], args["revision"])
        if origin is not None:
            origin = service._origin(work, project["project_id"], args["work_id"], origin)
            if actor != "harness:" + origin["runtime"]:
                raise service.ServiceError("CONFLICT", "Unexpected session owner")
        fixed = {**args, "request_id": request_id, "polarization": pol}
        identity = core.request_run_id(project["project_id"], actor, request_id)
        jobs = db / "local-jobs"
        jobs.mkdir(exist_ok=True)
        location = jobs / identity
        entry = {
            "schema": "kosmox.local-job/1", "project_id": project["project_id"], "work_id": args["work_id"],
            "job_id": identity, "run_id": identity, "actor": actor, "session_ref": origin,
            "args": fixed, "submitted_at": core.now(),
        }
        agreement_ref = service.run_agreement(self.project, args, actor)
        if agreement_ref is not None:
            entry["agreement_ref"] = agreement_ref
        # The synchronous and background transports share one scientific request namespace.
        claim = db / "requests" / identity / "request.json"
        if claim.is_file() and not _matches_run(entry, core.read_record(claim)):
            raise service.ServiceError("CONFLICT", "Request already belongs to a different scientific operation")
        if not _publish(location, entry):
            saved = core.read_record(location / "record.json")
            if any(saved[key] != entry[key] for key in ("project_id", "work_id", "actor", "session_ref", "args")):
                raise service.ServiceError("CONFLICT", "Request already belongs to a different job")
            return self._status(location, saved)

        try:
            if os.name == "nt" and self.group is None:
                self.group = _WindowsChildren()
            child = subprocess.Popen(
                [sys.executable, "-B", "-m", "kosmox.jobs", str(self.project), identity],
                stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                close_fds=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            self.children[identity] = child
            # No scientific work starts until the OS lifetime guard is installed.
            if self.group is not None:
                self.group.assign(child)
            child.stdin.write(b"go\n")
            child.stdin.flush()
        except (OSError, ValueError) as exc:
            self._end(location, entry, "failed_to_start")
            raise service.ServiceError("JOB_START_FAILED", "Local worker could not start") from exc
        return self._status(location, entry)

    def _status(self, location, entry):
        job = entry["job_id"]
        child = self.children.get(job)
        owned = child is not None and child.poll() is None
        if child is not None and not owned:
            child.stdin.close()
            self.children.pop(job)
        stopped = location / "exit" / "record.json"
        worker_error = location / "error" / "record.json"
        # A committed scientific terminal outcome wins races with a stop request.
        try:
            run = service.dispatch(self.project, "run.get", {"work_id": entry["work_id"], "run_id": entry["run_id"]})
        except service.ServiceError as exc:
            if exc.code != "NOT_FOUND":
                raise
            run = None
        if run is not None and not _matches_run(entry, run):
            return {key: entry[key] for key in ("project_id", "work_id", "job_id", "run_id", "submitted_at")} | {
                "status": "failed", "can_cancel": False, "run": None,
                "error": "Scientific request conflicts with an existing operation",
            }
        if run is not None and run["status"] in ("succeeded", "failed"):
            status = run["status"]
        elif stopped.is_file():
            status = core.read_record(stopped)["status"]
        elif worker_error.is_file():
            status = "failed"
        else:
            status = "running" if owned else "unknown"
        return {key: entry[key] for key in ("project_id", "work_id", "job_id", "run_id", "submitted_at")} | {
            "status": status, "can_cancel": owned and status == "running", "run": run,
            **({"error": core.read_record(worker_error)["message"]} if worker_error.is_file() else {}),
        }

    def _end(self, location, entry, reason):
        identity = entry["job_id"]
        process = self.children.get(identity)
        if process is not None:
            if process.poll() is not None:
                process.stdin.close()
                self.children.pop(identity)
                return  # Its own terminal receipt, or unknown if the worker died independently.
            else:
                # This handle belongs to this connection. Never kill by a stored PID.
                process.stdin.close()
                try:
                    process.wait(timeout=0.8)
                except subprocess.TimeoutExpired:
                    process.kill()
            process.wait(timeout=10)
            process.stdin.close()
            self.children.pop(identity)
        _publish(location / "exit", {"status": reason, "observed_at": core.now()})

    def _list(self, db, project, work_id):
        def matching():
            for item in (db / "local-jobs").glob("*/record.json"):
                if len(item.parent.name) != 32 or item.parent.is_symlink() or item.parent.is_junction():
                    continue
                entry = core.read_record(item)
                if entry.get("work_id") != work_id:
                    continue
                if entry.get("project_id") != project["project_id"] or entry.get("job_id") != item.parent.name:
                    raise service.ServiceError("INTEGRITY", "Saved job does not match its project")
                yield item.parent, entry

        recent = nlargest(101, matching(), key=lambda row: (row[1]["submitted_at"], row[1]["job_id"]))
        rows = []
        for location, entry in recent[:100]:
            state = self._status(location, entry)
            rows.append({k: v for k, v in state.items() if k != "run"})
        return {"project_id": project["project_id"], "work_id": work_id,
                "jobs": rows, "truncated": len(recent) > len(rows)}

    def call(self, op, args, *, actor="local-user", session_origin_ref=None):
        with self.lock:
            if self.closed:
                raise service.ServiceError("CLOSED", "Local execution connection is closed")
            if not isinstance(args, dict) or "work_id" not in args:
                raise service.ServiceError("INVALID_ARGUMENT", "A work_id is required")
            db, project = core.open_project(self.project)
            work = service._scope_work(db, project, args["work_id"])
            if op == "job.submit":
                return self._submit(db, project, work, args, actor, session_origin_ref)
            if op == "job.list" and set(args) == {"work_id"}:
                return self._list(db, project, args["work_id"])
            if op not in ("job.read", "job.cancel") or set(args) != {"work_id", "job_id"}:
                raise service.ServiceError("INVALID_ARGUMENT", "Unknown job or incorrect arguments")
            location = db / "local-jobs" / core.checked_id(args["job_id"], 32)
            file = location / "record.json"
            if not file.is_file():
                raise service.ServiceError("NOT_FOUND", "Job unavailable in this Work")
            entry = core.read_record(file)
            if (entry["work_id"], entry["project_id"], entry["job_id"]) != (
                    args["work_id"], project["project_id"], args["job_id"]):
                raise service.ServiceError("NOT_FOUND", "Job unavailable in this Work")
            current = self._status(location, entry)
            if op == "job.cancel" and current["can_cancel"]:
                self._end(location, entry, "cancelled")
                current = self._status(location, entry)
            return current

    def close(self):
        with self.lock:
            if self.closed:
                return
            self.closed = True
            try:
                for job in list(self.children):
                    location = self.project / ".kosmox" / "local-jobs" / job
                    record = core.read_record(location / "record.json")
                    self._end(location, record, "interrupted")
            finally:
                if self.group is not None:
                    self.group.close()


def _worker(folder, identity):
    # A worker that was started just before the parent exited cannot pass this gate.
    if sys.stdin.buffer.readline() != b"go\n":
        return
    if os.name == "nt":
        # Load NumPy's native modules before waiting on the control pipe in another thread.
        # The parent has already enrolled this process in its Windows Job Object.
        from . import floquet  # noqa: F401
    # The only writer is the spawning stdio host. EOF covers other POSIX systems
    # and provides a second lifetime boundary on Windows.
    def stop_on_parent_exit():
        if os.name == "nt":
            import ctypes as c
            import msvcrt
            from ctypes import wintypes as w
            # A blocking CRT read can hold CRT locks needed while loading NumPy's DLLs.
            kernel = c.WinDLL("kernel32", use_last_error=True)
            kernel.ReadFile.argtypes = [w.HANDLE, w.LPVOID, w.DWORD, c.POINTER(w.DWORD), w.LPVOID]
            value, count = c.c_char(), w.DWORD()
            kernel.ReadFile(msvcrt.get_osfhandle(sys.stdin.fileno()), c.byref(value), 1, c.byref(count), None)
        else:
            os.read(sys.stdin.fileno(), 1)
        os._exit(73)

    Thread(target=stop_on_parent_exit, daemon=True).start()
    db, project = core.open_project(folder)
    location = db / "local-jobs" / core.checked_id(identity, 32)
    record = core.read_record(location / "record.json")
    if record["project_id"] != project["project_id"] or record["job_id"] != identity:
        raise ValueError("Job scope conflict")
    try:
        service.dispatch(folder, "run.submit", record["args"], actor=record["actor"], session_origin_ref=record["session_ref"])
    except (service.ServiceError, ValueError, OSError) as exc:
        _publish(location / "error", {"message": str(exc), "observed_at": core.now()})
    # SystemExit with a daemon thread reading a buffered stdin may hang during finalization.
    os._exit(0)


if __name__ == "__main__":
    _worker(Path(sys.argv[1]), sys.argv[2])
