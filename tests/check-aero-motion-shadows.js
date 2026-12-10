'use strict';
// Flat UI contract (December 2026 redesign): the interface is solid fills,
// hairline borders and one accent colour. No gradients, blur, shadows, text
// shadows, drop shadows, transitions or @keyframes are allowed anywhere the
// UI is styled — the inline style block in index.html, the theme stylesheet,
// or JavaScript-driven Web Animations. Everything appears/disappears
// instantly; nothing sweeps, fades, pulses or slides.
const fs = require('fs');
const vm = require('vm');
const html = fs.readFileSync('index.html', 'utf8');
const app = fs.readFileSync('app.js', 'utf8');
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const theme = fs.readFileSync('aero-ui.css', 'utf8');
const ui = fs.readFileSync('aero-ui.js', 'utf8');
let failed = 0;
function check(name, ok) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failed++; }
// gradient/shadow/blur/transition patterns that must never appear
// The diagnostic legend color scales are data graphics, not chrome paint:
// they stay. Everything else in the inline block must be flat.
const cssWithoutLegendScales = css
  .replace(/\.diagnostic-legend-reflectivity-scale \{[^}]*\}/, '')
  .replace(/\.diagnostic-legend-cape-scale \{[^}]*\}/, '');
// The theme's global reset names `transition: none !important` on purpose;
// strip that one declaration before scanning for real transitions.
const themeWithoutReset = theme.replace(/transition:\s*none\s*!important;?/g, '');
const forbiddenPaint = /linear-gradient|radial-gradient|conic-gradient|backdrop-filter|-webkit-backdrop-filter|blur\(|box-shadow|text-shadow|drop-shadow|@keyframes/;
check('inline styles carry no glass, shadow, gradient, blur or animation',
  !forbiddenPaint.test(cssWithoutLegendScales) && !/transition(-[a-z]+)*\s*:/.test(css));
check('theme stylesheet ships flat paint only (no gradients, blur, shadows, keyframes)',
  !forbiddenPaint.test(theme));
check('no transition property anywhere in the theme stylesheet',
  !/transition(-[a-z]+)*\s*:/.test(themeWithoutReset));
check('the theme disables all animation and transition globally',
  /\*,\s*\*::before,\s*\*::after\s*\{\s*animation:\s*none\s*!important;\s*transition:\s*none\s*!important;\s*\}/.test(theme));
check('aero-ui.js schedules no Web Animations at all',
  !/\.animate\s*\(/.test(ui) && !/staggerChildren|panelEntrance|controlFeedback|denyFeedback/.test(ui));
check('menu keyboard focus retains a visible outline', /:focus-visible[^{]*\{[^}]*outline:\s*2px solid/.test(theme + css));
check('display-mode announcement remains statically visible and is cleaned up',
  /\.display-mode-toast\.is-visible\s*\{\s*opacity: 1/.test(css) && /aria-live', 'polite'/.test(app) && /\}, 850\);/.test(app));
check('loading has no transition wait and station pages switch without interpolating',
  !/setTimeout\(resolve, (700|350)\)/.test(app.slice(app.indexOf('class LoadingBar'), app.indexOf('var soundingData'))) &&
  /this\.#menuPage = 1 - this\.#menuPage/.test(app) && !/#menuTransitionStart/.test(app) && !/interpolateTextColor/.test(app));
const a = app.indexOf('    function setWindPushExtrasVisibility(visible)');
const b = app.indexOf('    function updateWindPushControlsVisibility()', a);
const row = {style: {height: ''}};
const ctx = {windPushExtrasRow: row};
vm.createContext(ctx);
vm.runInContext(app.slice(a, b) + '\nthis.toggle = setWindPushExtrasVisibility;', ctx);
ctx.toggle(true); const open = row.style.height === 'auto';
ctx.toggle(false); const closed = row.style.height === '0px';
check('wind-push extra controls expand and collapse immediately without transitionend', open && closed && !/transitionend/.test(app));
let JSDOM;
try { ({JSDOM} = require('jsdom')); } catch (_) {}
if (JSDOM) {
  const errors = [];
  const vc = new (require('jsdom').VirtualConsole)();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(html, {virtualConsole: vc, runScripts: 'outside-only'});
  check('authored CSS parses and main UI selectors remain separate', errors.length === 0 &&
    [...dom.window.document.styleSheets[0].cssRules].some(r => r.selectorText === '.simulation-clock-primary'));
  const w = dom.window;
  const loadingCode = app.slice(app.indexOf('class LoadingBar'), app.indexOf('var soundingData'));
  w.eval('var loadingBar = null; const clamp = (x, a, b) => Math.max(a, Math.min(b, x)); ' +
    loadingCode + '; window.startTestLoading = setLoadingBar; window.finishTestLoading = () => loadingBar.remove(true);');
  w.startTestLoading('Preparing');
  const started = !!w.document.getElementById('loadingScreen') && w.document.body.classList.contains('is-loading');
  w.finishTestLoading();
  check('loading completes immediately and cleans up its screen and state', started &&
    !w.document.getElementById('loadingScreen') && !w.document.getElementById('IntroScreen') &&
    !w.document.body.classList.contains('is-loading'));
  dom.window.close();
}
if (failed) process.exitCode = 1;
