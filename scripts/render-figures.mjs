// Renders each text diagram images/<name>.txt to images/<name>.png, using the Chromium that
// Playwright installs for `npm run test:web`. The PNG is what the pages show: images work
// everywhere, text diagrams don't (phone browsers' monospace fonts lack the glyphs), and
// `vsce package` refuses SVG images in README.md.
//
// The look: DejaVu Mono (from @fontsource/dejavu-mono), which has the box-drawing and arrow glyphs
// at the same width as its letters, in the extension icon's cyan on the documentation site's dark
// code-block grey (a retro monitor that reads on light and dark pages), with rounded, transparent
// corners. It is drawn at 3x for pinch-zoom, and README.md shows it at 1x with <img width="…">,
// the width this prints. The text colour is solid (translucent glyphs darken where neighbours
// overlap, dotting the lines), and the font size makes each character exactly 26 device pixels
// wide (no seams between them).
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const images = new URL('../images/', import.meta.url);
const font = (await readFile(
  createRequire(import.meta.url).resolve('@fontsource/dejavu-mono/files/dejavu-mono-latin-400-normal.woff2'),
)).toString('base64');
const escape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const names = (await readdir(images)).filter(f => f.endsWith('.txt')).map(f => f.slice(0, -4));
// Greyscale antialiasing: sub-pixel (LCD) text would give the glyphs coloured fringes.
const browser = await chromium.launch({ args: ['--disable-lcd-text'] });
try {
  const page = await browser.newPage({ deviceScaleFactor: 3 });
  for (const name of names) {
    const text = (await readFile(new URL(`${name}.txt`, images), 'utf8')).replace(/\n+$/, '');
    await page.setContent(`<html><head><style>
      @font-face { font-family: 'DejaVu Mono'; src: url(data:font/woff2;base64,${font}) format('woff2'); }
      body { margin: 0; }
      pre { display: inline-block; margin: 0; padding: 20px 24px; background: #1b1b1f;
            border-radius: 8px; color: #22d3ee; font: 14.395px/1.7 'DejaVu Mono', monospace; }
    </style></head><body><pre>${escape(text)}</pre></body></html>`);
    await page.evaluate(() => document.fonts.ready);
    const pre = page.locator('pre');
    await pre.screenshot({ path: new URL(`${name}.png`, images).pathname, omitBackground: true });
    const { width } = await pre.boundingBox();
    console.log(`Wrote images/${name}.png (show it at width="${Math.round(width)}")`);
  }
} finally {
  await browser.close();
}
