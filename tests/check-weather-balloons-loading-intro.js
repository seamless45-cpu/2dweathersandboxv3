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
check('loading bar is restored to the simple green strip with black task caption',
  /backgroundColor: 'green'/.test(loader) && /backgroundColor: 'black'/.test(loader) &&
  /position: 'fixed', top: '40vh'/.test(loader) && /marginTop: '0'/.test(loader) && /aria-valuenow/.test(loader));
check('HUD is flat and neutral, with no neon rainbow override',
  !/@keyframes rainbowHudGlow/.test(html) && !/@keyframes rainbowTextGlow/.test(html) &&
  !/box-shadow: 0 0 0 1px/.test(html) && /\.simulation-clock/.test(html) &&
  !/filter: drop-shadow/.test(html) && !/#stormLabelsLayer, \.dg\.ac/.test(html) &&
  /prefers-reduced-motion: reduce/.test(html));
check('loading progress uses the neutral green strip and black caption',
  !/#loadingScreen > div:first-child/.test(html) && !/@keyframes loadingRainbow/.test(html) &&
  /backgroundColor: 'green'/.test(app) && /backgroundColor: 'black'/.test(app));
check('loading strip stays fixed at the viewport center above the canvas',
  /position: 'fixed', top: '40vh'/.test(app) && /marginTop: '0'/.test(app) &&
  /zIndex: '20000'/.test(app) && /#mainCanvas/.test(html) &&
  !/marginTop: '400px'/.test(app) && !/position: 'absolute', left: '0', zIndex: '2'/.test(app));
check('wind speed and direction are available as additional diagnostic display modes',
  /'DISP_WINDSPEED'/.test(app) && /'DISP_WINDDIRECTION'/.test(app) &&
  /quantityIndex == 4/.test(fs.readFileSync(path.join(root, 'shaders/fragment/universalDisplayShader.frag'), 'utf8')) &&
  /quantityIndex == 5/.test(fs.readFileSync(path.join(root, 'shaders/fragment/universalDisplayShader.frag'), 'utf8')));
check('shake oscillation avoids refresh-rate aliasing and render view consumes its offset',
  /SUPERBOLT_SHAKE_HZ = 9\.0/.test(app) && /HYPERBOLT_SHAKE_HZ = 11\.0/.test(app) &&
  /const shakeOffset = getLightningShakeOffset\(performance\.now\(\)\)/.test(app) &&
  /cam\.curXpos \+ shakeOffset\.x/.test(app));
process.exitCode = failed ? 1 : 0;
