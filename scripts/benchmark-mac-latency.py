#!/usr/bin/env python3
"""Build a committed and working frontend, then replay interactions in disposable native Gyro windows."""
import argparse
from contextlib import ExitStack, nullcontext
import functools
import hashlib
import http.server
import json
from pathlib import Path
from urllib.parse import urlsplit
import platform
import re
import secrets
import shutil
import statistics
import subprocess
import tempfile
import threading
import time

from mac_benchmark_app import disposable_app, launched_pid
from mac_benchmark_pressure import TurnPressure, fixed_memory_load, host_pressure

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = Path("apps/desktop")
UI = Path("packages/ui")
SCRIPT = Path(__file__).with_name("mac-latency-probe.js")
LABELS = ("before", "off", "render")
METRICS = ("typing", "firstText", "fileEdit")


def prepare(revision, simulate_warning=False):
    builds = Path(tempfile.mkdtemp(prefix="gyro-mac-latency-builds-")).resolve()
    sha = subprocess.check_output(["git", "rev-parse", "--verify", f"{revision}^{{commit}}"], cwd=ROOT, text=True).strip()
    inputs = [DESKTOP / name for name in ("src", "public", "index.html", "package.json", "tsconfig.json", "vite.config.ts")]
    inputs.extend([UI / "src", UI / "package.json", Path("package.json"), Path("tsconfig.base.json"), UI / "tsconfig.json"])
    inputs.extend([Path("config"), Path("docs/contracts/gyro-cloud-v3.json")])
    if subprocess.check_output(["git", "diff", sha, "--", "pnpm-lock.yaml"], cwd=ROOT):
        raise RuntimeError("Install the baseline lockfile separately before comparing different dependencies")
    for label in ("before", "current"):
        source = builds / label
        source.mkdir()
        if label == "before":
            archive = builds / "sources.tar"
            subprocess.run(["git", "archive", "-o", archive, sha, "--", *inputs], cwd=ROOT, check=True)
            subprocess.run(["tar", "-xf", archive, "-C", source], check=True)
            archive.unlink()
        else:
            for relative in inputs:
                path = ROOT / relative
                dest = source / relative
                dest.parent.mkdir(exist_ok=True, parents=True)
                if path.is_dir():
                    shutil.copytree(path, dest)
                else:
                    shutil.copy2(path, dest)
            if simulate_warning:
                # Only this disposable frontend exposes its actual scheduling decision to the probe.
                with (source / DESKTOP / "src/mac-resources.ts").open("a") as module:
                    module.write('\nObject.defineProperty(window, "__gyroBenchmarkPolicy", { get: () => '
                                 '({ snapshot: macSnapshot(), adaptive: adaptiveRender() }) });\n')
        # Each Vite build must resolve its own snapshot of the workspace UI package.
        for package in (DESKTOP, UI):
            modules = source / package / "node_modules"
            modules.mkdir()
            for entry in (ROOT / package / "node_modules").iterdir():
                if entry.name.startswith("."):
                    continue
                if entry.name == "@gyro-dev":
                    (modules / entry.name).mkdir()
                    (modules / entry.name / "ui").symlink_to(source / UI)
                else:
                    (modules / entry.name).symlink_to(entry.resolve())
        (source / "node_modules").symlink_to(ROOT / "node_modules")
        vite = ROOT / DESKTOP / "node_modules/vite/bin/vite.js"
        with (source / "build.log").open("w") as log:
            result = subprocess.run(["node", vite, "build"], cwd=source / DESKTOP, stdout=log, stderr=subprocess.STDOUT)
        if result.returncode:
            raise RuntimeError(f"Build failed. See {log.name}")
        print(f"Built {label}", flush=True)
    (builds / "revision").write_text(sha)
    if simulate_warning:
        (builds / "simulated-warning").touch()
    print(builds, flush=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        if urlsplit(self.path).path in ("/", "/index.html"):
            page = (Path(self.directory) / "index.html").read_text()
            pattern = r'<script type="module" crossorigin src="(/assets/[^"]+)"></script>'
            tag = re.search(pattern, page)
            if not tag:
                return self.send_error(500)
            self.server.settings["entry"] = tag.group(1)
            print("Loading " + self.server.settings["workspace"], flush=True)
            data = re.sub(pattern, '<script type="module" src="/benchmark-probe.js"></script>', page).encode()
            mime = "text/html"
        elif self.path == "/benchmark-probe.js":
            self.server.probe_requested.set()
            data = ("const config = " + json.dumps(self.server.settings) + ";\n" + self.server.probe).encode()
            mime = "application/javascript"
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        # Only the disposable window writes this single file in its fixture root.
        if self.headers.get("X-Benchmark-Run") != self.server.settings["nonce"]:
            return self.send_error(403)
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= 64000:
            return self.send_error(400)
        payload = json.loads(self.rfile.read(length))
        if self.path == "/external-edit" and type(payload) is int and 0 <= payload < 500:
            path = Path(self.server.settings["workspace"]) / "latency.txt"
            path.write_text(f"GyroFile{payload:04d}\n")
        elif self.path == "/measurement-ready" and self.server.pressure and payload == 2:
            if self.server.load_started:
                return self.send_error(400)
            self.server.load_started = True
            try:
                self.server.load_worker = self.server.load_stack.enter_context(fixed_memory_load(self.server.load_mib))
            except RuntimeError as error:
                self.server.load_error = str(error)
                return self.send_error(503)
        elif self.path in ("/turn-start", "/turn-end") and self.server.pressure is not None and type(payload) is int:
            try:
                self.server.pressure.boundary(payload, self.path == "/turn-start",
                                              self.server.settings["matchedPressure"] if payload >= 2 else None)
            except ValueError:
                return self.send_error(400)
        elif self.path == "/phase" and isinstance(payload, str):
            self.server.phase = payload
            print(payload, flush=True)
        elif self.path == "/receipt":
            self.server.receipt = payload
            self.server.done.set()
        else:
            return self.send_error(400)
        self.send_response(204)
        self.end_headers()


class FrontendStartupError(RuntimeError):
    """Transient loading or focus failure before measurements begin."""


def sample(store, label, builds, backend, samples, probe, matched_pressure=None, load_mib=0, simulate_warning=False):
    workspace = store / "journey-workspace"
    workspace.mkdir(parents=True)
    (store / "workspace-access.json").write_text(json.dumps({"roots": [str(workspace)]}))
    (workspace / "latency.txt").write_text("GyroFileInitial\n")
    dist = builds / ("before" if label == "before" else "current") / DESKTOP / "dist"
    stages = "render" if label == "render" else ""
    handler = functools.partial(Handler, directory=dist)
    monitor = TurnPressure() if matched_pressure else nullcontext()
    with ExitStack() as load_stack, monitor as pressure, http.server.ThreadingHTTPServer(("127.0.0.1", 1420), handler) as server:
        server.pressure = pressure
        server.load_stack = load_stack
        server.load_mib = load_mib
        server.load_started = False
        server.load_error = None
        server.load_worker = None
        server.settings = {"workspace": str(workspace), "stages": [stages] if stages else [],
                           "samples": samples, "matchedPressure": matched_pressure, "simulateWarning": simulate_warning,
                           "nonce": secrets.token_hex(16)}
        server.probe = probe
        server.phase = "Starting Gyro"
        server.done = threading.Event()
        server.probe_requested = threading.Event()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            initial_pressure = host_pressure()
            with disposable_app(store, stages, backend, GYRO_JOURNEY_SEED_CHAT="1") as launched:
                if not server.probe_requested.wait(18):
                    raise RuntimeError("Debug app did not request the benchmark frontend. Build without tauri/custom-protocol.")
                pid = launched_pid(launched)
                if not pid:
                    raise RuntimeError("Lost the disposable app")
                activation = (f'ObjC.import("AppKit"); $.NSRunningApplication.'
                              f'runningApplicationWithProcessIdentifier({pid}).activateWithOptions(3)')
                subprocess.run(["osascript", "-l", "JavaScript", "-e", activation], check=True,
                               stdout=subprocess.DEVNULL)
                deadline = time.monotonic() + 80 + samples * 9
                while not server.done.wait(1):
                    worker = server.load_worker
                    if worker and worker.poll() is not None:
                        raise RuntimeError("Memory workload stopped. Check host pressure and free disk space.")
                    if time.monotonic() >= deadline:
                        raise RuntimeError(f"Timed out in {store}")
                data = server.receipt
                if pressure:
                    data["turnPressureIncludingWarmup"] = pressure.windows
                data["hostPressureAtLaunch"] = initial_pressure
                data["hostPressureAtFinish"] = host_pressure()
                (store / "receipt.json").write_text(json.dumps(data, indent=2))
                if server.load_error:
                    raise RuntimeError(server.load_error)
                if "error" in data:
                    startup_failure = data["error"] in (
                        "TypeError: Load failed", "Error: Timed out waiting for focused native composer",
                    )
                    if startup_failure and server.phase in (
                            "Starting Gyro", "Connecting to the native store", "Waiting for the seeded conversation"):
                        raise FrontendStartupError(f"{data['error']} in {store}")
                    raise RuntimeError(f"{data['error']} in {store} at {server.phase}")
        finally:
            server.shutdown()
    metrics = METRICS[:2] if matched_pressure else METRICS
    if set(data["measurements"]) != set(metrics):
        raise RuntimeError(f"Missing interaction in {store}")
    for metric, values in data["measurements"].items():
        if len(values) != samples or not all(isinstance(x, (float, int)) and x > 0 for x in values):
            raise RuntimeError(f"Incomplete {metric} in {store}")
    print(f"Finished {store.name}", flush=True)
    if matched_pressure and len(data["turnPressureIncludingWarmup"]) != samples + 2:
        raise RuntimeError(f"Incomplete pressure trace in {store}")
    return data


def replay(builds, rounds, samples, binary, matched_pressure=None, load_mib=0, simulate_warning=False):
    if (builds / "simulated-warning").is_file() != simulate_warning:
        raise ValueError("Use the same --simulate-warning setting for preparation and replay")
    root = Path(tempfile.mkdtemp(prefix="gyro-mac-latency-", dir="/private/tmp")).resolve()
    print("Evidence:", root, flush=True)
    rows = []
    sha = (builds / "revision").read_text().strip()
    backend = root / "gyro-desktop"
    shutil.copy2(binary, backend)
    digest = hashlib.sha256()
    with backend.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    probe = SCRIPT.read_text()
    (root / SCRIPT.name).write_text(probe)
    meta = {"revision": sha, "macOS": platform.mac_ver()[0], "arch": platform.machine(),
            "backendSHA256": digest.hexdigest(),
            "frontendIndexSHA256": {name: hashlib.sha256((builds / name / DESKTOP / "dist/index.html").read_bytes()).hexdigest()
                                    for name in ("before", "current")},
            "samplesPerRound": samples, "rounds": rounds, "matchedPressure": matched_pressure, "loadMiB": load_mib,
            "simulatedAppWarning": simulate_warning}
    (root / "environment.json").write_text(json.dumps(meta, indent=2))
    for iteration in range(rounds):
        order = LABELS[iteration % 3:] + LABELS[:iteration % 3]
        if matched_pressure:
            order = ("off", "render") if iteration % 2 == 0 else ("render", "off")
        for label in order:
            store = root / f"{iteration + 1}-{label}"
            try:
                result = sample(store, label, builds, backend, samples, probe, matched_pressure, load_mib, simulate_warning)
            except FrontendStartupError as error:
                print(f"{error}. Retrying once in a fresh workspace.", flush=True)
                result = sample(store.with_name(store.name + "-retry"), label, builds, backend,
                                samples, probe, matched_pressure, load_mib, simulate_warning)
            rows.append((label, result))
        if matched_pressure and (iteration + 1) % 2 == 0:
            coverage = matched_result(rows, matched_pressure)
            print("Pressure-matched pairs by run order:", coverage["counts"], flush=True)
            if coverage["enough"]:
                break
    if matched_pressure:
        summarize_matched(root, rows, matched_pressure, simulate_warning)
    else:
        summarize(root, [(name, result["measurements"]) for name, result in rows])


def timing_stats(values):
    times = sorted(values)
    return {"n": len(times), "median": statistics.median(times),
            "p95": times[(95 * len(times) + 99) // 100 - 1], "max": times[-1]}


def matched_result(rows, pressure):
    metrics = METRICS[:2]
    matched = {label: {key: [] for key in metrics} for label in ("off", "render")}
    counts = {"offFirst": 0, "renderFirst": 0}
    pairs = []
    for i in range(0, len(rows), 2):
        pair = dict(rows[i:i+2])
        windows = [pair[label]["turnPressureIncludingWarmup"][2:] for label in ("off", "render")]
        indices = [j for j, (off, render) in enumerate(zip(*windows))
                   if off["turn"] == render["turn"] == j + 2 and off["level"] == render["level"] == pressure]
        counts["offFirst" if rows[i][0] == "off" else "renderFirst"] += len(indices)
        pairs.append({"round": i // 2 + 1, "order": [name for name, _ in rows[i:i+2]],
                      "acceptedTurns": [j + 2 for j in indices], "total": len(windows[0])})
        for label in matched:
            for metric in metrics:
                matched[label][metric].extend(pair[label]["measurements"][metric][j] for j in indices)
    enough = sum(counts.values()) >= 60 and min(counts.values()) >= 20
    summary = {label: {k: timing_stats(v) for k, v in metrics_dict.items() if v}
               for label, metrics_dict in matched.items()}
    comparisons = {}
    if enough:
        for metric in metrics:
            off = summary["off"][metric]["p95"]
            render = summary["render"][metric]["p95"]
            comparisons[metric] = {"p95ChangePercent": round(100 * (render / off - 1), 2),
                                   "withinBudget": render * 100 <= off * 110}
    return {"pressure": pressure, "pairs": pairs, "counts": counts, "enough": enough,
            "summary": summary, "comparisons": comparisons}


def summarize_matched(root, rows, pressure, simulate_warning=False):
    receipt = matched_result(rows, pressure)
    receipt["simulatedAppWarning"] = simulate_warning
    (root / "matched-pressure.json").write_text(json.dumps(receipt, indent=2))
    print(json.dumps({k: v for k, v in receipt.items() if k != "pairs"}, indent=2), flush=True)
    if not receipt["enough"]:
        raise SystemExit("Insufficient pressure-matched samples for the comparison")
    if any(not result["withinBudget"] for result in receipt["comparisons"].values()):
        raise SystemExit("Pressure-matched p95 exceeded the 10% budget")


def summarize(root, rows):
    summary = {}
    for label in LABELS:
        summary[label] = {}
        for metric in METRICS:
            summary[label][metric] = timing_stats(t for name, values in rows if name == label for t in values[metric])
    (root / "summary.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=2), flush=True)
    comparisons = []
    for candidate, reference in [("off", "before"), ("render", "off"), ("render", "before")]:
        for metric in METRICS:
            baseline = summary[reference][metric]["p95"]
            current = summary[candidate][metric]["p95"]
            comparisons.append({"candidate": candidate, "reference": reference, "metric": metric,
                                "p95ChangePercent": round(100 * (current / baseline - 1), 2),
                                "withinBudget": current * 100 <= baseline * 110})
    (root / "comparisons.json").write_text(json.dumps(comparisons, indent=2))
    if any(not row["withinBudget"] for row in comparisons):
        raise SystemExit("p95 exceeded the 10% budget. See comparisons.json in the evidence directory.")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group(required=True)
    mode.add_argument("--prepare", metavar="GIT_REVISION")
    mode.add_argument("--builds", type=Path, help="Snapshot directory printed by --prepare")
    cli.add_argument("--binary", type=Path, default=ROOT / "target/debug/gyro-desktop",
                     help="Debug Gyro binary built without tauri/custom-protocol")
    cli.add_argument("--rounds", type=int, default=3)
    cli.add_argument("--samples", type=int, default=20)
    cli.add_argument("--matched-pressure", choices=("normal", "warning"), help="Pair identical turns across render off/on")
    cli.add_argument("--load-mib", type=int, default=0, help="Fixed additional working set during a pressure comparison")
    cli.add_argument("--simulate-warning", action="store_true",
                     help="Deliver a warning to the disposable frontend on a normal host. Specify at prepare and replay.")
    args = cli.parse_args()
    if args.load_mib and (not args.matched_pressure or args.load_mib not in range(16, 2049, 16)):
        cli.error("--load-mib requires a matched comparison and a multiple of 16 up to 2048 MiB")
    if args.simulate_warning and (args.load_mib or (args.builds and args.matched_pressure != "normal")):
        cli.error("--simulate-warning requires zero added load and a replay matched at normal host pressure")
    if args.prepare:
        prepare(args.prepare, args.simulate_warning)
    elif 1 <= args.rounds <= 12 and 1 <= args.samples <= 250:
        replay(args.builds.resolve(), args.rounds, args.samples, args.binary, args.matched_pressure, args.load_mib,
               args.simulate_warning)
    else:
        cli.error("Expected 1–12 rounds and 1–250 samples per round")
