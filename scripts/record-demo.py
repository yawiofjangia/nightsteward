#!/usr/bin/env python3
"""Record scripts/record-demo.sh in a pty, capturing timestamped output
chunks to a JSON file for scripts/render-demo-video.py.

Usage: python3 scripts/record-demo.py [capture.json]
"""
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time
import fcntl

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/demo-capture.json"
COLS, ROWS = 108, 42

master, slave = pty.openpty()
# Set the window size so programs wrap like a real terminal.
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
proc = subprocess.Popen(
    ["bash", os.path.join(HERE, "record-demo.sh")],
    stdin=slave, stdout=slave, stderr=slave,
    cwd=ROOT, close_fds=True,
)
os.close(slave)

chunks = []
start = time.monotonic()
os.set_blocking(master, False)
while True:
    if time.monotonic() - start > 300:
        proc.kill()
        break
    r, _, _ = select.select([master], [], [], 0.2)
    if master in r:
        try:
            data = os.read(master, 65536)
        except OSError:
            break
        if not data:
            break
        chunks.append([time.monotonic() - start, data.decode("utf-8", "replace")])
    if proc.poll() is not None:
        # Drain anything left.
        try:
            while True:
                data = os.read(master, 65536)
                if not data:
                    break
                chunks.append([time.monotonic() - start, data.decode("utf-8", "replace")])
        except OSError:
            pass
        break

duration = time.monotonic() - start
with open(OUT, "w") as f:
    json.dump({"cols": COLS, "rows": ROWS, "duration": duration, "chunks": chunks}, f)
print(f"captured {duration:.1f}s, {len(chunks)} chunks -> {OUT}")
