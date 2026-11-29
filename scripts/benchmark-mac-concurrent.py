#!/usr/bin/env python3
"""Measure native Gyro under ten overlapping, deterministic Ollama protocol streams on macOS.

Use a debug desktop binary (cargo build -p gyro-desktop) and a production-built
frontend (pnpm --filter @gyro-dev/desktop build). Each run gets a temporary
incognito app, SQLite database, project and loopback-only model fixture.
"""
import argparse
from contextlib import ExitStack
import datetime
import functools
import hashlib
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import math
from pathlib import Path
import platform
import re
import secrets
import subprocess
import tempfile
import threading
import time

from mac_benchmark_app import disposable_app, launched_pid
from mac_benchmark_pressure import host_pressure

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
spec = importlib.util.spec_from_file_location("resources", HERE / "measure-native-resources.py")
resources = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resources)


class LocalServer(ThreadingHTTPServer):
    request_queue_size = 32


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def respond(self, obj):
        data = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/api/tags":
            return self.respond({"models": [{"name": self.server.settings["model"]}]})
        if self.path == "/api/ps":
            return self.respond({"models": []})
        self.send_error(404)

    def do_POST(self):
        size = int(self.headers.get("Content-Length", 0))
        if not 0 < size <= 1024 * 1024:
            return self.send_error(400)
        body = json.loads(self.rfile.read(size))
        if self.path == "/api/show":
            return self.respond({"capabilities": ["tools"], "model_info": {"fixture.context_length": 32768}})
        settings = self.server.settings
        if self.path != "/api/chat" or body.get("model") != settings["model"]:
            return self.send_error(404)
        match = re.search(r'GyroBenchAgent(\d+)\.', str(body.get("messages", [])[-1:]))
        if not match:
            return self.send_error(400)
        agent = int(match[1])
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.end_headers()
        with self.server.lock:
            if not 0 <= agent < settings["agents"] or agent in self.server.seen:
                return
            self.server.seen.add(agent)
            self.server.active += 1
            self.server.peak = max(self.server.peak, self.server.active)
        try:
            self.server.barrier.wait(timeout=25)
            start = time.monotonic()
            for index in range(settings["chunks"]):
                target = start + .035 * index + .002 * agent
                time.sleep(max(0, target - time.monotonic()))
                text = ("" if index == 0 else " ") + f"G{agent}-{index:03d}"
                frame = {"message": {"role": "assistant", "content": text}, "done": False}
                if agent == 0 and index == 0:
                    self.server.first_chunk_ms = time.time_ns() / 1e6
                self.wfile.write(json.dumps(frame).encode() + b"\n")
                self.wfile.flush()
            self.wfile.write(json.dumps({"message": {"role": "assistant", "content": ""}, "done": True,
                                         "done_reason": "stop", "prompt_eval_count": 100,
                                         "eval_count": settings["chunks"]}).encode() + b"\n")
            self.wfile.flush()
        except (threading.BrokenBarrierError, BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with self.server.lock:
                self.server.active -= 1


class Frontend(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path not in ("/", "/index.html", "/concurrent-probe.js"):
            return super().do_GET()
        page = (Path(self.directory) / "index.html").read_text()
        pattern = r'<script type="module" crossorigin src="(/assets/[^"]+)"></script>'
        entry = re.search(pattern, page).group(1)
        if self.path == "/concurrent-probe.js":
            data = ("const config = " + json.dumps(dict(self.server.settings, entry=entry)) + ";\n" +
                    (HERE / "mac-concurrent-probe.js").read_text()).encode()
            mime = "application/javascript"
        else:
            data = re.sub(pattern, '<script type="module" src="/concurrent-probe.js"></script>', page).encode()
            mime = "text/html"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.headers.get("X-Benchmark-Run") != self.server.settings["nonce"]:
            return self.send_error(403)
        if self.path == "/focus":
            pid = self.server.app_pid
            if not pid:
                return self.send_error(503)
            subprocess.run(["osascript", "-l", "JavaScript", "-e",
                            f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({pid}).activateWithOptions(3)"],
                           check=True, stdout=subprocess.DEVNULL)
        elif self.path == "/sampling":
            self.server.start.set()
        elif self.path == "/receipt":
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 100000:
                return self.send_error(400)
            self.server.result = json.loads(self.rfile.read(size))
            self.server.done.set()
        else:
            return self.send_error(404)
        self.send_response(204)
        self.end_headers()


class FocusLost(RuntimeError):
    pass


def run(args, store, binary_path, frontend_dist, label):
    # Gyro intentionally hides macOS temp-folder sessions from the sidebar.
    # The short-lived profile under the checkout is private and removed on exit.
    evidence = Path(tempfile.mkdtemp(prefix="gyro-concurrent-")).resolve()
    print(f"Evidence: {evidence}", flush=True)
    workspace = store / "journey-workspace"
    workspace.mkdir()
    subprocess.run(["git", "init", "--quiet", "-b", "main", str(workspace)], check=True)
    (store / "workspace-access.json").write_text(json.dumps({"roots": [str(workspace)]}))
    settings = {"model": "gyro-benchmark", "workspace": str(workspace), "agents": args.agents,
                "seconds": args.seconds, "chunks": math.ceil((args.seconds + 5) / .035), "nonce": secrets.token_hex(24)}
    handler = functools.partial(Frontend, directory=frontend_dist.resolve())
    with ExitStack() as stack:
        provider = stack.enter_context(LocalServer(("127.0.0.1", 0), Provider))
        frontend = stack.enter_context(LocalServer(("127.0.0.1", 1420), handler))
        settings["endpoint"] = f"http://127.0.0.1:{provider.server_port}/api"
        provider.settings = frontend.settings = settings
        provider.barrier = threading.Barrier(args.agents)
        provider.seen, provider.lock = set(), threading.Lock()
        provider.active = provider.peak = 0
        frontend.app_pid = None
        frontend.start, frontend.done = threading.Event(), threading.Event()
        for server in (provider, frontend):
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
        binary = stack.enter_context(disposable_app(store, "", binary_path.resolve(), GYRO_JOURNEY_SEED_CHAT="1"))
        deadline = time.monotonic() + 60
        while not (pid := launched_pid(binary)) and time.monotonic() < deadline:
            time.sleep(.15)
        if not pid:
            raise RuntimeError("Disposable debug app did not start")
        frontend.app_pid = pid
        while not frontend.start.wait(.1):
            if frontend.done.is_set() or time.monotonic() > deadline:
                result = getattr(frontend, "result", {})
                if result.get("error") == "Error: Timed out waiting for native composer":
                    raise FocusLost(result["error"])
                raise RuntimeError(f"Workload failed to start: {result}, provider streams {provider.seen}")
        with provider.lock:
            if provider.active != args.agents:
                raise RuntimeError("Not all streams were active at sampling start")
        pressure = [host_pressure()]
        usage = resources.measure(resources.Processes(), pid, args.seconds, .25)
        pressure.append(host_pressure())
        with provider.lock:
            if provider.active != args.agents:
                raise RuntimeError("A stream ended during sampling")
        if not frontend.done.wait(45):
            raise RuntimeError("No completion receipt")
        ui = frontend.result
        if "error" in ui:
            (evidence / "failure.json").write_text(json.dumps(ui, indent=2))
            if ui["error"] == "Error: Native benchmark window lost focus":
                raise FocusLost(ui["error"])
            raise RuntimeError(ui["error"])
        if any(s["readErrors"] for s in usage["samples"]) or not all(any("WebContent" in p["name"]
                for p in s["processes"]) for s in usage["samples"]):
            raise RuntimeError("Incomplete process attribution")
        first_reply_ms = ui["firstPresentedMs"] - provider.first_chunk_ms
        if not 0 < first_reply_ms < 20000:
            raise RuntimeError("Invalid clock interval for first visible text")
        (evidence / "usage.json").write_text(json.dumps(usage))
        (evidence / "ui.json").write_text(json.dumps(ui))
        def p95(series):
            return sorted(series)[math.ceil(.95 * len(series)) - 1]
        result = {key: value for key, value in usage.items() if key not in ("samples", "observedCounters")}
        result.update({"label": label, "peakActive": provider.peak, "completed": ui["completed"],
                       "verifiedChunks": ui["verifiedChunks"], "ongoingSidebarRings": ui["ongoingRings"], "pressureAtBoundaries": pressure,
                       "firstVisibleReplyMs": round(first_reply_ms, 1), "inputP95Ms": p95(ui["typing"]), "inputSamples": len(ui["typing"]),
                       "frameGapP95Ms": p95(ui["gaps"]), "frameSamples": len(ui["gaps"]),
                       "framesOver50Ms": sum(value > 50 for value in ui["gaps"])})
        (evidence / "summary.json").write_text(json.dumps(result, indent=2))
        print(json.dumps(result), flush=True)
        return {**result, "evidence": str(evidence)}


def digest(path):
    hasher = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def measure_builds(args):
    builds = [(args.label, args.binary, args.dist)]
    if args.compare_dist or args.compare_binary:
        if not args.compare_dist or not args.compare_binary:
            raise ValueError("Supply both comparison paths")
        builds.append(("optimized", args.compare_binary, args.compare_dist))
    comparison = Path(tempfile.mkdtemp(prefix="gyro-concurrency-results-")).resolve() / "comparison.json"
    metadata = {
        "dateUTC": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "macOS": platform.mac_ver()[0],
        "chip": subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
        "physicalMemoryBytes": int(subprocess.check_output(["sysctl", "-n", "hw.memsize"])),
        "agents": args.agents, "sampleSeconds": args.seconds, "rounds": args.rounds,
        "builds": {label: {"backendSha256": digest(binary), "indexSha256": digest(dist / "index.html")}
                   for label, binary, dist in builds},
        "probeSha256": digest(HERE / "mac-concurrent-probe.js"), "runs": [],
    }
    print(f"Comparison: {comparison}", flush=True)
    for index in range(args.rounds):
        for label, binary, dist in (builds if index % 2 == 0 else reversed(builds)):
            for attempt in range(3):
                try:
                    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".gyro-benchmark-") as profile:
                        result = run(args, Path(profile).resolve(), binary, dist, label)
                    metadata["runs"].append({"round": index + 1, **result})
                    comparison.write_text(json.dumps(metadata, indent=2))
                    break
                except FocusLost as error:
                    metadata.setdefault("interruptedWindows", []).append({
                        "round": index + 1, "label": label, "reason": str(error),
                    })
                    comparison.write_text(json.dumps(metadata, indent=2))
                    if attempt == 2:
                        raise
                    print(f"Relaunching after focus interruption: {error}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=ROOT / "apps/desktop/dist")
    parser.add_argument("--binary", type=Path, default=ROOT / "target/debug/gyro-desktop")
    parser.add_argument("--label", required=True)
    parser.add_argument("--agents", type=int, choices=range(1, 11), default=10)
    parser.add_argument("--seconds", type=int, choices=range(5, 31), default=12)
    parser.add_argument("--compare-dist", type=Path)
    parser.add_argument("--compare-binary", type=Path)
    parser.add_argument("--rounds", type=int, choices=range(1, 11), default=1)
    measure_builds(parser.parse_args())
