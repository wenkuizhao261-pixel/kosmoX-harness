"""Run the KosmoX web client and a local gateway in a dedicated profile."""
import argparse
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.error import URLError
from urllib.request import build_opener, ProxyHandler, Request


ROOT = Path(__file__).resolve().parents[2]


def isolated_environment(profile):
    keep = ("SystemRoot", "WINDIR", "ComSpec", "PATH", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432")
    env = {key: os.environ[key] for key in keep if key in os.environ}
    for key, child in {
        "HOME":"home", "USERPROFILE":"home", "OPENCODE_TEST_HOME":"home", "APPDATA":"roaming",
        "LOCALAPPDATA":"local", "TEMP":"temp", "TMP":"temp", "XDG_DATA_HOME":"data",
        "XDG_CONFIG_HOME":"config", "XDG_STATE_HOME":"state-xdg", "XDG_CACHE_HOME":"cache",
    }.items():
        location = profile / child
        location.mkdir(parents=True, exist_ok=True)
        env[key] = str(location)
    env.update(KOSMOX_PYTHON=sys.executable, PYTHONIOENCODING="utf-8", PYTHONUTF8="1",
               PYTHONDONTWRITEBYTECODE="1", OPENCODE_DISABLE_MODELS_FETCH="1", OPENCODE_DISABLE_AUTOUPDATE="1",
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", NO_PROXY="localhost,127.0.0.1")
    return env


def open_browser(profile, url, token):
    candidates = [Path(os.environ.get("ProgramFiles(x86)","")) / "Microsoft/Edge/Application/msedge.exe",
                  Path(os.environ.get("ProgramFiles","")) / "Google/Chrome/Application/chrome.exe"]
    browser = next((p for p in candidates if p.is_file()), None)
    if not browser:
        raise RuntimeError("Install Edge or Chrome for the dedicated workbench browser.")
    key = "/" + secrets.token_urlsafe(32)
    class Login(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != key or self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}":
                self.send_error(404)
                return
            self.send_response(302)
            self.send_header("Location", url + "/#token=" + token)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            self.server.delivered = True
        def log_message(self, *_):
            pass
    # The browser receives its bearer through a one-use loopback redirect,
    # keeping it out of the process command line, terminal, and normal profile.
    landing = HTTPServer(("127.0.0.1",0), Login)
    landing.delivered = False
    landing.timeout = 1
    def run():
        with landing:
            end = time.monotonic() + 60
            while not landing.delivered and time.monotonic() < end:
                landing.handle_request()
    threading.Thread(target=run,daemon=True).start()
    subprocess.Popen([str(browser), f"--user-data-dir={profile/'browser'}", "--no-first-run",
                      "--disable-sync", f"--app=http://127.0.0.1:{landing.server_port}{key}"],
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def stop(process):
    if process.poll() is not None:
        return
    try:
        process.send_signal(signal.CTRL_BREAK_EVENT)
        process.wait(timeout=7)
    except (OSError,subprocess.TimeoutExpired):
        if process.poll() is None:
            subprocess.run([str(Path(os.environ["SystemRoot"])/"System32/taskkill.exe"),
                            "/PID",str(process.pid),"/T","/F"],capture_output=True,timeout=10)
            process.wait(timeout=8)


def gateway_owns_port(pid, port):
    command = [str(Path(os.environ["SystemRoot"])/"System32/netstat.exe"), "-ano", "-p", "tcp"]
    listing = subprocess.run(command,capture_output=True,timeout=8).stdout.decode("ascii",errors="ignore")
    for line in listing.splitlines():
        fields = line.split()
        if len(fields)==5 and fields[0]=="TCP" and fields[1]==f"127.0.0.1:{port}" and fields[2]=="0.0.0.0:0":
            return fields[4]==str(pid)
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", type=Path, required=True)
    parser.add_argument("--port", type=int, default=46172)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    desktop_gateway = ROOT / "target/kosmox-steps-v1/debug/osd.exe"
    executable = desktop_gateway if desktop_gateway.is_file() else ROOT / "target/debug/osd.exe"
    if not executable.is_file() or not (executable.parent/"opencode.exe").is_file():
        raise RuntimeError("Use Build-Workbench.ps1 to build the host and install its sidecar.")
    profile = args.profile.resolve()
    state = profile/"state"
    runtime = state/"runtime"
    projects = profile/"projects"
    env = isolated_environment(profile)
    check = subprocess.run([sys.executable,"-B","-c","import kosmox.core"], cwd=profile,env=env,
                           stdin=subprocess.DEVNULL,capture_output=True)
    if check.returncode:
        raise RuntimeError("KOSMOX_PYTHON must have the local KosmoX core installed.")
    runtime.mkdir(parents=True, exist_ok=True)
    projects.mkdir(parents=True, exist_ok=True)
    base_file = runtime/"base-workspace.txt"
    if not base_file.exists():
        base_file.write_text(str(projects),encoding="utf-8")
    gateway_file = runtime/"gateway.txt"
    instance_file = profile/"workbench-process.json"
    def credential():
        if not gateway_file.is_file():
            return None
        return next((line[6:] for line in gateway_file.read_text(encoding="utf-8").splitlines() if line.startswith("token ")), None)
    url = f"http://127.0.0.1:{args.port}"
    opener = build_opener(ProxyHandler({}))
    def verify():
        token = credential()
        if not token:
            return None
        with opener.open(Request(url+"/v1/projects",headers={"Authorization":"Bearer "+token}),timeout=2) as r:
            if not isinstance(json.load(r),list):
                raise RuntimeError("Gateway project listing is unavailable.")
        with opener.open(url+"/",timeout=2) as r:
            if b"__OS_WEB__" not in r.read(131072):
                raise RuntimeError("This binary needs the KosmoX frontend embedded. Run Build-Workbench.ps1.")
        return token
    def announce(token):
        if not args.no_browser:
            open_browser(profile,url,token)
        print("KosmoX · " + url, flush=True)
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", args.port))
        except OSError:
            try:
                previous = json.loads(instance_file.read_text(encoding="utf-8"))
                token = verify() if previous["port"] == args.port and gateway_owns_port(previous["pid"],args.port) else None
            except (OSError,ValueError,KeyError):
                token = None
            if not token:
                raise RuntimeError("Port in use by another instance. Choose another -Port.") from None
            announce(token)
            return
    child = subprocess.Popen([str(executable),"server","--port",str(args.port),"--state-dir",str(state),
                              "--resources",str(executable.parent/"resources")],cwd=projects,env=env,stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
    try:
        until = time.monotonic()+75
        while time.monotonic() < until and child.poll() is None:
            try:
                token = verify()
            except (URLError,TimeoutError):
                token = None
            if token:
                if not gateway_owns_port(child.pid,args.port):
                    raise RuntimeError("The selected port does not belong to the launched Gateway.")
                instance_file.write_text(json.dumps({"pid":child.pid,"port":args.port}),encoding="utf-8")
                announce(token)
                print("Press Ctrl+C here to stop this instance.",flush=True)
                while child.poll() is None:
                    time.sleep(.3)
                if child.returncode:
                    raise RuntimeError(f"Gateway exited ({child.returncode}).")
                return
            time.sleep(.25)
        raise RuntimeError(f"Gateway did not become ready (exit={child.poll()}).")
    finally:
        stop(child)
        if instance_file.is_file():
            try:
                if json.loads(instance_file.read_text(encoding="utf-8"))["pid"] == child.pid:
                    instance_file.unlink()
            except (OSError, ValueError, KeyError):
                pass


if __name__=="__main__":
    try:
        if hasattr(signal, "SIGBREAK"):
            signal.signal(signal.SIGBREAK, signal.default_int_handler)
        main()
    except KeyboardInterrupt:
        pass
    except (RuntimeError,OSError) as exc:
        print(str(exc),file=sys.stderr)
        sys.exit(1)
