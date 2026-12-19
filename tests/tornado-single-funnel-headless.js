// Headless check of the one-funnel-at-a-time rule in the real app. Starts a new simulation,
// then uses the real manual-placement path (placeTornadoAtClientPoint):
//   - the first funnel is placed and must stand;
//   - a second funnel about 12 cells away must be refused;
//   - a second funnel about 40 cells away must also be refused (far enough apart to look
//     like a separate funnel on the default grid);
//   - after the first is removed, a funnel about 40 cells away must be accepted.
// Each refused attempt is given 15 s, which is longer than its terrain readback takes, so
// a late acceptance cannot be mistaken for a pass.
// It also checks that genesis and manual placement both use TORNADO_FUNNEL_LIMIT.
// The app.js served to the page is intercepted to expose a few closure values after
// init. The file on disk is not changed.
// Usage: LD_LIBRARY_PATH=/tmp/al2023/lib node tests/tornado-single-funnel-headless.js [url]
// Set SINGLE_FUNNEL_DEFAULT_RES=1 to keep the app's default grid (2000 wide) instead of 600.
// Serve the repo root on port 8000 first, e.g. python3 -m http.server 8000
const fs = require('fs');
const path = require('path');
const {chromium} = require('playwright-core');

const HOOK = `
  window.__single = {
    tornadoes: () => tornadoes,
    simResX: () => sim_res_x,
    screenToSimX: (px) => screenToSimX(px),
    place: (cx, cy) => placeTornadoAtClientPoint(cx, cy),
    remove: (cx, cy) => removeTornadoAtClientPoint(cx, cy),
    limit: () => TORNADO_FUNNEL_LIMIT
  };
  requestAnimationFrame(draw);
  await loadingBar.set(100, 'Simulation ready');`;

let failures = 0;
function check(name, ok, detail) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!ok) failures++;
}

// Static check: genesis and manual placement both use the shared limit.
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
check('one-funnel limit declared once', /const TORNADO_FUNNEL_LIMIT = 1;/.test(appSrc));
check('genesis and manual placement both use the limit',
  (appSrc.match(/tornadoes\.length >= TORNADO_FUNNEL_LIMIT/g) || []).length === 2,
  'uses=' + (appSrc.match(/tornadoes\.length >= TORNADO_FUNNEL_LIMIT/g) || []).length);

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
    if (!process.env.SINGLE_FUNNEL_DEFAULT_RES) {
      await page.evaluate(() => {
        const x = document.getElementById('simResSelX');
        x.value = '600';
        x.dispatchEvent(new Event('input', {bubbles: true}));
      });
    }
    await page.locator('input[value="Create New Simulation"]').first().click({timeout: 60000});
    await page.waitForFunction(() => window.__single, null, {timeout: 420000});
    const box = await page.locator('#mainCanvas').boundingBox();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.waitForFunction(() => document.body.classList.contains('simulation-started'), null, {timeout: 420000});
    await page.waitForTimeout(3000);
    console.log('grid width', await page.evaluate(() => window.__single.simResX()));

    // Client x whose sim-cell distance from the base click is closest to the target.
    const pickX = (targetCells) => page.evaluate(([targetCells, baseX, rectLeft]) => {
      const s = window.__single;
      const x0 = s.screenToSimX(baseX - rectLeft);
      let best = null;
      for (let px = baseX - 400; px <= baseX + 400; px++) {
        const d = Math.abs((s.screenToSimX(px - rectLeft) - x0) * s.simResX());
        const err = Math.abs(d - targetCells);
        if (!best || err < best.err) best = {px, err, d};
      }
      return best;
    }, [targetCells, box.x + box.width * 0.5, box.x]);
    const countNow = () => page.evaluate(() => window.__single.tornadoes().length);
    const waitCount = async (n, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms && (await countNow()) !== n) await page.waitForTimeout(1000);
      return countNow();
    };

    const baseX = box.x + box.width * 0.5;
    const baseY = box.y + box.height * Number(process.env.SINGLE_FUNNEL_Y || 0.9);
    // 1. First funnel.
    await page.evaluate(([x, y]) => window.__single.place(x, y), [baseX, baseY]);
    const first = await waitCount(1, 60000);
    check('first funnel placed', first === 1, 'count=' + first);

    // 2. and 3. Second funnels at ~12 and ~40 cells: both must be refused.
    for (const target of [12, 40]) {
      const p = await pickX(target);
      await page.evaluate(([x, y]) => window.__single.place(x, y), [p.px, baseY]);
      await page.waitForTimeout(15000);
      const n = await countNow();
      check('second funnel ~' + target + ' cells away is refused', n === 1, 'click at ' + p.d.toFixed(1) + ' cells, count=' + n);
    }

    // 4. Remove the first; the count must reach 0 and stay there (no refused attempt lands late).
    await page.evaluate(([x, y]) => window.__single.remove(x, y), [baseX, baseY]);
    const cleared = await waitCount(0, 30000);
    await page.waitForTimeout(15000);
    const afterClear = await countNow();
    check('first funnel removed and nothing late-lands', cleared === 0 && afterClear === 0, 'count=' + afterClear);

    // 5. With the first gone, a funnel ~40 cells away is accepted.
    const p40 = await pickX(40);
    await page.evaluate(([x, y]) => window.__single.place(x, y), [p40.px, baseY]);
    const again = await waitCount(1, 60000);
    check('funnel placed once the first is gone', again === 1, 'click at ' + p40.d.toFixed(1) + ' cells, count=' + again);

    check('no page errors', errors.length === 0, errors.length ? errors.slice(0, 3).join(' | ') : '');
  } finally { await browser.close(); }
  console.log(failures ? 'FAILED ' + failures : 'ALL PASS');
  process.exit(failures || errors.length ? 2 : 0);
})().catch(e => { console.error('SINGLE-FUNNEL TEST FAILED', e.message); process.exit(1); });
