// Headless smoke run of the real app. Starts a new simulation with a real click on
// the canvas, spawns a funnel, then lets the frame loop run so the tornado damage
// pass, its fenced readback, and the EF rating all execute. Reports page errors.
// The app.js served to the page is intercepted to expose a few closure values after
// init (spawnTornado and the damage-pass state). The file on disk is not changed.
// Usage: LD_LIBRARY_PATH=/tmp/al2023/lib node tests/smoke-app-headless.js [url]
const {chromium} = require('playwright-core');

const HOOK = `
  window.__smoke = {
    spawnTornado,
    tornadoes: () => tornadoes,
    steps: () => iterNum,
    damageLast: () => tornadoDamageLastIter,
    damageBusy: () => !!tornadoDamageBatch,
    paused: () => guiControls.paused,
    fences: () => gpuFrameFences.length,
    frame: () => frameNum,
    urbanFlags: () => realisticQueuedFlags,
    queueLen: () => realisticVariantQueue.length,
    urban: () => hasUrbanIndusWalls,
    runway: () => hasRunwayWalls
  };
  requestAnimationFrame(draw);
  await loadingBar.set(100, 'Simulation ready');`;

(async() => {
  const url = process.argv[2] || 'http://127.0.0.1:8000/index.html?gpuProfile=1&simResSelX=600';
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  const errors = [];
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 720}});
    page.on('pageerror', e => errors.push('pageerror: ' + e.message + ' @ ' + (e.stack || '').split('\n').slice(0, 3).join(' | ')));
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
    await page.waitForFunction(() => window.__smoke, null, {timeout: 420000});
    // Setup mode ends on a left mousedown on the canvas (startSimulation); send a real click.
    const box = await page.locator('#mainCanvas').boundingBox();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.waitForFunction(() => document.body.classList.contains('simulation-started'), null, {timeout: 420000});
    await page.waitForTimeout(5000);
    if (process.env.SMOKE_URBAN) {
      // Paint urban walls with the real tool: drag along the lower canvas band.
      await page.evaluate(() => { guiControls.tool = 'TOOL_WALL_URBAN'; });
      await page.mouse.move(box.x + box.width * 0.30, box.y + box.height * 0.80);
      await page.mouse.down();
      // Frames are slow under SwiftShader, so hold the stroke long enough for frames to see it.
      for (let k = 1; k <= 40; k++) {
        await page.mouse.move(box.x + box.width * (0.30 + 0.01 * (k % 20)), box.y + box.height * 0.80);
        await page.waitForTimeout(1500);
      }
      await page.mouse.up();
      await page.evaluate(() => { guiControls.tool = 'TOOL_NONE'; });
      await page.waitForTimeout(5000);
      console.log('after urban paint:', await page.evaluate(() => 'urban=' + window.__smoke.urban() + ' queue=' + window.__smoke.queueLen() + ' flags=' + window.__smoke.urbanFlags()));
    }
    await page.evaluate(() => { window.__smoke.spawnTornado(0.5, 0.9); });
    const waitMs = Number(process.env.SMOKE_WAIT_MS || 60000);
    const t0 = Date.now();
    let last = '';
    while (Date.now() - t0 < waitMs) {
      await page.waitForTimeout(5000);
      last = await page.evaluate(() => tornadoStatus.placed + ' | damage=' +
        window.__smoke.tornadoes().map(t => (t.damageMph ?? 0).toFixed(1)).join(',') +
        ' | iter=' + window.__smoke.steps() + ' | damagePassAt=' + window.__smoke.damageLast() +
        ' | inFlight=' + window.__smoke.damageBusy() + ' | paused=' + window.__smoke.paused() +
        ' | frameNum=' + window.__smoke.frame() + ' | fences=' + window.__smoke.fences() + ' | flags=' + window.__smoke.urbanFlags() + ' urban=' + window.__smoke.urban() + ' runway=' + window.__smoke.runway() + ' queue=' + window.__smoke.queueLen());
    }
    console.log('final status:', last);
    console.log('page errors:', errors.length);
    for (const e of errors.slice(0, 20)) console.log('  ' + e);
  } finally { await browser.close(); }
  process.exit(errors.length ? 2 : 0);
})().catch(e => { console.error('SMOKE FAILED', e.message); process.exit(1); });
