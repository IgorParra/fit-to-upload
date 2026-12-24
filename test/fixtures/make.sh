#!/usr/bin/env bash
# Builds the test media: a 20 s 1080p video (~36 MB) with title and location metadata,
# a 5 s clip, a JPEG with GPS EXIF, test PDFs and a ZIP. Needs ffmpeg, qpdf, zip and Python
# with Pillow, NumPy and piexif.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f sample-36mb.mp4 ]; then
  ffmpeg -loglevel error -y \
    -f lavfi -i "mandelbrot=size=1920x1080:rate=30" \
    -f lavfi -i "sine=frequency=330:sample_rate=48000" \
    -t 20 -vf "noise=alls=12:allf=t,format=yuv420p" \
    -c:v libx264 -preset veryfast -b:v 14M -minrate 14M -maxrate 14M -bufsize 14M -x264-params nal-hrd=cbr \
    -c:a aac -b:a 128k \
    -metadata title="Private title" -metadata location="+37.7749-122.4194/" \
    -movflags +faststart sample-36mb.mp4
fi

if [ ! -f photo-gps.jpg ]; then
  python3 - <<'PY'
import piexif
from PIL import Image
import numpy as np
rng = np.random.default_rng(7)
h, w = 3000, 4000
y, x = np.mgrid[0:h, 0:w]
base = np.stack([(x / w * 255), (y / h * 255), ((x + y) / (w + h) * 255)], axis=-1)
img = np.clip(base + rng.normal(0, 40, (h, w, 3)), 0, 255).astype('uint8')
gps = {
    piexif.GPSIFD.GPSLatitudeRef: b'S', piexif.GPSIFD.GPSLatitude: ((25, 1), (25, 1), (0, 1)),
    piexif.GPSIFD.GPSLongitudeRef: b'W', piexif.GPSIFD.GPSLongitude: ((49, 1), (16, 1), (0, 1)),
}
exif = piexif.dump({'0th': {piexif.ImageIFD.Make: b'TestCam'}, 'GPS': gps})
Image.fromarray(img).save('photo-gps.jpg', quality=92, exif=exif)
PY
fi
if [ ! -f clip-5s.mp4 ]; then
  ffmpeg -loglevel error -y \
    -f lavfi -i "mandelbrot=size=1920x1080:rate=30:start_scale=1.5" \
    -f lavfi -i "sine=frequency=440:sample_rate=48000" \
    -t 5 -vf "noise=alls=12:allf=t,format=yuv420p" \
    -c:v libx264 -preset veryfast -b:v 12M -minrate 12M -maxrate 12M -bufsize 12M -x264-params nal-hrd=cbr \
    -c:a aac -b:a 128k -movflags +faststart clip-5s.mp4
fi

if [ ! -f photos.pdf ]; then
  python3 - <<'PY'
import numpy as np, piexif
from PIL import Image
rng = np.random.default_rng(3)
def noisy(h, w, alpha=False):
    y, x = np.mgrid[0:h, 0:w]
    base = np.stack([x / w * 255, y / h * 255, (x + y) / (w + h) * 255], axis=-1)
    img = np.clip(base + rng.normal(0, 30, (h, w, 3)), 0, 255).astype('uint8')
    if not alpha:
        return Image.fromarray(img)
    a = np.where(((x - w / 2) ** 2 + (y - h / 2) ** 2) < (min(w, h) / 2.2) ** 2, 255, 0).astype('uint8')
    return Image.fromarray(np.dstack([img, a]), 'RGBA')
noisy(2000, 3000).save('pdf-photo.jpg', quality=92)
noisy(1000, 1500, alpha=True).save('pdf-alpha.png')
exif = piexif.dump({'0th': {piexif.ImageIFD.Orientation: 6}})
noisy(1500, 2000).save('pdf-rotated.jpg', quality=92, exif=exif)
PY
  node make-pdfs.mjs
  qpdf --encrypt user owner 256 -- photos.pdf encrypted.pdf
fi

if [ ! -f evidence.zip ]; then
  printf 'Claim 48213\nNotes from the inspection.\n%.0s' $(seq 1 400) > notes.txt
  zip -q -0 evidence.zip photo-gps.jpg clip-5s.mp4 notes.txt
fi

ls -la sample-36mb.mp4 clip-5s.mp4 photo-gps.jpg photos.pdf text-only.pdf signed.pdf encrypted.pdf evidence.zip
