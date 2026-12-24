// Test PDFs: photos (JPEG, transparent PNG, JPEG with EXIF orientation) with text and a title,
// a text-only PDF, and a signed one. The encrypted copy is made by qpdf in make.sh.
import { PDFDocument, PDFHexString, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('.', import.meta.url).pathname;
const read = (f) => readFileSync(dir + f);

async function photos() {
  const doc = await PDFDocument.create();
  doc.setTitle('Claim 48213 evidence');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const items = [
    ['pdf-photo.jpg', 'jpg', 'Front bumper, close-up'],
    ['pdf-alpha.png', 'png', 'Damage diagram with transparency'],
    ['pdf-rotated.jpg', 'jpg', 'Side panel, phone photo'],
  ];
  for (const [file, kind, caption] of items) {
    const page = doc.addPage([842, 595]);
    const img = kind === 'jpg' ? await doc.embedJpg(read(file)) : await doc.embedPng(read(file));
    const scale = Math.min(760 / img.width, 440 / img.height);
    page.drawText(`Claim 48213 · ${caption}`, { x: 40, y: 550, size: 18, font, color: rgb(0.1, 0.1, 0.1) });
    page.drawImage(img, { x: 40, y: 60, width: img.width * scale, height: img.height * scale });
  }
  writeFileSync(dir + 'photos.pdf', await doc.save());
}

async function textOnly() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < 40; p++) {
    const page = doc.addPage();
    for (let l = 0; l < 50; l++) page.drawText(`Line ${l} of page ${p}: policy terms and conditions apply.`, { x: 40, y: 800 - l * 15, size: 10, font });
  }
  writeFileSync(dir + 'text-only.pdf', await doc.save({ useObjectStreams: false }));
}

async function signed() {
  const doc = await PDFDocument.load(read('photos.pdf'));
  const ctx = doc.context;
  const sig = ctx.register(ctx.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', ByteRange: [0, 100, 200, 300], Contents: PDFHexString.of('00'.repeat(64)) }));
  const field = ctx.register(ctx.obj({ FT: 'Sig', T: PDFHexString.fromText('Signature1'), V: sig }));
  doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [field], SigFlags: 3 }));
  writeFileSync(dir + 'signed.pdf', await doc.save());
}

await photos();
await textOnly();
await signed();
console.log('pdfs written');
