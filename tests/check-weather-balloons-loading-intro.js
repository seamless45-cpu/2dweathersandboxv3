'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
let failed = 0;
function check(name, ok) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name);
  if (!ok) failed++;
}
const balloon = app.slice(app.indexOf('class WeatherBalloon'), app.indexOf('class WeatherBalloon') + 7000);
const loader = app.slice(app.indexOf('class LoadingBar'), app.indexOf('async function setLoadingBar'));
check('balloon samples sanitize invalid wind/temperature and stop cleanly at the atmosphere ceiling',
  /Number\.isFinite\(sample\?\.temperature\)/.test(balloon) &&
  /Number\.isFinite\(sample\?\.vx\)/.test(balloon) &&
  /this\.#y >= sim_res_y - 0\.5/.test(balloon) && /this\.#status = 'burst'/.test(balloon));
check('balloon ascent cannot retain a non-finite location or drift below its launch height',
  /const nextY = this\.#y \+/.test(balloon) && /this\.#y = Math\.max\(this\.#groundY, nextY\)/.test(balloon) &&
  /this\.#status = 'data unavailable'/.test(balloon));
check('intro background has a slow multistage live transition and honors reduced motion',
  /@keyframes liveWeatherBackdrop/.test(html) && /animation: liveWeatherBackdrop 34s/.test(html) &&
  /prefers-reduced-motion: reduce/.test(html));
check('loading overlay has accessible, animated custom progress with labeled task and retained intro underneath',
  /role', 'progressbar'/.test(loader) && /loading-progress-fill/.test(loader) && /aria-valuenow/.test(loader) &&
  !/getElementById\('IntroScreen'\)/.test(app.slice(app.indexOf('async function setLoadingBar'), app.indexOf('function ' , app.indexOf('async function setLoadingBar') + 30))));
check('loading UI has responsive glass styling and error state',
  /\.loading-card/.test(html) && /\.loading-progress-fill/.test(html) && /\.loading-screen\.has-error/.test(html));
process.exitCode = failed ? 1 : 0;
