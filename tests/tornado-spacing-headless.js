// Headless check of the funnel spacing guard in the real app. Starts a new simulation,
// places a funnel with the real manual-placement path (placeTornadoAtClientPoint), then:
//   - tries a second funnel about 12 cells away: it must be refused (it would overlap
//     the first funnel's cloud and read as a twin);
//   - tries a third funnel about 40 cells away: it must be accepted, which also proves
//     the terrain readback of the refused attempt has had time to land.
// It also asserts that genesis and manual placement both use TORNADO_MIN_SPACING_CELLS.
// The app.js served to the page is intercepted to expose a few closure values after
// init. The file on disk is not changed.
// Usage: LD_LIBRARY_PATH=/tmp/al2023/lib node tests/tornado-spacing-headless.js [url]
// (serve the repo root on port 8000 first, e.g. python3 -m http.server 8000)
const fs = require('fs');
const path = require('path');
const {chromium} = require('playwright-core');

const HOOK = `
  window.__spacing = {
    tornadoes: () => tornadoes,
    simResX: () => sim_res_x,
    screenToSimX: (px) => screenToSimX(px),
    place: (cx, cy) => placeTornadoAtClientPoint(cx, cy),
    minSpacing: () => TORNADO_MIN_SPACING_CELLS
  };
  requestAnimationFrame(draw);
  await loadingBar.set(100, 'Simulation ready');`;

let failures = 0;
function check(name, ok, detail) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!ok) failures++;
}

// Static check: both guards use the shared constant (genesis and manual placement).
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
check('shared spacing constant declared once', /const TORNADO_MIN_SPACING_CELLS = 32;/.test(appSrc));
check('genesis and manual placement both use the constant', (appSrc.match(/\* sim_res_x < TORNADO_MIN_SPACING_CELLS/g) || []).length === 2,
  'uses=' + (appSrc.match(/\* sim_res_x < TORNADO_MIN_SPACING_CELLS/g) || []).length);

(async() => {
  const url = process.argv[2] || 'http://127.0.0.1:8000/index.html?gpuProfile=1&simResSelX=600';
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  const errors = [];
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 720}, serviceWorkers: 'block'});
    const page = await context.newPage();
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => {
      if (m.type() === 'error' && !/Failed to fetch|ERR_CONNECTION_CLOSED|Error fetching the data|^\s+at /.test(m.text()))
        errors.push('console: ' + m.text().slice(0, 300));
    });
    await page.route('**/app.js*', async route => {
      const resp = await route.fetch();
      const src = await resp.text();
      const anchor = "  requestAnimationFrame(draw);\n  await loadingBar.set(100, 'Simulation ready');";
      if (src.split(anchor).length !== 2) throw new Error('hook anchor not found exactly once');
      await route.fulfill({response: resp, body: src.replace(anchor, HOOK),
        headers: {...resp.headers(), 'content-type': 'application/javascript'}});
    });
    await page.goto(url, {waitUntil: 'load', timeout: 120000});
    await page.waitForTimeout(3000);
    await page.evaluate(() => {
      const x = document.getElementById('simResSelX');
      x.value = '600';
      x.dispatchEvent(new Event('input', {bubbles: true}));
    });
    await page.locator('input[value="Create New Simulation"]').first().click({timeout: 60000});
    await page.waitForFunction(() => window.__spacing, null, {timeout: 420000});
    const box = await page.locator('#mainCanvas').boundingBox();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.waitForFunction(() => document.body.classList.contains('simulation-started'), null, {timeout: 420000});
    await page.waitForTimeout(3000);

    // Pixel column (client x) whose sim-cell distance from the first click is closest to the target.
    const pickX = (targetCells) => page.evaluate(([targetCells, baseX, rectLeft]) => {
      const s = window.__spacing;
      const x0 = s.screenToSimX(baseX - rectLeft);
      let best = null;
      for (let px = baseX - 400; px <= baseX + 400; px++) {
        const d = Math.abs((s.screenToSimX(px - rectLeft) - x0) * s.simResX());
        const err = Math.abs(d - targetCells);
        if (!best || err < best.err) best = {px, err, d};
      }
      return best;
    }, [targetCells, box.x + box.width * 0.5, box.x]);

    const countNow = () => page.evaluate(() => window.__spacing.tornadoes().length);
    const cellsFromFirst = () => page.evaluate(() => {
      const s = window.__spacing;
      const ts = s.tornadoes();
      if (ts.length < 2) return null;
      const d = ts.map(t => Math.abs(((t.x - ts[0].x + 0.5) % 1 + 1) % 1 - 0.5) * s.simResX());
      return d.map(v => v.toFixed(1)).join(',');
    });

    // 1. First funnel by manual placement at the middle of the ground band.
    const baseY = box.y + box.height * 0.9;
    await page.evaluate(([x, y]) => window.__spacing.place(x, y), [box.x + box.width * 0.5, baseY]);
    let waited = 0;
    while (waited < 60000 && (await countNow()) < 1) { await page.waitForTimeout(1000); waited += 1000; }
    check('first funnel placed', (await countNow()) === 1, 'count=' + (await countNow()));

    // 2. Second funnel ~12 cells away: must be refused.
    const near = await pickX(12);
    await page.evaluate(([x, y]) => window.__spacing.place(x, y), [near.px, baseY]);
    await page.waitForTimeout(8000);
    const afterNear = await countNow();
    check('funnel ~12 cells away is refused', afterNear === 1,
      'click at ' + near.d.toFixed(1) + ' cells, count=' + afterNear);

    // 3. Third funnel ~40 cells away: must be accepted (also proves readbacks land).
    const far = await pickX(40);
    await page.evaluate(([x, y]) => window.__spacing.place(x, y), [far.px, baseY]);
    waited = 0;
    while (waited < 60000 && (await countNow()) < 2) { await page.waitForTimeout(1000); waited += 1000; }
    const spacing = await cellsFromFirst();
    check('funnel ~40 cells away is accepted', (await countNow()) === 2,
      'click at ' + far.d.toFixed(1) + ' cells, count=' + (await countNow()) + ', spacing from first=' + spacing);

    check('no page errors', errors.length === 0, errors.length ? errors.slice(0, 3).join(' | ') : '');
  } finally { await browser.close(); }
  console.log(failures ? 'FAILED ' + failures : 'ALL PASS');
  process.exit(failures || errors.length ? 2 : 0);
})().catch(e => { console.error('SPACING TEST FAILED', e.message); process.exit(1); });
