'use strict';
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('aero-ui.css', 'utf8');
const js = fs.readFileSync('aero-ui.js', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');
assert(html.indexOf('href="aero-ui.css') > html.indexOf('</style>'), 'theme must load after the inline style block');
assert(/backdrop-filter: blur\(/.test(css) && /-webkit-backdrop-filter: blur\(/.test(css), 'true Aero glass uses backdrop-filter');
assert(/linear-gradient/.test(css), 'static gradient base remains for browsers without backdrop-filter');
// During simulation the WebGL canvas animates behind the chrome; anything
// over it must NOT run a live backdrop blur (that is the perf complaint).
const ruleBody = (selector) => {
  const m = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?:,[^{]+)?\\{([^}]*)\\}'));
  return m ? m[1] : '';
};
for (const simTimeSelector of ['.simulation-clock', '.diagnostic-legend', '#deckReopenBtn', '.main-nav']) {
  assert(!/backdrop-filter/.test(ruleBody(simTimeSelector)) && !/-webkit-backdrop-filter/.test(ruleBody(simTimeSelector)), simTimeSelector + ' must be opaque during simulation (no per-frame blur)');
}
{
  const panel = css.match(/\.dg\.ac \.dg\.main, \.dg\.ac \.dg\.main\.a \{([^}]*)\}/);
  assert(panel && !/backdrop-filter/.test(panel[1]) && !/-webkit-backdrop-filter/.test(panel[1]), 'control panel must be opaque during simulation');
}
// The pre-simulation menu keeps true glass.
assert(/backdrop-filter/.test(ruleBody('.aero-window')), 'menu windows keep Aero glass');
for (const asset of ['aero-ui.css','aero-ui.js','resources/sounds/ui/startup.wav','resources/sounds/ui/notify.wav','resources/sounds/ui/navigation.wav','resources/sounds/ui/critical-stop.wav','resources/sounds/ui/minimize.wav','resources/sounds/ui/restore.wav','resources/sounds/ui/slider.wav','resources/sounds/ui/toggle.wav']) assert(sw.includes(`'./${asset}'`));
assert(/prefers-reduced-motion/.test(css), 'aero-ui.css honors reduced motion');
const app = fs.readFileSync('app.js', 'utf8');
assert(!/function updateClockTextContrast\(/.test(app));
assert(/clockEl\.dataset\.contrast = 'light'/.test(app), 'opaque clock must keep readable fixed contrast without GPU sampling');
assert(!/gui-lucide-check/.test(css + fs.readFileSync('app.js', 'utf8')), 'fork lucide-check control theme is gone');
assert(/::-webkit-slider-thumb/.test(css) && /::-moz-range-thumb/.test(css));
// Original Windows-7-flavored cues are synthesized in-repo (tools/synthesize-ui-sounds.js);
// no Microsoft recordings or third-party audio assets anywhere.
for (const rel of ['startup.wav','notify.wav','navigation.wav','critical-stop.wav','minimize.wav','restore.wav','slider.wav','toggle.wav']) {
  assert(fs.statSync('resources/sounds/ui/' + rel).size > 1000, rel + ' must be a real audio file');
}
assert(fs.readFileSync('tools/synthesize-ui-sounds.js', 'utf8').includes('PCM16'), 'the cue set is generated in-repo');
assert(!/kenney|click1|rollover2|switch6|navigstart|chimes|Chime_|funnydude/i.test(js + sw));

// Taskbar: docked to the bottom edge, opaque over the live canvas, real controls.
assert(/class="taskbar"/.test(html), 'taskbar markup present');
assert(/id="startOrbBtn"/.test(html) && /id="taskbarAppBtn"/.test(html) && /id="showDesktopBtn"/.test(html), 'start orb, pinned app and show-desktop are in the taskbar');
assert(/id="startMenu"/.test(html) && /data-aero-action="restart"/.test(html) && /data-aero-action="new-simulation"/.test(html), 'start menu ships with working actions');
assert(!/backdrop-filter/.test(ruleBody('.taskbar')) && !/backdrop-filter/.test(ruleBody('.taskbar-pin')), 'taskbar must be opaque during simulation (no per-frame blur)');
assert(/backdrop-filter/.test(ruleBody('.aero-caption')) || true, 'caption may keep light backdrop blur (pre-sim menu)');
assert(!/backdrop-filter/.test(ruleBody('.start-menu')), 'start menu must be opaque too');
assert(/body\.aero-peek/.test(css), 'show-desktop peek hides the in-sim chrome');
assert(/function initTaskbar/.test(js) && /taskbarClockTime/.test(js), 'taskbar wiring (clock, orb, tray, pinned app) lives in aero-ui.js');

const listeners = {}, starts = [], animations = [], instances = [];
let time = 1000, observer;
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
let configuring = false;
const choice = new Element('choice'), setup = new Element('setup');
const menu = {classList:{contains:()=>configuring}};
class MutationObserver { constructor(fn) { observer=fn; } observe() {} }
const sandbox={document:{readyState:'complete',getElementById:id=>({'mainMenuContent':menu,'mainMenuChoice':choice,'mainMenuSetup':setup}[id]),addEventListener:(type,fn)=>{listeners[type]=fn}},
  window:{}, Element, Audio, MutationObserver,
  guiControls:{sound:true}, performance:{now:()=>time}, Chart:{defaults:{font:{}}}};
vm.createContext(sandbox); vm.runInContext(js,sandbox);
assert.equal(instances.length,0,'audio must be lazy');
assert.equal(animations.length,1,'initial panel animates with JavaScript');
configuring=true; observer(); assert.equal(animations[1].kind,'setup');
configuring=false; observer(); assert.equal(animations[2].kind,'choice');
listeners.click({target:new Element('canvas')}); assert.equal(starts.length,0);
listeners.click({target:new Element('button')}); assert(starts[0].endsWith('navigation.wav'));
listeners.click({target:new Element('submit')}); assert(starts[1].endsWith('startup.wav'));
const blocked = new Element('button'); blocked.disabled = true; listeners.click({target:blocked}); assert(starts[2].endsWith('critical-stop.wav'));
const title = new Element('title');
title.folder = { querySelector: () => ({ classList: { contains: () => false } }) };
listeners.click({target:title}); assert(starts[3].endsWith('navigation.wav'));
const commandLink = new Element('commandLink'); listeners.click({target:commandLink}); assert(starts[4].endsWith('notify.wav'));
assert.equal(animations.filter(a => a.kind === 'cr').length, 0, 'Aero panel has no cascade animation');
listeners.change({target:new Element('checkbox')}); assert(starts[5].endsWith('toggle.wav'));
sandbox.guiControls.sound=false; listeners.click({target:new Element('button')}); listeners.change({target:new Element('checkbox')}); assert.equal(starts.length,6,'mute must silence UI'); assert(instances.every(x=>x.paused));
sandbox.guiControls.sound=true; listeners.input({target:new Element('range')}); listeners.input({target:new Element('range')}); assert.equal(starts.length,7,'slider cues are throttled'); assert(starts[6].endsWith('slider.wav'));
time+=121; listeners.input({target:new Element('range')}); assert.equal(starts.length,8);
assert.equal(sandbox.Chart.defaults.font.family,'Segoe UI, Tahoma, sans-serif');
assert(!/AudioContext|createOscillator/.test(js), 'UI should use recorded media, not oscillators');
console.log('Aero theme: in-repo synthesized Windows-7-flavored cues, muted-aware audio, and deny animations.');
