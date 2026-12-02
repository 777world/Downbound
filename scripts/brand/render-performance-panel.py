#!/usr/bin/env python3
"""Render a compact README benchmark panel from the recorded source-engine results.

Run with Pillow installed: python scripts/brand/render-performance-panel.py
Uses the repository's Inter font, approved lockup, and Obsidian theme.
All figures are recorded measurements; animation is a reveal, not a live timer.
"""
import json
from pathlib import Path
from statistics import median
from functools import lru_cache
from PIL import Image, ImageDraw, ImageFont, ImageChops

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "docs/benchmarks/dec01-source-evidence.json"
OUT = ROOT / "docs/benchmarks/performance-panel.gif"
matrices = json.loads(DATA.read_text(encoding="utf-8"))
theme = next(t["colors"] for t in json.loads(
    (ROOT / "src/shared/themes.json").read_text(encoding="utf-8")) if t["id"] == "graphite")
records = {}
total = wins = 0
for matrix in matrices:
    for row in matrix["summary"]:
        values = []
        for app, field in (("Downbound", "downboundMs"), ("MDM 0.5.2 CLI", "mdmMs")):
            runs = [r for r in matrix["rows"] if r["app"] == app and r["profile"] == row["profile"]]
            assert len(runs) == row["runsPerApp"] and all(r["passed"] and len(r["sha256"]) == 64 for r in runs)
            assert abs(median(r["durableCompletionMs"] for r in runs) - row[field]) < 0.001
            total += len(runs)
            values.append(row[field] / 1000)
        wins += values[0] < values[1]
        records[(matrix["id"], row["profile"])] = values
assert total == 50 and len(records) == 7 and wins == 6
selected = [
    ("Python ZIP", "10.62 MiB / public HTTPS", "dec01-public-https", "python-embed"),
    ("curl archive", "2.64 MiB / public HTTPS", "dec01-public-https", "curl-source"),
    ("Single stream + latency", "64 MiB / local HTTP", "dec01-fresh-http", "64-single-latency"),
]
W, H = 960, 352
FONT = ROOT / "src/renderer/assets/fonts/Inter-Variable.ttf"
@lru_cache
def font(size, weight=400):
    f = ImageFont.truetype(str(FONT), size)
    axes = f.get_variation_axes()
    f.set_variation_by_axes([weight if b"Weight" == a["name"] else a["default"] for a in axes])
    return f

lock = Image.open(ROOT / "assets/brand/lockup-horizontal-white.png").convert("RGBA")
lock.thumbnail((144, 26), Image.Resampling.LANCZOS)
def frame(progress):
    im = Image.new("RGB", (W, H), theme["--bg"])
    d = ImageDraw.Draw(im)
    def txt(x,y,s,size=17,w=400,color="--text",anchor=None):
        d.text((x,y),s,font=font(size,w),fill=theme.get(color,color),anchor=anchor)
    d.rounded_rectangle((0,0,W-1,H-1), radius=12, fill=theme["--panel"], outline=theme["--line"])
    txt(24,18,"Performance",27,600)
    txt(24,52,"Dec 1, 2026 / Source engine vs. MDM 0.5.2 CLI",15,400,"--muted")
    im.paste(lock,(W-24-lock.width,20),lock)
    txt(W-24,57,f"{wins}/7 lower medians   /   {total} verified runs",15,500,"--secondary","ra")
    d.line((24,85,W-24,85),fill=theme["--line"])
    txt(24,99,"WORKLOAD",12,600,"--muted")
    txt(415,99,"DOWNBOUND",12,600,"--muted")
    txt(681,99,"MDM 0.5.2 CLI",12,600,"--muted")
    for i,(name,sub,matrix,profile) in enumerate(selected):
        y=124+i*61
        vals=records[(matrix,profile)]
        txt(24,y,name,18,600)
        txt(24,y+24,sub,13,400,"--muted")
        for x,v,j in zip((415,681),vals,(0,1)):
            faster=v==min(vals)
            txt(x,y,f"{v:.3f} s",18,600 if faster else 400,"--text" if faster else "--secondary")
            if faster: txt(x+218,y+3,"Lower",13,500,"#8bd6a8","ra")
            d.rounded_rectangle((x,y+32,x+218,y+37),radius=2,fill=theme["--raised"])
            length=max(1,round(218*(v/1.8)))
            # Reveal the measured bar without moving its exact numeric label.
            if progress>0:
                d.rounded_rectangle((x,y+32,x+max(1,round(length*progress)),y+37),radius=2,
                    fill=theme["--text"] if j==0 else "#737e86")
        d.line((24,y+53,W-24,y+53),fill=theme["--line-soft"])
    txt(24,315,"Selected medians / Lower time is better / SHA-256 verified",13,500,"--secondary")
    txt(W-24,315,"Not a v1.0.2 installer benchmark",13,400,"--muted","ra")
    return im
# One short reveal, then stay on the final frame. No distracting endless loop.
steps=[.2,.4,.6,.8,1]
frames=[frame(p) for p in steps]
palette=frames[-1].quantize(colors=128)
frames=[f.quantize(palette=palette,dither=Image.Dither.NONE) for f in frames]
frames[0].save(OUT,save_all=True,append_images=frames[1:],duration=[100,100,100,100,5000],disposal=2,optimize=True)
with Image.open(OUT) as im:
    assert im.size==(W,H) and im.n_frames==len(steps) and "loop" not in im.info
    im.seek(im.n_frames-1)
    assert ImageChops.difference(im.convert("RGB"), frames[-1].convert("RGB")).getbbox() is None
print(f"Verified {total} runs, {wins}/7 medians, {OUT.stat().st_size} bytes.")
