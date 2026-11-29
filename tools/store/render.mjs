// Картинка для Google Play 1024×500 із tools/store/feature.html (значок, «РЕЙС — навігатор для фур», знімок рейсу з store/).
// Запуск із кореня сховища:  node tools/store/render.mjs   → store/feature-1024x500.png (24-бітний PNG, без прозорості — так вимагає Google Play)
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url)), OUT = join(HERE, '..', '..', 'store', 'feature-1024x500.png');
const exe = process.env.CHROME || '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const b = await chromium.launch({ executablePath: existsSync(exe) ? exe : undefined, args: ['--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 1024, height: 500 }, deviceScaleFactor: 1 });
await p.goto('file://' + join(HERE, 'feature.html')); await p.waitForTimeout(800);
await p.screenshot({ path: OUT, type: 'png', omitBackground: false }); await b.close();
console.log('→', OUT);
