'use strict';
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('aero-ui.css', 'utf8');
const js = fs.readFileSync('aero-ui.js', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');
assert(html.indexOf('href="aero-ui.css') > html.indexOf('</style>'), 'theme must load after the inline style block');
// Flat & minimal redesign: no gradients, blur, shadows or motion anywhere;
// one accent colour; solid fills with hairline borders.
assert(!/backdrop-filter|-webkit-backdrop-filter/.test(css), 'flat theme ships no backdrop blur');
assert(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'flat theme ships no gradients');
assert(!/box-shadow|text-shadow|drop-shadow/.test(css), 'flat theme ships no shadows');
assert(!/transition(-[a-z]+)*\s*:(?!\s*none)/.test(css.replace(/transition:\s*none\s*!important;?/g, '')), 'flat theme ships no transitions');
assert(/\*,\s*\*::before,\s*\*::after\s*\{\s*animation:\s*none\s*!important;\s*transition:\s*none\s*!important;\s*\}/.test(css), 'flat theme disables all animation and transition globally');
assert(/--accent:\s*#1a6fb4/.test(css), 'one accent colour across the theme');
// During simulation the WebGL canvas animates behind the chrome; anything
// over it must be a solid opaque fill.
const ruleBody = (selector) => {
  const m = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?:,[^{]+)?\\{([^}]*)\\}'));
  return m ? m[1] : '';
};
for (const simTimeSelector of ['.simulation-clock', '.diagnostic-legend', '#deckReopenBtn', '.main-nav']) {
  assert(!/backdrop-filter/.test(ruleBody(simTimeSelector)) && !/-webkit-backdrop-filter/.test(ruleBody(simTimeSelector)), simTimeSelector + ' must not blur during simulation');
  assert(/background: var\(--dark-panel\)/.test(ruleBody(simTimeSelector)), simTimeSelector + ' must be a solid opaque flat fill');
}
{
  const panel = css.match(/\.dg\.ac \.dg\.main, \.dg\.ac \.dg\.main\.a \{([^}]*)\}/);
  assert(panel && !/backdrop-filter/.test(panel[1]) && !/-webkit-backdrop-filter/.test(panel[1]), 'control panel must not blur during simulation');
  assert(/background: var\(--panel\)/.test(panel[1]), 'control panel must be a solid opaque flat fill');
}
// The pre-simulation menu is flat too — the whole UI shares one look.
assert(/background: var\(--panel\) !important/.test(ruleBody('.aero-window')), 'menu windows are flat solid fills');
for (const asset of ['aero-ui.css','aero-ui.js','resources/sounds/ui/startup.wav','resources/sounds/ui/notify.wav','resources/sounds/ui/navigation.wav','resources/sounds/ui/critical-stop.wav','resources/sounds/ui/minimize.wav','resources/sounds/ui/restore.wav','resources/sounds/ui/slider.wav','resources/sounds/ui/toggle.wav']) assert(sw.includes(`'./${asset}'`));
const app = fs.readFileSync('app.js', 'utf8');
assert(!/function updateClockTextContrast\(/.test(app));
assert(/clockEl\.dataset\.contrast = 'light'/.test(app), 'opaque clock must keep readable fixed contrast without GPU sampling');
assert(!/gui-lucide-check/.test(css + app), 'fork lucide-check control theme is gone');
assert(/::-webkit-slider-thumb/.test(css) && /::-moz-range-thumb/.test(css));
// UI cues are synthesized in-repo (tools/synthesize-ui-sounds.js);
// no Microsoft recordings or third-party audio assets anywhere.
for (const rel of ['startup.wav','notify.wav','navigation.wav','critical-stop.wav','minimize.wav','restore.wav','slider.wav','toggle.wav']) {
  assert(fs.statSync('resources/sounds/ui/' + rel).size > 1000, rel + ' must be a real audio file');
}
assert(fs.readFileSync('tools/synthesize-ui-sounds.js', 'utf8').includes('PCM16'), 'the cue set is generated in-repo');
assert(!/kenney|click1|rollover2|switch6|navigstart|chimes|Chime_|funnydude/i.test(js + sw));

// The flat UI ships no taskbar and no start menu. Guard against a silent regression to a docked strip.
assert(!/class="taskbar"/.test(html) && !/id="startMenu"/.test(html) && !/id="startOrbBtn"/.test(html), 'taskbar/start menu markup is gone');
assert(!/\.taskbar\s*\{/.test(css) && !/\.start-menu\s*\{/.test(css) && !/aero-peek/.test(css), 'taskbar/start menu styles are gone');
assert(!/initTaskbar|syncTaskbarPin|toggleShowDesktop|toggleVolume/.test(js), 'taskbar wiring is gone from the UI layer');

const listeners = {}, starts = [], animations = [], instances = [];
let time = 1000;
class Element {
  constructor(kind) { this.kind = kind; this.disabled = false; }
  closest(selector) {
    if (selector.includes('#mainCanvas')) return this.kind === 'canvas' ? this : null;
    if (selector.includes('input[type="checkbox"]')) return this.kind === 'checkbox' ? this : null;
    if (selector === '.dg .slider') return this.kind === 'slider' ? this : null;
    if (selector === '.cr') return null;
    if (selector === '.dg li.title') return this.kind === 'title' ? this : null;
    if (selector === 'li.folder') return this.folder || null;
    if (selector === '.main-menu-submit') return this.kind === 'submit' ? this : null;
    if (selector === '.main-menu-action') return this.kind === 'commandLink' ? this : null;
    return (this.kind === 'button' || this.kind === 'submit' || this.kind === 'commandLink') ? this : null;
  }
  matches(selector) {
    if (selector === '.main-menu-submit') return this.kind === 'submit';
    return this.kind === 'checkbox' ? selector.includes('checkbox') : this.kind === 'range' && selector.includes('range');
  }
  getAttribute() { return null; }
  animate(frames, options) { animations.push({kind:this.kind, frames, options}); }
  querySelectorAll() { return this.rows || []; }
}
class Audio {
  constructor(url) { this.url=url; this.currentTime=0; instances.push(this); }
  play() { starts.push(this.url); return Promise.resolve(); }
  pause() { this.paused=true; }
}
const choice = new Element('choice'), setup = new Element('setup');
const menu = {classList:{contains:()=>false}};
const sandbox={document:{readyState:'complete',getElementById:id=>({'mainMenuContent':menu,'mainMenuChoice':choice,'mainMenuSetup':setup}[id]),addEventListener:(type,fn)=>{listeners[type]=fn}},
  window:{}, Element, Audio,
  guiControls:{sound:true}, performance:{now:()=>time}, Chart:{defaults:{font:{}}}};
vm.createContext(sandbox); vm.runInContext(js,sandbox);
assert.equal(instances.length,0,'audio must be lazy');
assert.equal(animations.length,0,'flat UI schedules no Web Animations');
listeners.click({target:new Element('canvas')}); assert.equal(starts.length,0);
listeners.click({target:new Element('button')}); assert(starts[0].endsWith('navigation.wav'));
listeners.click({target:new Element('submit')}); assert(starts[1].endsWith('startup.wav'));
const blocked = new Element('button'); blocked.disabled = true; listeners.click({target:blocked}); assert(starts[2].endsWith('critical-stop.wav'));
const title = new Element('title');
title.folder = { querySelector: () => ({ classList: { contains: () => false } }) };
listeners.click({target:title}); assert(starts[3].endsWith('navigation.wav'));
const commandLink = new Element('commandLink'); listeners.click({target:commandLink}); assert(starts[4].endsWith('notify.wav'));
assert.equal(animations.length, 0, 'flat UI schedules no Web Animations on interaction either');
listeners.change({target:new Element('checkbox')}); assert(starts[5].endsWith('toggle.wav'));
sandbox.guiControls.sound=false; listeners.click({target:new Element('button')}); listeners.change({target:new Element('checkbox')}); assert.equal(starts.length,6,'mute must silence UI'); assert(instances.every(x=>x.paused));
sandbox.guiControls.sound=true; listeners.input({target:new Element('range')}); listeners.input({target:new Element('range')}); assert.equal(starts.length,7,'slider cues are throttled'); assert(starts[6].endsWith('slider.wav'));
time+=121; listeners.input({target:new Element('range')}); assert.equal(starts.length,8);
assert.equal(sandbox.Chart.defaults.font.family,'Segoe UI, Tahoma, sans-serif');
assert(!/AudioContext|createOscillator/.test(js), 'UI should use recorded media, not oscillators');
console.log('Flat UI: in-repo synthesized cues, muted-aware audio, zero motion, flat paint contract.');
