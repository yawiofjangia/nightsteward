#!/usr/bin/env python3
"""Render a pty capture (from record-demo.py) to an MP4 terminal video.

The frames are a faithful replay of the captured session: real program
output, wrapped at the capture width, showing the last screenful of
lines. If the session runs long, it is sped up just enough to fit the
target maximum duration.

Usage: python3 scripts/render-demo-video.py [capture.json] [out.mp4]
"""
import json
import re
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

CAPTURE = sys.argv[1] if len(sys.argv) > 1 else "/tmp/demo-capture.json"
OUT = sys.argv[2] if len(sys.argv) > 2 else "docs/demo.mp4"
MAX_SECONDS = 175
FPS = 10

W, H = 1280, 720
BAR_H = 40
FONT = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 19)
FONT_B = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 19)
CHAR_W = 11.42
LINE_H = 24
VISIBLE = (H - BAR_H - 16) // LINE_H
BG = (13, 17, 23)
FG = (230, 237, 243)
CYAN = (57, 197, 207)
DIM = (139, 148, 158)

ANSI_RE = re.compile(r"\x1b\[([0-9;]*)([A-Za-z])")


class Screen:
    """A minimal scrolling terminal: lines of (text, color, bold) segments."""

    def __init__(self, cols):
        self.cols = cols
        self.lines = [[]]  # committed lines
        self.cur = []  # current line segments
        self.cur_len = 0
        self.color = FG
        self.bold = False

    def _push(self, text):
        if not text:
            return
        if self.cur and self.cur[-1][1] == self.color and self.cur[-1][2] == self.bold:
            self.cur[-1] = (self.cur[-1][0] + text, self.color, self.bold)
        else:
            self.cur.append((text, self.color, self.bold))
        self.cur_len += len(text)

    def feed(self, data):
        i = 0
        while i < len(data):
            ch = data[i]
            if ch == "\x1b":
                m = ANSI_RE.match(data, i)
                if m:
                    params, cmd = m.group(1), m.group(2)
                    if cmd == "m":
                        parts = [int(p) if p else 0 for p in params.split(";")] if params else [0]
                        for p in parts:
                            if p == 0:
                                self.color, self.bold = FG, False
                            elif p == 1:
                                self.bold = True
                            elif p == 36:
                                self.color = CYAN
                    elif cmd == "J" and params in ("2", ""):
                        self.lines = [[]]
                        self.cur, self.cur_len = [], 0
                    i = m.end()
                    continue
                i += 1
                continue
            if ch == "\n":
                self.lines.append(self.cur)
                self.cur, self.cur_len = [], 0
            elif ch == "\r":
                # CRLF is a single newline (the \n commits); only a lone
                # \r means "redraw this line" (progress spinners).
                if i + 1 >= len(data) or data[i + 1] != "\n":
                    self.cur, self.cur_len = [], 0
            elif ch == "\x07":
                pass
            elif ch >= " ":
                if self.cur_len >= self.cols:
                    self.lines.append(self.cur)
                    self.cur, self.cur_len = [], 0
                self._push(ch)
            i += 1

    def visible_lines(self):
        all_lines = self.lines + [self.cur]
        return all_lines[-VISIBLE:]


def draw(screen):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, BAR_H], fill=(22, 27, 34))
    for j, c in enumerate([(248, 81, 73), (210, 153, 34), (63, 185, 80)]):
        d.ellipse([16 + j * 22, 14, 28 + j * 22, 26], fill=c)
    d.text((90, 11), "nightsteward — demo (real run, sandbox mode)", font=FONT, fill=DIM)
    y = BAR_H + 10
    for line in screen.visible_lines():
        x = 16
        for text, color, bold in line:
            d.text((x, y), text, font=FONT_B if bold else FONT, fill=color)
            x += CHAR_W * len(text)
        y += LINE_H
    return img


def main():
    with open(CAPTURE) as f:
        cap = json.load(f)
    duration = cap["duration"]
    factor = max(1.0, duration / MAX_SECONDS)
    video_seconds = duration / factor
    total_frames = int(video_seconds * FPS)
    print(f"capture {duration:.1f}s, speed x{factor:.2f}, video {video_seconds:.1f}s, {total_frames} frames")

    ff = subprocess.Popen(
        ["ffmpeg", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}",
         "-r", str(FPS), "-i", "-", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p",
         "-movflags", "+faststart", OUT],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    screen = Screen(cap["cols"])
    chunks = cap["chunks"]
    ci = 0
    for frame in range(total_frames + 1):
        t = frame / FPS * factor
        while ci < len(chunks) and chunks[ci][0] <= t:
            screen.feed(chunks[ci][1])
            ci += 1
        ff.stdin.write(draw(screen).tobytes())
    # Hold the final frame ~2s.
    final = draw(screen).tobytes()
    for _ in range(2 * FPS):
        ff.stdin.write(final)
    ff.stdin.close()
    ff.wait()
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
