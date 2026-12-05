"""Compare two macOS source trees with the same native runner workload.

python3 native-runner.py --before /path/to/baseline --after /path/to/candidate --output /tmp/gyro-runner.json

Both trees must include the Codex warm-runner test host used by this benchmark.
Temporary provider processes only read generated frames. No credentials or network
are needed during measurement. Building requires Rust and the cached Cargo dependencies.
"""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import shutil
import statistics
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent


def make_fixture(directory):
    frames = directory / "stream.jsonl"
    with frames.open("w") as output:
        def emit(value):
            print(json.dumps(value, ensure_ascii=False, separators=(",", ":")), file=output)

        def event(method, **fields):
            emit({"method": method, "params": {"threadId": "bench-thread", "turnId": "bench-turn", **fields}})

        emit({"id": 3, "result": {"turn": {"id": "bench-turn"}}})
        for index in range(64):
            for _ in range(80):
                event("item/agentMessage/delta", itemId=f"msg-{index}", delta="some text 🦀 ")
            event("item/completed", item={"type": "agentMessage", "id": f"msg-{index}", "text": "some text 🦀 " * 80})
            event("item/completed", item={
                "type": "commandExecution", "id": f"cmd-{index}", "command": "fixture command",
                "exitCode": 0, "aggregatedOutput": "sample command output\n" * 1024, "status": "completed",
            })
        event("item/completed", item={"type": "agentMessage", "id": "final", "text": "done"})
        event("turn/completed", turn={"id": "bench-turn", "status": "completed"})
    peer = directory / "fake-codex"
    peer.write_text("""#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\\n' '{"id":1,"result":{}}' ;;
    *'"method":"thread/start"'*) printf '%s\\n' '{"id":2,"result":{"thread":{"id":"bench-thread"}}}' ;;
    *'"method":"turn/start"'*) cat "${0%/*}/stream.jsonl" ;;
  esac
done
""")
    peer.chmod(0o700)
    return frames


def prepare(tree, directory):
    core = tree / "crates/gyro-core"
    desktop = tree / "apps/desktop/src-tauri/src"
    runtime = (core / "src/provider_runtime/runners/codex.rs").read_text()
    # Reuse the existing local RunnerHost; a benchmark should stop compiling
    # when that test host or its provider contract changes.
    host = runtime.split("mod warm_tests {", 1)[1].split("#[test]", 1)[0].replace(
        "use super::run_openai_codex_app_server_chat;",
        "use gyro_core::provider_runtime::runners::codex::run_openai_codex_app_server_chat;",
    )
    directory.mkdir()
    (directory / "host.rs").write_text("use gyro_core::*;\n" + host)
    source = (desktop / "provider_timeline.rs").read_text()
    derive = "#[derive(Clone, Debug, PartialEq, Eq, Serialize)]"
    position = derive + source.split(derive, 1)[1].split("impl TimelinePosition {", 1)[0]
    events_path = json.dumps(str(desktop / "providers/types.rs"))
    (directory / "event.rs").write_text(
        f"mod provider_timeline {{ use serde::Serialize;\n{position}\n}}\n#[path = {events_path}] mod events;\n"
    )
    for name in ("codex-runner.rs", "stream-shapes.rs"):
        shutil.copyfile(HERE / name, directory / name)
    shutil.copyfile(tree / "Cargo.lock", directory / "Cargo.lock")
    (directory / "Cargo.toml").write_text(f"""[package]
name = "gyro-native-stream-probe"
version = "0.1.0"
edition = "2021"
[[bin]]
name = "codex-runner"
path = "codex-runner.rs"
[[bin]]
name = "stream-shapes"
path = "stream-shapes.rs"
[dependencies]
gyro-core = {{ path = {json.dumps(str(core))} }}
anyhow = "1"
libc = "0.2"
serde = {{ version = "1", features = ["derive"] }}
serde_json = "1"
[profile.release]
lto = "thin"
codegen-units = 1
""")


def run(binary, *args):
    return json.loads(subprocess.check_output([binary, *args], text=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ("before", "after", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--pairs", type=int, default=6)
    args = parser.parse_args()
    if platform.system() != "Darwin" or args.pairs < 1:
        parser.error("Run on macOS and use at least one pair.")
    with tempfile.TemporaryDirectory(prefix="gyro-ten-runners-") as temporary:
        directory = Path(temporary)
        frames = make_fixture(directory)
        target = directory / "build"
        for label in ("before", "after"):
            source = directory / label
            prepare(getattr(args, label).resolve(), source)
            subprocess.run(["cargo", "build", "--release", "--offline", "--target-dir", target], cwd=source, check=True)
            for binary in ("codex-runner", "stream-shapes"):
                shutil.copy2(target / "release" / binary, source / binary)
        rows = []
        for index in range(args.pairs):
            for label in (("before", "after") if index % 2 == 0 else ("after", "before")):
                with tempfile.TemporaryDirectory(dir=directory) as sample:
                    row = run(directory / label / "codex-runner", directory, sample)
                rows.append({"build": label, **row})
        result = {
            "protocolFixtureSha256": hashlib.sha256(frames.read_bytes()).hexdigest(),
            "protocolFramesPerRun": len(frames.read_bytes().splitlines()), "streamBytesPerRun": frames.stat().st_size,
            "rows": rows, "medians": {}, "deltaWireBytes": {}, "workspaceHeap": {},
        }
        for label in ("before", "after"):
            result["medians"][label] = {
                key: statistics.median(row[key] for row in rows if row["build"] == label)
                for key in ("cpuMs", "wallMs", "peakRssMiB")
            }
            binary = directory / label / "stream-shapes"
            result["deltaWireBytes"][label] = run(binary, "wire")
            result["workspaceHeap"][label] = run(binary, "heap")
        args.output.write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result["medians"], indent=2))


if __name__ == "__main__":
    main()
