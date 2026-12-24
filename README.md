# Fit to Upload

Chrome extension that shrinks videos, images, PDFs and ZIPs to fit a site's upload limit, then uploads them again. Everything runs in your browser.

![A claim portal refuses a 29.5 MB video. The extension compresses it to 9.33 MB and sends it again.](docs/demo.gif)

<sub>Fictional demo site. The compression wait plays at 2.5x speed.</sub>

## Why

I first built this for a two-person insurance operations team. They send photos and videos as claim evidence to insurers' upload portals, and those portals cap file size. Before, they shrank each file by hand with free or paid tools. With the extension, the portal refuses the file, the extension shrinks it to the limit and the upload goes through.

The team uses that version on insurers' portals. This repository is a public rewrite, written from scratch.

## What it does

- **Catches the limit before the upload.** If the page states it next to the field ("max 10 MB", "até 10 MB", a `data-max-size` attribute), the extension stops the oversized file before the site sees it and offers to compress it.
- **Reacts when the site refuses the file.** If the limit isn't stated, it watches for a refusal: an error message on the page, an `alert()`, or an HTTP 413 response. It reads the limit from the message when there is one, and suggests a value you can correct when there isn't.
- **Learns per field.** A limit read from a refusal, or confirmed by you, is saved for that field only. Other fields on the same site are not affected. You can also set a limit per site from the toolbar icon.
- **Video to a target size.** It picks bitrate and resolution so the file lands under the target, and runs another pass if the first one misses. Output is H.264 with AAC audio in MP4, encoded with WebCodecs, the browser's own encoder.
- **Images.** JPG, PNG and WebP, down to the target. It tries the best quality that fits first, then smaller dimensions. Transparent images keep their transparency.
- **PDF.** Only the images inside are re-encoded. Text, links and forms stay as they are, and the text stays selectable. A lossless pass runs first.
- **ZIP.** Recompresses an existing ZIP without loss first, then, if you allow it, shrinks the photos, videos and PDFs inside. Names, dates and permissions are kept.
- **Editor page.** Compress a file without any site, trim videos (set start and end from the player, drag the handles or type the time), or drop several files to build a new ZIP.

Results from the test suite, on a 2-core cloud VM with no GPU:

| Input | Target | Output | Time |
| --- | --- | --- | --- |
| Video, 1080p, 20 s, 35.4 MB | 5 MB | 4.64 MB | about 10 s |
| Video, 1080p, 12 s, 29.5 MB | 10 MB | 9.33 MB | about 11 s |
| Video trimmed to 7 s in the editor | 3 MB | 2.88 MB | about 8 s |
| Photo, 4000 × 3000, 8.7 MB | 3 MB | 2.88 MB | about 2 s |
| PDF, 3 pages of photos, 10.1 MB | 2 MB | 1.92 MB | about 2 s |
| ZIP with a photo, a 5 s video and notes, 16.9 MB | 6 MB | 5.68 MB | about 4 s |

The PDF pages render within 41 to 44 dB PSNR of the original, so they look the same at normal size.

## Demos

Each demo uses a fictional site or the editor, with test files. Where a label says so, the compression wait plays at 2.5x speed.

**The page states the limit, so the photo is caught before the upload.**

![The field says "up to 5 MB". The extension stops an 8.7 MB photo, compresses it to 4.75 MB and sends it.](docs/before-upload.gif)

**The server answers HTTP 413 without saying the limit. You set the target, and the PDF goes through.**

![A police report PDF of 10.1 MB is refused with a 413. The target is set to 2 MB and the PDF is sent at 1.85 MB.](docs/pdf-413.gif)

**Trim in the editor: take the start from the player, drag the end, compress to a target.**

![A 12 s video is trimmed to 6.7 s and compressed to 3.85 MB for a 4 MB target.](docs/trim.gif)

**Shrink an existing ZIP, including the photo and video inside.**

![A 16.9 MB ZIP with a photo, a video and notes is shrunk to 5.67 MB for a 6 MB target.](docs/zip.gif)

**Drop several files to build one ZIP under a target size.**

![Three files totaling 16.9 MB become a 4.69 MB ZIP for a 5 MB target.](docs/new-zip.gif)

## Privacy and security

- **No network calls.** The extension's own code makes no requests. Its pages (editor and popup) also run under a Content Security Policy that blocks the network: a test confirms Chrome refuses a `fetch` to an outside site from the editor.
- **Metadata removed.** Videos are written with no metadata tags. Tests confirm the title and location from the source are gone. Images are redrawn on a canvas, which drops EXIF. Tests confirm GPS is gone.
- **Signed and encrypted PDFs are refused.** Any change would break a digital signature, so the extension says so instead of trying.
- **Trims re-encode.** Every trim is a full re-encode, so nothing from before the start stays in the file. A test compares the first output frame with the source at the trim point.
- **Small permission set.** Only `storage`. No `tabs`, no `scripting`. The content scripts run on all sites, because any site can have an upload field.
- **One script in the page's own world.** It wraps `alert()`, `fetch` and `XMLHttpRequest` to notice refusals, and passes only "alert text" or "got a 413" to the extension. It reads no other page data.

What it does not cover:

- Files that already fit, and files you send with **Send original**, go out untouched, metadata included.
- PDF title and author are kept. Files inside a ZIP keep their names and dates.
- Limits are stored unencrypted in the browser: site origins, and page paths with a field name for learned limits.
- A page can tell that the extension is installed, for example by seeing its panel.
- This is a review of my own code and its dependencies, not an independent audit.

## How it was built

I built both versions with AI coding agents (Claude). I set the requirements and made the trade-offs, and the test suite checks the behavior. The first version took about an hour.

One example from that first build: the agent rated two risks as high, tampering with the installed folder and installs in developer mode. I pushed back. Tampering needs write access to the machine first, and the team would not install an extension from outside the store on their own. We moved the effort to risks that happen in normal use: location metadata in videos, and hidden frames left by a fast cut. This rewrite keeps both fixes and has tests for them.

## Tests

- 49 unit tests for limit detection, video sizing and ZIP handling. They include two bugs found in the first version: the accent in "até" breaking the match, and "84MiB). Max" read as the limit. The ZIP tests check contents, dates, permissions and comments against `zip` and `unzip`, plus password-protected, invalid and corrupted archives.
- 17 end-to-end tests in Chrome with the built extension loaded, against a local fake site that refuses files in each supported way: a stated limit, an error message with and without the limit, `alert()`, HTTP 413, a per-site limit, a page with a strict CSP and COEP, and a field the site removes after refusing. One test covers the third bug from the first version: a limit learned on one field must not apply to another. Others cover the editor trim, the network block, AAC audio, PDFs (pages, text, title and rendered quality checked with Poppler), refused PDFs, ZIP recompression and creating a ZIP.

```bash
npm ci
npm run fixtures   # test media; needs ffmpeg, qpdf, zip and Python with Pillow, NumPy and piexif
CHROME_PATH=/path/to/chromium npm test
```

Branded Google Chrome no longer loads unpacked extensions from the command line, so point `CHROME_PATH` to Chromium or Chrome for Testing.

## Install

Built for Chromium browsers (Chrome, Edge, Brave). Tested on Chrome for Testing 158.

```bash
npm ci
npm run build
```

Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `dist/` folder. Reload tabs that were open before the install.

## Limitations

- Drag-and-drop areas that don't use a file input are not detected.
- Video output is always MP4. A field that only takes `.mov` or `.webm` would refuse it.
- Chrome on Linux has no AAC encoder, so a WebAssembly AAC encoder fills in. It runs in a worker; on pages whose CSP blocks workers, audio falls back to Opus.
- No GIF, HEIC or animated images.
- PDFs that are mostly text barely shrink. CMYK images, 1-bit scans and images with masks are left as they are.
- ZIP64 archives (over 4 GB or 65,535 files) and password-protected ZIPs are refused. WebM and MKV videos inside a ZIP are left as they are, so their format doesn't change.
- The editor doesn't take folders. Select the files inside them.
- Refusal messages are recognized in English and Portuguese.
- On forms with a **Send** button, the extension swaps the file, but the final click is yours.
- If the site removes the field after refusing the file, the panel offers the smaller file as a download instead.

## Stack

TypeScript, Chrome Manifest V3, WebCodecs through [Mediabunny](https://mediabunny.dev), [pdf-lib](https://pdf-lib.js.org), [fflate](https://github.com/101arrowz/fflate), esbuild, Vitest and Playwright.

## License

MIT. Mediabunny and its AAC encoder are MPL-2.0. The AAC encoder includes FFmpeg's AAC encoder compiled to WebAssembly, under LGPL-2.1. pdf-lib and fflate are MIT. Their notices and license texts ship in `dist/`.
