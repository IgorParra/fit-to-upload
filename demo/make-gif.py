"""Turns the recordings in demo/out into GIFs in docs/.

Each scene's compression wait (between its fastStart and fastEnd marks) plays at 2.5x speed,
with a label saying so. Everything else is real time. The "refused" scene is the README's
main demo, so it becomes docs/demo.gif plus docs/demo.mp4 for sharing.

Usage: python3 demo/make-gif.py [scene ...]
"""
import glob
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'out')
DOCS = os.path.join(HERE, '..', 'docs')
FAST = 2.5
# Editor scenes leave the bottom of the window empty; crop it.
CROP_HEIGHT = {'zip': 560, 'new-zip': 560}
# Where the speed label goes: portal scenes have room top right, editor scenes bottom left.
LABEL_BOTTOM_LEFT = {'trim', 'zip', 'new-zip'}
NAMES = {'refused': 'demo'}
# The trim demo shows a playing video, which costs far more in a GIF; use fewer frames and pixels.
GIF_LOOK = {'trim': (10, 840, 96)}

font = next(iter(glob.glob('/usr/share/fonts/**/InterDisplay-Medium.otf', recursive=True)), None) \
    or glob.glob('/usr/share/fonts/**/Inter*.otf', recursive=True)[0]
os.makedirs(DOCS, exist_ok=True)


def run(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def build(scene):
    src = os.path.join(OUT, f'{scene}.webm')
    marks = json.load(open(os.path.join(OUT, f'{scene}.json')))
    crop = f',crop=1280:{CROP_HEIGHT[scene]}:0:0' if scene in CROP_HEIGHT else ''
    pos = 'x=24:y=h-th-24' if scene in LABEL_BOTTOM_LEFT else 'x=w-tw-34:y=74'
    label = (f"drawtext=fontfile={font}:text='{FAST}x speed':fontsize=22:fontcolor=white:"
             f"box=1:boxcolor=0x1f2328@0.75:boxborderw=10:{pos}")
    start, end = 0.35, marks['end']
    if 'fastStart' in marks:
        a1 = marks['fastStart'] + 0.5
        b1 = marks['fastEnd'] - 0.2
        graph = (
            f"[0:v]trim={start}:{a1},setpts=PTS-STARTPTS{crop}[a];"
            f"[0:v]trim={a1}:{b1},setpts=(PTS-STARTPTS)/{FAST}{crop},{label}[b];"
            f"[0:v]trim={b1}:{end},setpts=PTS-STARTPTS{crop}[c];"
            "[a][b][c]concat=n=3:v=1:a=0,fps=24[v]"
        )
    else:
        graph = f"[0:v]trim={start}:{end},setpts=PTS-STARTPTS{crop},fps=24[v]"
    name = NAMES.get(scene, scene)
    mp4 = os.path.join(OUT, f'{name}.mp4')
    run('-i', src, '-filter_complex', graph, '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast',
        '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4)
    gif = os.path.join(DOCS, f'{name}.gif')
    fps, width, colors = GIF_LOOK.get(scene, (12, 960, 128))
    run('-i', mp4, '-filter_complex',
        f'fps={fps},scale={width}:-1:flags=lanczos,split[x][y];[x]palettegen=max_colors={colors}:stats_mode=diff[p];'
        '[y][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', gif)
    if scene == 'refused':
        os.replace(mp4, os.path.join(DOCS, 'demo.mp4'))
    dur = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', gif],
                         capture_output=True, text=True).stdout.strip()
    print(f'{os.path.basename(gif)}: {os.path.getsize(gif) / 1e6:.2f} MB, {float(dur):.1f} s')


scenes = sys.argv[1:] or sorted(os.path.basename(p)[:-5] for p in glob.glob(os.path.join(OUT, '*.json')))
for s in scenes:
    build(s)
