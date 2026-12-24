// Renders the toolbar and store icons from one SVG.
import sharp from 'sharp';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <rect x="1" y="1" width="22" height="22" rx="6" fill="#0f766e"/>
  <path d="M8 5.5l4 4 4-4M8 18.5l4-4 4 4M6.5 12h11" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

for (const size of [16, 32, 48, 128]) {
  await sharp(Buffer.from(svg), { density: 72 * (size / 24) * 4 })
    .resize(size, size)
    .png()
    .toFile(`static/icons/icon${size}.png`);
}
console.log('icons written');
