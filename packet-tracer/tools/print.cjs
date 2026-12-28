'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function printBook() {
  const root = path.resolve(__dirname, '..');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ offline: true });
    await page.emulateMedia({ media: 'print' });
    await page.goto(pathToFileURL(path.join(root, 'handbook.html')).href);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map(image => image.decode()));
    });
    const pages = await page.$$eval('.sheet', sheets => sheets.map(sheet => {
      const bottom = sheet.querySelector('main').getBoundingClientRect().bottom;
      const foot = sheet.querySelector('footer').getBoundingClientRect().top;
      const overflow = [...sheet.querySelectorAll('table, .note, .navy, .steps, p')].some(
        node => node.scrollWidth > node.clientWidth + 1
      );
      return { gap: Math.round(foot - bottom), overflow };
    }));
    console.table(pages);
    if (pages.length !== 6 || pages.some(p => p.gap < 8 || p.overflow)) {
      throw new Error('请先检查页数、页脚留白与横向溢出。');
    }
    await page.pdf({
      path: path.join(root, 'handbook.pdf'), preferCSSPageSize: true,
      printBackground: true, displayHeaderFooter: false, tagged: true
    });
  } finally {
    await browser.close();
  }
}

printBook().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
