// Run against built assets. Every request is intercepted; no live Console or
// translation provider is contacted. Optional CONSOLE_BROWSER_DIST tests an image export.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { SUPPORTED_LANGUAGES } from '../../api/src/services/i18nService.js';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const web = fileURLToPath(new URL('../', import.meta.url));
const root = resolve(process.env.CONSOLE_BROWSER_DIST || resolve(web, 'dist'));
const seed = JSON.parse(readFileSync(resolve(web, '../api/data/i18n-translations-db.json'), 'utf8'));
const compiled = ts.transpileModule(readFileSync(resolve(web, 'src/features/server/homeStatusFixtures.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { statusText, READY_READINESS } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
const rtl = new Set(['AR', 'HE', 'FA', 'UR']);
let firstRun = false;
let translationUploads = 0;
let suggestion;
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => sessionStorage.setItem('dune-console:active-tab', 'Home'));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname !== 'console.test') return route.abort();
    if (url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/i18n/translate') translationUploads++;
      if (request.method() === 'POST' && url.pathname === '/api/i18n/suggestions') {
        suggestion = JSON.parse(request.postData());
        return route.fulfill({status:201,json:{id:'125e4567-e89b-42d3-a456-426614174000',status:'pending'}});
      }
      if (request.method() !== 'GET') return route.abort();
      let body = { ok: true, stdout: '', items: [], tasks: [], entries: [], addons: [], pending: [], byTarget: [], rows: [], total: 0 };
      if (url.pathname === '/api/auth/state') body = { authenticated: true, csrfToken: 'fixture', config: { version: '1.4.56' } };
      if (url.pathname === '/api/setup/state') body = { files: { complete: !firstRun }, config: {} };
      if (url.pathname === '/api/settings') body = { config: {}, files: {}, serverStartup: { settings: {} } };
      if (url.pathname === '/api/server/status') body = { stdout: statusText(), sampledAt: new Date().toISOString() };
      if (url.pathname === '/api/server/readiness') body = { stdout: READY_READINESS, sampledAt: new Date().toISOString() };
      if (url.pathname === '/api/server/performance') body = null;
      if (url.pathname === '/api/server/restart-history') body = { rows: [], lastBattlegroupRestart: null };
      if (url.pathname === '/api/i18n/languages') body = {
        totalSourceStrings: seed.sourceStrings.length,
        languages: SUPPORTED_LANGUAGES.map(language => ({ ...language, translatedCount: seed.sourceStrings.length, coveragePercent: 100, cachedInDb: true })),
        mesh: { peerSyncEnabled: false, peers: [] }, autoSyncLanguages: []
      };
      if (url.pathname === '/api/i18n/translations') {
        const lang = url.searchParams.get('lang') || 'EN';
        body = { lang, dir: rtl.has(lang) ? 'rtl' : 'ltr', translations: lang==='EN'?Object.fromEntries(seed.sourceStrings.map(source=>[source,source])):seed.translations[lang] || {} };
      }
      return route.fulfill({ json: body });
    }
    const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + '/') || !existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' })[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  async function selectLanguage(lang) {
    await page.evaluate(lang => {
      localStorage.setItem('dune-console:language', lang);
      dispatchEvent(new CustomEvent('dune-console:language-change', { detail: { lang } }));
    }, lang);
    await page.waitForFunction(lang => document.documentElement.lang === lang.toLowerCase(), lang);
    assert.equal(await page.locator('html').getAttribute('dir'), rtl.has(lang) ? 'rtl' : 'ltr');
  }
  async function checkBackdrop(lang, width) {
    await page.setViewportSize({ width, height: 1000 });
    const bounds = await page.evaluate(() => {
      const background = document.querySelector('.sp-sky, .home-backdrop').getBoundingClientRect();
      const main = document.querySelector('main').getBoundingClientRect();
      return { left: background.left, right: background.right, mainLeft: main.left, mainRight: main.right };
    });
    assert.ok(bounds.left <= bounds.mainLeft + 1 && bounds.right >= bounds.mainRight - 1, `${lang} at ${width}px: background does not cover main content: ${JSON.stringify(bounds)}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${lang}: horizontal overflow at ${width}px`);
    if (!firstRun) {
      const shortcut = languageButton;
      // It moves between the rail and the top bar after a resize, so give it a moment.
      await shortcut.waitFor({ timeout: 5000 }).catch(() => assert.fail(`${lang}: language icon hidden at ${width}px`));
      assert.equal(await shortcut.innerText(), '', 'Language shortcut should be icon-only');
      // A reading taken while it moves finds nothing, so read again.
      let icon = await shortcut.boundingBox();
      for (let tries = 0; !icon && tries < 20; tries++) {
        await page.waitForTimeout(50);
        icon = await shortcut.boundingBox();
      }
      assert.ok(icon, `${lang}: language icon missing at ${width}px`);
      assert.ok(icon.width >= 44 && icon.height >= 44, 'Language icon needs a usable touch target');
      assert.ok(icon.x >= 0 && icon.x + icon.width <= width + 1, 'Language shortcut fits the viewport');
      await shortcut.click({ trial: true });
      const links = page.locator('.sp-community-links a');
      assert.equal(await links.count(), 2, 'Discord and Support are available in all languages');
      for (const link of await links.all()) {
        await link.click({ trial: true });
        assert.ok(await link.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'Community link text fits');
      }
    }
  }
  await page.goto('http://console.test/');
  await page.locator('.sp-sky').waitFor({ state: 'attached' });
  // The shortcut moves from the rail to the top bar at the mobile breakpoint.
  // Locate it by its decorative globe since its name can be translated.
  const languageButton = page.locator('.sp-shell button:has(svg.lucide-globe)');
  for (const lang of ['EN', 'HE']) {
    await selectLanguage(lang);
    await page.setViewportSize({ width: 390, height: 1000 });
    assert.equal(await page.locator('.sp-rail-nav button').filter({ hasText: /^Language$/ }).count(), 0);
    await languageButton.click();
    await page.locator('.language-panel').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${lang}: Language page overflows on mobile`);
    assert.equal(await languageButton.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('dune-console:active-tab')), 'Home');
    await page.locator('.language-picker-heading > button').click();
    await page.locator('.language-panel').waitFor({ state: 'hidden' });
    assert.equal(await languageButton.getAttribute('aria-expanded'), 'false');
  }
  for (const lang of ['EN', 'DE', 'ES', 'AR', 'HE', 'FA', 'UR']) {
    await selectLanguage(lang);
    for (const width of [320, 390, 768, 1440, 1920]) await checkBackdrop(lang, width);
    if (lang !== 'EN') {
      for (const source of ['Players Online', 'CPU Load', 'Version']) {
        const key = Object.keys(seed.translations[lang]).find(key => key.toLowerCase() === source.toLowerCase());
        assert.ok(key, `${lang}: missing ${source}`);
        await page.getByText(seed.translations[lang][key], { exact: true }).first().waitFor();
      }
    }
  }
  await selectLanguage('EN');
  await page.setViewportSize({width:390,height:1000});
  await languageButton.click();
  if(process.env.TRANSLATION_SCREENSHOTS)await page.screenshot({path:resolve(process.env.TRANSLATION_SCREENSHOTS,'console-language-picker.png')});
  await page.getByRole('button',{name:'Suggest a Translation Fix'}).click();
  await page.getByLabel('Language',{exact:true}).selectOption('DE');
  await page.getByLabel('Find the Incorrect Text').fill('Home');
  await page.locator('.language-phrase-results button').filter({has:page.getByText('Home',{exact:true})}).first().click();
  await page.getByLabel('Your Correction').fill('Reviewed Startseite');
  await page.getByLabel('Name for Credits (Optional)').fill('Fixture Translator');
  if(process.env.TRANSLATION_SCREENSHOTS)await page.screenshot({path:resolve(process.env.TRANSLATION_SCREENSHOTS,'console-translation-correction.png')});
  await page.getByRole('button',{name:'Submit Correction'}).click();
  await page.getByText('Thank You for Your Suggestion').waitFor();
  assert.deepEqual(suggestion,{lang:'DE',source:'Home',translation:'Reviewed Startseite',credit:'Fixture Translator'});
  await page.getByRole('button',{name:'Done',exact:true}).click();
  // First-run setup uses the same observer and a full-width background.
  firstRun = true;
  await page.reload();
  await page.locator('.setup-only-shell .home-backdrop').waitFor({ state: 'attached' });
  for (const lang of ['EN', 'HE']) {
    await selectLanguage(lang);
    for (const width of [390, 1440]) await checkBackdrop(lang, width);
  }
  assert.equal(translationUploads, 0);
  assert.deepEqual(errors, []);
  console.log('PASS: language picker and community links in LTR/RTL/mobile, translated Home and background at five widths, setup in both directions, zero uploads or browser errors.');
} finally {
  await browser.close();
}
