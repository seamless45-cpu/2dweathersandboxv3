'use strict';

// Regression coverage for the session-local uploaded sky. The media block is
// evaluated with small DOM/WebGL fakes so replacement and cleanup behavior is
// tested even on machines without a browser or a codecs installation.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const sky = fs.readFileSync(path.join(root, 'shaders/fragment/skyBackgroundDisplayShader.frag'), 'utf8');

const start = app.indexOf('let backgroundMedia = null;');
const end = app.indexOf('var sim_res_x;', start);
assert(start >= 0 && end > start, 'uploaded-media block exists');
const mediaSource = app.slice(start, end);

const uploads = [];
const deleted = [];
const revoked = [];
const inputs = [];
const images = [];
const videos = [];
let nextTexture = 1;
let nextUrl = 1;
let activeUnit = 0;
let flipY = false;
const textureBindings = new Map();

const gl = {
  TEXTURE11: 11,
  ACTIVE_TEXTURE: 14,
  TEXTURE_BINDING_2D: 15,
  TEXTURE_2D: 1,
  RGBA: 2,
  RGBA8: 3,
  SRGB8_ALPHA8: 4,
  UNSIGNED_BYTE: 5,
  NEAREST: 6,
  LINEAR: 7,
  TEXTURE_MIN_FILTER: 8,
  TEXTURE_MAG_FILTER: 9,
  TEXTURE_WRAP_S: 10,
  TEXTURE_WRAP_T: 11,
  CLAMP_TO_EDGE: 12,
  UNPACK_FLIP_Y_WEBGL: 13,
  createTexture: () => ({id: nextTexture++}),
  activeTexture(unit) { activeUnit = unit; },
  bindTexture(target, texture) { textureBindings.set(activeUnit, texture); },
  texParameteri() {},
  texImage2D(...args) { uploads.push(args); },
  getParameter(parameter) {
    if (parameter === gl.ACTIVE_TEXTURE) return activeUnit;
    if (parameter === gl.TEXTURE_BINDING_2D) return textureBindings.get(activeUnit) || null;
    if (parameter === gl.UNPACK_FLIP_Y_WEBGL) return flipY;
    return false;
  },
  pixelStorei(parameter, value) { if (parameter === gl.UNPACK_FLIP_Y_WEBGL) flipY = value; },
  deleteTexture(texture) { deleted.push(texture); },
  isContextLost() { return false; }
};

class MockInput {
  constructor() {
    this.style = {};
    this.listeners = {};
    this.files = [];
    this.clicked = 0;
    inputs.push(this);
  }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  click() { this.clicked++; }
}

class MockImage {
  constructor() {
    this.naturalWidth = 0;
    this.naturalHeight = 0;
    images.push(this);
  }
}

class MockVideo {
  constructor() {
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.readyState = 0;
    this.currentTime = 0;
    this.listeners = {};
    this.playCalls = 0;
    this.pauseCalls = 0;
    videos.push(this);
  }
  addEventListener(name, callback) {
    (this.listeners[name] ||= []).push(callback);
  }
  removeAttribute(name) { this[name] = ''; }
  load() { this.loadCalls = (this.loadCalls || 0) + 1; }
  pause() { this.pauseCalls++; }
  play() { this.playCalls++; return Promise.resolve(); }
}

function element(tag) {
  if (tag === 'input') return new MockInput();
  if (tag === 'video') return new MockVideo();
  return {
    tag,
    style: {},
    children: [],
    setAttribute(name, value) { this[name] = value; },
    appendChild(child) { this.children.push(child); }
  };
}

const document = {
  body: {appendChild() {}},
  getElementById(id) { return inputs.find(input => input.id === id) || null; },
  createElement: element
};

const context = {
  console,
  Uint8Array,
  gl,
  document,
  Image: MockImage,
  URL: {
    createObjectURL() { return 'blob:test-' + nextUrl++; },
    revokeObjectURL(url) { revoked.push(url); }
  }
};
vm.createContext(context);
vm.runInContext(mediaSource + `
  this.mediaApi = {
    choose: chooseBackgroundMedia,
    load: loadBackgroundMediaFile,
    clear: clearBackgroundMedia,
    update: updateBackgroundMediaTexture,
    kind: backgroundMediaKind,
    get media() { return backgroundMedia; },
    setStatusElement(element) { backgroundMediaStatusElement = element; }
  };
`, context);
const api = context.mediaApi;
const status = element('div');
api.setStatusElement(status);

assert.strictEqual(api.kind({name: 'sky.png', type: 'image/png'}), 'image');
assert.strictEqual(api.kind({name: 'sky.mp4', type: 'video/mp4'}), 'video');
assert.strictEqual(api.kind({name: 'sky.png', type: ''}), 'image');
assert.strictEqual(api.kind({name: 'notes.txt', type: 'text/plain'}), null);

api.choose();
assert.strictEqual(inputs.length, 1);
assert.strictEqual(inputs[0].accept, 'image/*,video/*');
assert.strictEqual(inputs[0].multiple, false, 'multiple files must not create a playlist');
assert.strictEqual(inputs[0].clicked, 1);

// Uploads must not steal unit 11 from the simulation's tornado/lightning pass.
const sentinelTexture = {id: 'tornado-sentinel'};
gl.activeTexture(gl.TEXTURE11);
gl.bindTexture(gl.TEXTURE_2D, sentinelTexture);
gl.activeTexture(7);

// Image decode uploads once, then releases both the DOM image and object URL.
api.load({name: 'sky.png', type: 'image/png'});
const image = images[images.length - 1];
assert.strictEqual(api.media.kind, 'image');
image.naturalWidth = 640;
image.naturalHeight = 480;
image.onload();
assert.strictEqual(api.media.ready, true);
assert.strictEqual(api.media.width, 640);
assert.strictEqual(api.media.height, 480);
assert.strictEqual(api.media.element, null);
assert(uploads.some(args => args[args.length - 1] === image), 'image reached WebGL');
assert(revoked.length > 0, 'image object URL is revoked after upload');
assert.strictEqual(activeUnit, 7, 'upload restores the previously active texture unit');
assert.strictEqual(textureBindings.get(11), sentinelTexture, 'upload restores unit 11');
assert.strictEqual(flipY, false, 'upload restores UNPACK_FLIP_Y_WEBGL');

// Video is explicitly silent and inline, and only new playback times upload.
api.load({name: 'sky.mp4', type: 'video/mp4'});
const video = videos[videos.length - 1];
assert.strictEqual(video.muted, true);
assert.strictEqual(video.defaultMuted, true);
assert.strictEqual(video.volume, 0);
assert.strictEqual(video.playsInline, true);
assert.strictEqual(video.loop, true);
video.videoWidth = 1280;
video.videoHeight = 720;
video.readyState = 2;
video.listeners.loadeddata[0]();
assert.strictEqual(api.media.ready, true);
assert.strictEqual(video.playCalls, 1);
const afterFirstVideoFrame = uploads.length;
api.update();
assert.strictEqual(uploads.length, afterFirstVideoFrame, 'stationary video is not re-uploaded');
video.currentTime = 0.5;
api.update();
assert.strictEqual(uploads.length, afterFirstVideoFrame + 1, 'new video frame is uploaded');
assert.strictEqual(activeUnit, 7, 'video frame upload restores the active unit');
assert.strictEqual(textureBindings.get(11), sentinelTexture, 'video frame upload restores unit 11');
api.clear();
assert.strictEqual(video.pauseCalls, 1);
assert.strictEqual(video.loadCalls, 1, 'clear releases the video resource');
assert(deleted.length > 0, 'replacement/clear deletes the old texture');
assert.strictEqual(api.media, null);
assert.strictEqual(status.textContent, 'Procedural sky');

// A late decode from an older selection cannot overwrite the newest upload.
api.load({name: 'old.png', type: 'image/png'});
const oldImage = images[images.length - 1];
api.load({name: 'new.png', type: 'image/png'});
const newImage = images[images.length - 1];
const beforeStaleDecode = uploads.length;
oldImage.naturalWidth = oldImage.naturalHeight = 100;
oldImage.onload();
assert.strictEqual(uploads.length, beforeStaleDecode, 'stale image decode is ignored');
newImage.naturalWidth = newImage.naturalHeight = 200;
newImage.onload();
assert.strictEqual(api.media.name, 'new.png');
assert.strictEqual(api.media.width, 200);
assert(uploads.some(args => args[args.length - 1] === newImage));
api.clear();

// Check the contain transform independently at wide and tall viewports.
function containedUV(screen, viewport, media) {
  const viewportAspect = viewport[0] / viewport[1];
  const mediaAspect = media[0] / media[1];
  if (viewportAspect > mediaAspect) {
    return [(screen[0] - 0.5) * viewportAspect / mediaAspect + 0.5, screen[1]];
  }
  return [screen[0], (screen[1] - 0.5) * mediaAspect / viewportAspect + 0.5];
}
assert.deepStrictEqual(containedUV([0.5, 0.5], [2000, 1000], [1000, 1000]), [0.5, 0.5]);
assert.deepStrictEqual(containedUV([0.25, 0.5], [2000, 1000], [1000, 1000]), [0, 0.5]);
assert.deepStrictEqual(containedUV([0.75, 0.5], [2000, 1000], [1000, 1000]), [1, 0.5]);
assert.deepStrictEqual(containedUV([0.5, 0.25], [1000, 2000], [1000, 1000]), [0.5, 0]);
assert(containedUV([0.1, 0.5], [2000, 1000], [1000, 1000])[0] < 0, 'letterbox remains outside the source');

assert.match(sky, /object-fit: contain/);
assert.match(sky, /backgroundMediaViewportSize/);
assert.match(sky, /mediaInside/);
assert.match(sky, /texture\(backgroundMediaTex, mediaUV\)/);
assert.match(sky, /screenUV = gl_FragCoord\.xy \/ backgroundMediaViewportSize - backgroundMediaShake/);
assert.match(app, /shakeOffset\.x \* cam\.curZoom \* 0\.5/);
assert.match(app, /shakeOffset\.y \* canvas_aspect \* cam\.curZoom \* 0\.5/);
assert.match(app, /video\.muted = true/);
assert.match(app, /video\.defaultMuted = true/);
assert.match(app, /input\.multiple = false/);

console.log('Background media upload, muting, replacement, cleanup and contain-fit regressions passed');
