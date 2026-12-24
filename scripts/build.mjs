import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

const outdir = 'dist';

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await cp('static', outdir, { recursive: true });
// Worker files for the editor, whose CSP does not allow blob: workers.
await mkdir(`${outdir}/vendor`, { recursive: true });
await cp('node_modules/mediabunny/dist/bundles/mediabunny.worker.js', `${outdir}/vendor/mediabunny.worker.js`);
await cp('node_modules/@mediabunny/aac-encoder/dist/bundles/mediabunny-aac-encoder.worker.js', `${outdir}/vendor/mediabunny-aac-encoder.worker.js`);
// The AAC encoder contains FFmpeg's encoder (LGPL-2.1) compiled to WebAssembly; ship its license.
await cp('node_modules/@mediabunny/aac-encoder/licenses', `${outdir}/licenses/aac-encoder`, { recursive: true });

await build({
  entryPoints: {
    content: 'src/content/content.ts',
    'main-world': 'src/content/main-world.ts',
    editor: 'src/editor/editor.ts',
    popup: 'src/popup/popup.ts',
  },
  outdir,
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  legalComments: 'linked',
  logLevel: 'info',
});

// Loaded on demand by the content script, so pages don't parse the encoder until it's needed.
await build({
  entryPoints: { compressor: 'src/compress/index.ts' },
  outdir,
  bundle: true,
  format: 'esm',
  target: 'chrome120',
  legalComments: 'linked',
  logLevel: 'info',
});
