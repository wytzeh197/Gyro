#!/usr/bin/env python3
"""Sample hidden-window idle use in two disposable macOS apps.

Build the desktop frontend and cargo build -p gyro-desktop first. Use real
Low Power Mode for release evidence. --simulate-low-power exercises the UI
policy on Macs without changing the system setting. Never opens the installed app.
"""
import argparse
import functools
import http.server
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

from mac_benchmark_app import disposable_app, launched_pid

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "apps/desktop/dist"
PROBE = """
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const delay = ms => new Promise(r => setTimeout(r, ms));
  const mounted = () => !!document.querySelector(".gyro-workspace-primary, .gyro-workbench");
  for (let i = 0; i < 150 && !mounted(); i++) await delay(200);
  await delay(5000);
  const state = await invoke("mac_resource_snapshot");
  if (SIMULATE) await invoke("plugin:event|emit", {
    event: "gyro://mac-resources", payload: {...state, lowPower: true, revision: state.revision + 1},
  });
  return {state, mounted: mounted(), visible: document.visibilityState, focused: document.hasFocus()};
})().catch(e => ({error: String(e)})).then(value =>
  fetch("/benchmark-receipt", {method: "POST", body: JSON.stringify(value)}));
"""


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        if self.path in ("/", "/index.html"):
            data = (DIST / "index.html").read_bytes().replace(
                b"</body>", b'<script type="module" src="/benchmark-probe.js"></script></body>')
            mime = "text/html"
        elif self.path == "/benchmark-probe.js":
            data = PROBE.replace("SIMULATE", json.dumps(self.server.simulate)).encode()
            mime = "application/javascript"
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path != "/benchmark-receipt":
            return self.send_error(404)
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 < length <= 2048:
            return self.send_error(400)
        self.server.receipt = json.loads(self.rfile.read(length))
        self.server.ready.set()
        self.send_response(204)
        self.end_headers()


def sample(server, root, label, stages, seconds):
    store = root / label
    store.mkdir()
    server.ready.clear()
    with disposable_app(store, stages) as binary:
        if not server.ready.wait(timeout=90):
            raise RuntimeError(f"{label}: workbench did not acknowledge the probe")
        receipt = server.receipt
        pid = launched_pid(binary)
        if not pid or not receipt.get("mounted") or receipt.get("visible") != "visible":
            raise RuntimeError(f"{label}: workbench unavailable (pid={pid}): {receipt}")
        if receipt["state"]["stages"] != ([stages] if stages else []):
            raise RuntimeError(f"{label}: wrong resource stages: {receipt}")
        # Only hide this disposable app. A hidden window has a stable native
        # state even if the user switches between other applications.
        appkit = f'ObjC.import("AppKit"); var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier({pid});'
        def hidden():
            return subprocess.check_output(["osascript", "-l", "JavaScript", "-e",
                                            appkit + "app.hidden"], text=True).strip() == "true"
        subprocess.run(["osascript", "-l", "JavaScript", "-e", appkit + "app.hide"], check=True,
                       stdout=subprocess.DEVNULL)
        for _ in range(20):
            if hidden():
                break
            time.sleep(.2)
        else:
            raise RuntimeError("Could not hide the disposable app")
        receipt["sampleWindow"] = "hidden"
        receipt["simulatedLowPower"] = server.simulate
        (store / "monitor.json").write_text(json.dumps(receipt))
        time.sleep(3)
        with (store / "summary.json").open("w") as summary:
            subprocess.run([sys.executable, str(ROOT / "scripts/measure-native-resources.py"),
                            "--pid", str(pid), "--seconds", str(seconds), "--interval", "2",
                            "--label", label, "--output", str(store / "usage.json")], stdout=summary, check=True)
        if not hidden():
            raise RuntimeError("Window became visible during idle sampling")
        result = json.loads((store / "usage.json").read_text())
        names = sorted({p["name"] for s in result["samples"] for p in s["processes"]})
        print(label, names, result["observedCounters"], flush=True)
        if not any("WebContent" in name for name in names):
            raise RuntimeError("The macOS sample did not attribute a web renderer to the benchmark app")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--simulate-low-power", action="store_true")
    parser.add_argument("--seconds", type=int, default=60)
    args = parser.parse_args()
    if sys.platform != "darwin" or args.seconds < 10:
        parser.error("Use macOS and a sample of at least ten seconds")
    with http.server.ThreadingHTTPServer(("127.0.0.1", 1420), functools.partial(Handler, directory=DIST)) as server:
        server.simulate = args.simulate_low_power
        server.ready = threading.Event()
        root = Path(tempfile.mkdtemp(prefix="gyro-mac-idle-")).resolve()
        print("Benchmark evidence:", root, flush=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            sample(server, root, "baseline", "", args.seconds)
            sample(server, root, "energy", "energy", args.seconds)
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
