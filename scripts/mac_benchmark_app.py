"""Launch and clean up a disposable Gyro app for native performance measurements."""
from contextlib import contextmanager
import os
from pathlib import Path
import plistlib
import shutil
import signal
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]


def launched_pid(binary):
    output = subprocess.check_output(["ps", "-axo", "pid=,comm="], text=True)
    for line in output.splitlines():
        fields = line.strip().split(maxsplit=1)
        if len(fields) == 2 and os.path.realpath(fields[1]) == str(binary):
            return int(fields[0])
    return None


@contextmanager
def disposable_app(store, stages, source=ROOT / "target/debug/gyro-desktop", **overrides):
    app = store / "Gyro Resource Benchmark.app"
    binary = app / "Contents/MacOS/gyro-desktop"
    binary.parent.mkdir(parents=True)
    shutil.copy2(source, binary)
    info = {"CFBundleExecutable": binary.name, "CFBundleName": app.stem,
            "CFBundlePackageType": "APPL", "CFBundleIdentifier": "dev.gyro.resource-benchmark." + store.name,
            "CFBundleVersion": "1", "NSHighResolutionCapable": True}
    (app / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
    env = {"GYRO_TEST_DATA_DIR": str(store), "GYRO_MAC_OPTIMIZATIONS": stages,
           "GYRO_TEST_PERSIST_UI": "0", **overrides}
    args = ["open", "-n", "--stderr", str(store / "app.log")]
    for key, value in env.items():
        args.extend(["--env", f"{key}={value}"])
    subprocess.run([*args, str(app)], check=True)
    try:
        yield binary
    finally:
        pid = launched_pid(binary)
        if pid:
            os.kill(pid, signal.SIGTERM)
            for _ in range(50):
                if launched_pid(binary) != pid:
                    break
                time.sleep(.1)
            else:
                if launched_pid(binary) == pid:
                    os.kill(pid, signal.SIGKILL)
        shutil.rmtree(app)
