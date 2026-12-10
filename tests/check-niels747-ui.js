'use strict';
// niels747 interface contract (December 2026): the Windows-7/Aero/flat chrome
// layers are gone. The interface is the upstream original this fork is built
// from — a fixed translucent dark nav with the four icon links, and one
// scrolling page: sounding picker, resolution sliders with the red warnings,
// Create New Simulation, save-file loading, examples, tips, controls and
// support. Translucent white panels (rgba(255, 255, 255, 0.1)), 12px radii,
// real shadows, fadeIn and 0.3s transitions. UI sounds are gone entirely
// (like upstream); the engine/ambience sounds are untouched. The
// two-screen choice/settings menu, the aero caption bars, the reopen chip,
// the folder accordion, the global transition:none reset and the flat paint
// ban are all gone with them.
//
// Usage: node tests/check-niels747-ui.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = p => fs.existsSync(path.join(ROOT, p));

const html = read('index.html');
const app = read('app.js');
const sw = read('sw.js');
const displayFrag = read('shaders/fragment/chargeParticleDisplayShader.frag');
const displayVert = read('shaders/vertex/chargeParticleDisplayShader.vert');
const cssMatch = html.match(/<style>([\s\S]*?)<\/style>/);
const css = cssMatch ? cssMatch[1] : '';

let passed = 0, failed = 0;
function check(name, ok) {
  if (ok) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name); }
}

/* -------------------------------------------------- the old chrome is gone */

check('no aero-ui stylesheet or script is referenced anywhere',
  !/aero-ui\.(css|js)/.test(html) && !/aero-ui\.(css|js)/.test(app) && !/aero-ui\.(css|js)/.test(sw));
check('aero-ui.css and aero-ui.js no longer exist',
  !exists('aero-ui.css') && !exists('aero-ui.js'));
check('no aero window/caption/frame markup or styles remain',
  !/aero-window|aero-caption|aero-body|deckReopenBtn|main-menu-choice|main-menu-setup|mainMenuContent|mainMenuChoice|mainMenuSetup|is-configuring/.test(html + app + css));
check('no reopen chip, accordion or deck hide/show machinery remains',
  !/deckReopenBtn|hideDeck|showDeck|expandExclusive|TOP_FOLDER_SELECTOR/.test(app + html + css));
check('no taskbar or start menu markup or styles remain',
  !/class="taskbar"|id="startMenu"|id="startOrbBtn"|\.taskbar\s*\{|\.start-menu\s*\{/.test(html + css));
check('the two-screen start flow is gone: no showNewSimulationSetup anywhere',
  !/showNewSimulationSetup/.test(app + html));
check('no global transition:none/animation:none reset is shipped',
  !/animation:\s*none\s*!important/.test(css) && !/transition:\s*none\s*!important/.test(css));
check('no Windows-7-flavored UI sound assets or references remain',
  !exists('resources/sounds/ui') && !/sounds\/ui\//.test(app + html + sw));
check('the flat theme accent #1a6fb4 is gone',
  !/#1a6fb4/.test(css) && !/#1a6fb4/.test(app));

/* ------------------------------------------- the niels747 look, pinned */

check('Arial is the interface font', /font-family:\s*'Arial', sans-serif/.test(css));
check('the fixed translucent dark nav ships with blur and shadow',
  /\.main-nav\s*\{[^}]*background:\s*rgba\(0,\s*0,\s*0,\s*0\.13\)/.test(css) &&
  /\.main-nav\s*\{[^}]*backdrop-filter:\s*blur\(10px\)/.test(css) &&
  /\.main-nav\s*\{[^}]*box-shadow:\s*0 2px 10px rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(css));
check('nav is always visible (no simulation-started gate)',
  !/body:not\(\.simulation-started\) \.main-nav/.test(css));
check('the four original icon links are present',
  ['Github.png', 'Patreon.png', 'Youtube.png', 'Discord.png'].every(icon => html.includes('resources/img/' + icon)));
check('translucent white panels with 12px radii and real shadows',
  /--border-radius:\s*12px/.test(css) &&
  /\.tips,\s*\n\s*\.controls,\s*\n\s*\.example-files\s*\{[^}]*background:\s*rgba\(255, 255, 255, 0\.1\)/.test(css) &&
  /--shadow:\s*0 4px 6px rgba\(15, 5, 5, 0\.1\)/.test(css));
check('fadeIn keyframes exist and the intro screen uses them',
  /@keyframes fadeIn/.test(css) && /#IntroScreen[^}]*animation:\s*fadeIn 1s ease-in-out/.test(css));
check('Create New Simulation is the upstream #007bff button',
  /input\[type="button"\]\.main-menu-submit\s*\{[^}]*background:\s*#007bff/.test(css) &&
  /value="Create New Simulation"/.test(html));
check('the setup form starts immediately — there is no intermediate screen',
  !/main-menu-action|is-configuring|showNewSimulationSetup/.test(html) &&
  /<form id="startBtn" oninput="updateSetupSliders\(\);">/.test(html));
check('the save-file row is the upstream label + input row',
  /<label for="fileInput">Load Save File:<\/label>/.test(html) &&
  /<input type="file" id="fileInput"[^>]*accept="\.weathersandbox"/.test(html));
check('the resolution warning panel is translucent with a radius',
  /\.resolution-warning\s*\{[^}]*background:\s*rgba\(255, 255, 255, 0\.1\)/.test(css) &&
  /\.resolution-warning\s*\{[^}]*border-radius:\s*var\(--border-radius\)/.test(css));
check('the soft-gradient #help panel survived the port',
  /--soft-gradient:\s*linear-gradient\(135deg, rgba\(74, 144, 226, 0\.1\), rgba\(0, 123, 255, 0\.1\)\)/.test(css) &&
  /#help\s*\{[^}]*var\(--soft-gradient\)/.test(css));
check('small transitions are back in the interface (0.3s token)',
  /--transition-speed:\s*0\.3s/.test(css) &&
  (css.match(/transition:/g) || []).length >= 4);

/* ------------------------------------------ fork extras, kept and restyled */

check('the GPU performance estimate is still wired and sits in the form',
  /id="performanceEstimate"/.test(html) &&
  /data-performance-estimate-label/.test(html) &&
  app.indexOf("getElementById('performanceEstimate')") > 0);
check('Install App stays hidden until the browser offers it (pwa.js hooks intact)',
  /id="installAppWrap"[^>]*hidden/.test(html) && /id="installAppButton"/.test(html) &&
  /getElementById\('installAppWrap'\)/.test(read('pwa.js')));
check('the simulation clock is the upstream niels747 nav family (translucent dark bar + blur, fadeIn — no white panel chrome)',
  /\.simulation-clock\s*\{[^}]*background:\s*rgba\(0, 0, 0, 0\.13\)/.test(css) &&
  /\.simulation-clock\s*\{[^}]*backdrop-filter:\s*blur\(10px\)/.test(css) &&
  /\.simulation-clock\s*\{[^}]*box-shadow:\s*0 2px 10px rgba\(0, 0, 0, 0\.3\)/.test(css) &&
  /\.simulation-clock\s*\{[^}]*animation:\s*fadeIn/.test(css) &&
  !/\.simulation-clock\s*\{[^}]*border-radius/.test(css) &&
  /\.simulation-clock-primary/.test(css));
check('the loading bar is the upstream niels747 original (green strip, black caption, no panel chrome)',
  app.indexOf("this.#screen.id = 'loadingScreen'") > 0 &&
  app.indexOf("backgroundColor: 'green'") > 0 &&
  app.indexOf("backgroundColor: 'black'") > 0 &&
  app.indexOf("backgroundColor: 'gray'") > 0 &&
  app.indexOf("marginTop: '400px'") > 0 &&
  app.indexOf('ls-window') === -1 && app.indexOf('loading-bolt') === -1 &&
  app.indexOf('loading-bar-fill') === -1);
check('the Exclusive Features folder is gone; the LAN share lives in Advanced',
  !/addFolder\('Exclusive Features'\)/.test(app) &&
  /var advanced_folder = datGui\.addFolder\('Advanced'\);[\s\S]*?advanced_folder\.add\(guiControls, 'shareWeatherDataToLan'\)/.test(app));
check('charge particles render as +/- charge signs',
  /float signDistance = horizontal;/.test(displayFrag) &&
  /min\(horizontal, vertical\)/.test(displayFrag) &&
  !/streakH/.test(displayFrag));
check('the reflectivity and CAPE legend scales keep their gradient (data graphics, not chrome)',
  /diagnostic-legend-reflectivity-scale \{\s*background: linear-gradient/.test(css) &&
  /diagnostic-legend-cape-scale \{\s*background: linear-gradient/.test(css));
check('the dat.gui panel stays above every in-sim overlay',
  /\.dg\.ac\s*\{[^}]*z-index:\s*10010\s*!important/.test(css));
check('the wind-push collapsed rows are still functional CSS, not decoration',
  /\.dg\.ac \.dg\.main li\.wind-push-strength-collapsed[^}]*display:\s*none\s*!important/.test(css));
check('the Create New Simulation button keeps the class app.js disables while starting',
  /class="main-menu-submit"/.test(html) &&
  /querySelector\('#startBtn \.main-menu-submit'\)/.test(app));
check('the wheel-over-UI-chrome camera guard is intact',
  /event\.target !== canvas\) \{/.test(app) && /A wheel over UI chrome/.test(app));
check('dat.gui keeps its stock width of 400',
  /datGui\.width = 400;/.test(app));
check('the loading bar cleans itself up (id, is-loading class removed with it)',
  app.indexOf("this.#screen.id = 'loadingScreen'") > 0 &&
  /classList\.remove\('is-loading'\)/.test(app) &&
  !/aero-window|aero-caption|aero-body/.test(app) &&
  /parentNode\.removeChild\(element\)/.test(app));

/* ------------------------------------------------- service worker shell */

check('sw.js precaches no aero-ui assets and no UI sound files',
  !/aero-ui\.(css|js)/.test(sw) && !/resources\/sounds\/ui\//.test(sw));
check('the inline style block is the only stylesheet the page ships',
  (html.match(/<link[^>]*rel="stylesheet"/g) || []).length === 0);

/* ----------------------------------- DOM-level checks when jsdom is around */

let JSDOM;
try { ({JSDOM} = require('jsdom')); } catch (_) { /* jsdom is an optional dev tool */ }

if (JSDOM) {
  const errors = [];
  const vc = new (require('jsdom').VirtualConsole)();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(html, { virtualConsole: vc, runScripts: 'outside-only' });
  const doc = dom.window.document;

  check('authored HTML parses with no duplicate ids', (() => {
    const ids = [...doc.querySelectorAll('[id]')].map(el => el.id);
    return ids.length === new Set(ids).size;
  })());
  check('main landmarks are all present exactly once',
    doc.querySelectorAll('#IntroScreen').length === 1 &&
    doc.querySelectorAll('#mainCanvas').length === 1 &&
    doc.querySelectorAll('.main-nav').length === 1 &&
    doc.querySelectorAll('#startBtn').length === 1 &&
    doc.querySelectorAll('#fileInput').length === 1 &&
    doc.querySelectorAll('#soundingPreview').length === 1);
  check('the authored CSS in the inline block parses',
    errors.length === 0);
  check('required fork controls survived the port in the DOM',
    ['presetSelect', 'stationSelect', 'datePicker', 'hourSelector', 'simResSelX', 'simResSelY', 'simHeightSel',
     'simResShowX', 'simResShowY', 'simHeightShow', 'simWorldProperties', 'lowGraphicsMemoryNote',
     'performanceEstimate', 'fileInput', 'installAppWrap', 'installAppButton'].every(id => doc.getElementById(id)));

  // Drive the real LoadingBar: starts, completes, removes itself and the menu.
  const loadingCode = app.slice(app.indexOf('class LoadingBar'), app.indexOf('var soundingData'));
  const w = dom.window;
  w.eval('var loadingBar = null; const clamp = (x, a, b) => Math.max(a, Math.min(b, x)); ' +
    loadingCode + '; window.startTestLoading = setLoadingBar; window.finishTestLoading = () => loadingBar && loadingBar.remove(true);');
  w.startTestLoading('Preparing');
  const started = !!w.document.getElementById('loadingScreen') && w.document.body.classList.contains('is-loading');
  w.finishTestLoading();
  check('loading completes immediately and cleans up its screen and state',
    started &&
    !w.document.getElementById('loadingScreen') &&
    !w.document.getElementById('IntroScreen') &&
    !w.document.body.classList.contains('is-loading'));
  dom.window.close();
} else {
  console.log('SKIP jsdom not installed — DOM-level checks did not run (npm i --no-save jsdom to enable)');
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
