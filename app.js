/*
This program is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version. This program is distributed in the hope that it will be useful, but
WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more
details. You should have received a copy of the GNU General Public License along
with this program. If not, see <https://www.gnu.org/licenses/>.
*/

/*
 * Which build is running, in the console, once. The cache-buster on this script's own
 * URL is the answer, and it is worth printing: a service worker serving yesterday's
 * shell looks exactly like a bug that was already fixed.
 */
(function logBuild()
{
  const script = document.currentScript;
  const build = script && script.src ? (script.src.match(/[?&]v=([^&]+)/) || [])[1] : null;
  if (build)
    console.info('2D Weather Sandbox - build ' + build);
})();

/*
 * Delays between the three extra attempts every file on the startup path gets.
 * Module scope on purpose: loadSourceFile() is a hoisted function declaration
 * inside mainScript that runs near the top of it, so a const declared next to
 * the function would still be in its temporal dead zone at the first call.
 */
const LOAD_RETRY_DELAYS_MS = [300, 900, 2000];

// Shaders whose failure disables one feature instead of stopping the start.
// loadShader returns null for them, and the caller leaves that program unbuilt.
const OPTIONAL_SHADER_FILES = new Set(['tornadoDamageShader.frag', 'lightningIlluminationShader.frag']);

// WebGL shader objects do not carry their source filename. Keep that context out
// of the GL objects themselves so a link failure can still name the exact pair
// when a driver returns an empty info log.
const SHADER_SOURCE_NAMES = new WeakMap();

// Last-resort post pass for drivers that cannot link the full shader. Keep this
// source small: scene visibility, exposure and tone mapping are more important
// than optional anti-aliasing or reprojection effects on a failing device.
const POST_PROCESSING_COMPATIBILITY_FRAGMENT_SOURCE = `#version 300 es
// compatibility post-processing shader
precision highp float;
precision highp sampler2D;

in highp vec2 texCoord;
uniform sampler2D hdrTex;
uniform float exposure;
uniform bool toneMappingEnabled;
out vec4 fragmentColor;

void main()
{
  vec3 color = max(texture(hdrTex, texCoord).rgb, vec3(0.0));
  color = max(color * exposure, vec3(0.0));
  if (toneMappingEnabled) {
    vec3 x = color * 0.6;
    color = clamp((x * (2.51 * x + 0.03)) /
                  (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }
  fragmentColor = vec4(clamp(pow(color, vec3(0.5)), 0.0, 1.0), 1.0);
}
`;

function webglFailureDetail(infoLog, glError)
{
  const message = typeof infoLog === 'string' ? infoLog.trim() : '';
  if (message)
    return message;
  const code = Number.isFinite(glError) && glError !== 0
    ? `; WebGL error 0x${glError.toString(16).toUpperCase().padStart(4, '0')}`
    : '; no additional driver detail';
  return 'empty driver info log' + code;
}

/*
 * The build this page was booted with, read once at parse time.
 */
const APP_BUILD = (() => {
  const script = document.currentScript;
  const src = script && script.src ? script.src : '';
  const match = src.match(/[?&]v=([^&]+)/);
  return match ? match[1] : null;
})();

/*
 * The service worker is allowed to take over a running page the moment it
 * activates — that is the point of skipWaiting — and from then on every fetch
 * on this page is answered by the *new* shell. If this page booted from code
 * that is not the shell's code anymore, starting a simulation pairs old JS
 * with new shaders and textures, which is one way an app "crashes on load"
 * for no reason that shows up in the console of either version alone.
 * Before committing to a start, ask the worker which build it is serving.
 * Returns null when the page cannot tell (no service worker, slow worker,
 * file://) — never blocks a start it cannot reason about.
 */
function checkShellVersion()
{
  if (!APP_BUILD)
    return Promise.resolve(null);
  const controller = typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!controller)
    return Promise.resolve(null);
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 250);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      const version = event.data && event.data.version;
      resolve(typeof version === 'string' ? version : null);
    };
    try {
      controller.postMessage({type : 'PING_VERSION'}, [channel.port2]);
    } catch (error) {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

function updateSetupSliders()
{
  let simResX = parseInt(simResSelX.value);
  let simResY = parseInt(simResSelY.value);
  let simHeight = parseInt(simHeightSel.value);

  let cellHeight = simHeight / simResY;
  let simWidth = cellHeight * simResX;

  document.getElementById('simWorldProperties').innerHTML = 'cellHeight: ' + cellHeight.toFixed(1) + ' m  &nbsp&nbsp&nbsp   Simulation width: ' + (simWidth / 1000).toFixed(1) + ' km';

  document.getElementById('simHeightWarning').style.display = (simHeight == 12000) ? 'none' : 'block';
  document.getElementById('simResYWarning').style.display = (simResY == 300) ? 'none' : 'block';
  document.getElementById('simResShowX').value = simResX;
  document.getElementById('simResShowY').value = simResY
  document.getElementById('simHeightShow').value = simHeight + ' m';
  document.querySelectorAll('#startBtn input[type="range"]').forEach((slider) => {
    const min = Number(slider.min);
    const max = Number(slider.max);
    const value = Number(slider.value);
    const progress = max > min ? ((value - min) / (max - min)) * 100 : 0;
    slider.style.setProperty('--range-progress', `${progress}%`);
  });
  updatePerformanceEstimate(simResX, simResY);
}

function updatePerformanceEstimate(simResX, simResY)
{
  const estimate = document.getElementById('performanceEstimate');
  if (!estimate)
    return;

  const cellCount = simResX * simResY;
  const deviceMemory = navigator.deviceMemory;
  const logicalCores = navigator.hardwareConcurrency;
  const memoryBudget = Number.isFinite(deviceMemory)
    ? clamp(deviceMemory * 350000, 1000000, 4200000)
    : 1500000;
  const coreBudget = Number.isFinite(logicalCores)
    ? clamp(logicalCores * 250000, 1000000, 2500000)
    : 1500000;
  const estimatedCapacity = Math.min(memoryBudget, coreBudget);
  const workloadRatio = cellCount / estimatedCapacity;
  const level = workloadRatio <= 0.7 ? 'good'
    : workloadRatio <= 1.25 ? 'moderate'
    : workloadRatio <= 2 ? 'challenging'
    : 'demanding';
  const labels = {
    good : 'Should run smoothly',
    moderate : 'Moderate workload',
    challenging : 'May run slowly',
    demanding : 'Very demanding'
  };
  const deviceDetails = [
    Number.isFinite(deviceMemory) ? `about ${deviceMemory} GB memory` : null,
    Number.isFinite(logicalCores) ? `${logicalCores} logical CPU cores` : null
  ].filter(Boolean);

  estimate.dataset.level = level;
  estimate.querySelector('[data-performance-estimate-label]').textContent = labels[level];
  estimate.querySelector('[data-performance-estimate-details]').textContent =
    `${cellCount.toLocaleString()} simulation cells` +
    (deviceDetails.length ? ` · browser reports ${deviceDetails.join(' and ')}` : ' · device details unavailable');

  const memory = estimate.querySelector('[data-performance-estimate-memory]');
  if (memory)
    memory.textContent = `· about ${simulationGraphicsMemoryMB(cellCount).toFixed(0)} MB of graphics memory for the simulation`;
}

/*
 * What a simulation of this size asks the GPU for, before the display has drawn a
 * single frame.
 *
 * The simulation keeps its state in float textures, and almost all of them are four
 * 32-bit channels per cell: velocity, pressure and temperature in `base`, the four
 * water fields in `water`, and the light field - two ping-ponged textures each,
 * plus the precipitation feedback buffer. That is 7 x 16 = 112 bytes a cell. On top
 * of that: the wall texture pair at 4 bytes each, curl 4, vorticity 8, deposition 8,
 * rain accumulation 4, the half-float emitted-light map 8, and its half-float blur
 * chain about 10.7 - **163 bytes a cell**.
 *
 * At the default 2000 x 300 that is 93 MB, which is still more than everything else in
 * the app put together (the surface map is 10.5 MB, the bolt artwork about 33 MB with mipmaps, and the
 * HDR and bloom targets about 10 MB at a 1600 x 900 window). At 3000 x 300 - what
 * this app used to ask for before anybody counted - it is 140 MB, and that request
 * on top of everything else is what took the graphics context down at load. It is
 * the number that decides whether a machine can hold a given resolution, so the
 * setup screen shows it next to the resolution sliders.
 */
function simulationGraphicsMemoryMB(cellCount)
{
  const BYTES_PER_CELL = 163;
  return cellCount * BYTES_PER_CELL / (1024 * 1024);
}

/*
 * A machine that has already lost a graphics context to memory gets a lighter
 * starting point next time instead of the same request that took it down.
 *
 * The resolution is the only lever big enough to matter (see the memory table above:
 * halving it halves the simulation's 93 MB into 47), and it is left at the tuned
 * vertical resolution - the horizontal one is halved, which costs horizontal detail
 * rather than the vertical resolution the physics is tuned for. The sliders stay live, and
 * the note on the setup screen says what happened and how to undo it.
 */
function applyLowGraphicsMemoryDefault()
{
  let flagged = false;
  try {
    flagged = localStorage.getItem('lowGraphicsMemory') === '1';
  } catch (error) { /* storage disabled: nothing to apply */ }

  if (!flagged || typeof simResSelX === 'undefined' || !simResSelX)
    return;

  const note = document.getElementById('lowGraphicsMemoryNote');
  if (note)
    note.style.display = 'block';

  const horizontal = parseInt(simResSelX.value, 10);
  if (Number.isFinite(horizontal))
    simResSelX.value = String(Math.max(100, Math.round(horizontal / 2 / 100) * 100));

  updateSetupSliders();
}

if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', applyLowGraphicsMemoryDefault);
else
  applyLowGraphicsMemoryDefault();

var FPS = 60.0;

// Measure the browser's animation-frame cadence before the simulation starts.
// A numeric target above this ceiling must not force the simulation down to one
// step/frame on a lower-refresh screen. This never changes the saved target.
function frameRateFromIntervals(intervals)
{
  const valid = intervals.filter(ms => Number.isFinite(ms) && ms >= 2 && ms <= 100).sort((a, b) => a - b);
  if (valid.length < 4) return null;
  // A low percentile avoids occasional skipped startup frames, without letting
  // a single unusually short interval invent a high refresh rate.
  return Math.round(1000 / valid[Math.floor((valid.length - 1) * 0.25)]);
}

function measureAnimationFrameCeiling()
{
  if (document.hidden) return Promise.resolve(null);
  return new Promise(resolve => {
    let previous = null, pending = null, finished = false;
    const intervals = [];
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (pending !== null) cancelAnimationFrame(pending);
      resolve(frameRateFromIntervals(intervals));
    };
    const sample = timestamp => {
      if (finished) return;
      if (previous !== null && timestamp > previous) intervals.push(timestamp - previous);
      previous = timestamp;
      if (intervals.length >= 12 || document.hidden) finish();
      else pending = requestAnimationFrame(sample);
    };
    const timeout = setTimeout(finish, 750);
    pending = requestAnimationFrame(sample);
  });
}

function maximumFrameRateValue(setting)
{
  const value = Number(setting);
  return setting === 'Display refresh' || !Number.isFinite(value) || value <= 0 ? null : value;
}

// Frame-cap pacing.
//
// The cap's deadline has to advance from the *previous* deadline, not from the
// frame that just rendered. Re-anchoring to the current animation-frame
// timestamp (what this used to do) quantises the achievable rate to the
// display's own grid: with the default 60 fps cap a 90 Hz panel could only
// render every second frame (45 fps), 144 Hz every third (48 fps) and 75 Hz
// every second (37.5 fps) - a permanent frame-rate loss on every display whose
// refresh rate is not a multiple of the cap, with "constant lag" as the only
// symptom. Advancing by whole intervals keeps the average on the requested rate
// (at 144 Hz that is a 3-frame / 2-frame alternation) while still refusing to
// burst after a hitch: a deadline that is already more than one interval in the
// past restarts from now instead of replaying catch-up frames.
//
// Shared scratch object: this runs on every animation frame.
const frameCapDecision = {render : true, deadline : 0};
function scheduleCappedFrame(previousDeadline, frameTimestamp, frameIntervalMs)
{
  // How far before the deadline a frame may arrive and still be rendered. The old fixed
  // 0.5 ms was tight enough that ordinary animation-frame timestamp jitter (browsers do not
  // deliver exactly 16.667 ms) landed on the wrong side of it, and each of those frames was
  // a *dropped* frame: the app declined a tick it could have rendered. A tenth of the cap
  // interval, clamped to 0.5-2 ms, absorbs the jitter without letting frames through faster
  // than the target.
  const arrivalTolerance = Math.min(2.0, Math.max(0.5, frameIntervalMs * 0.1));
  if (previousDeadline > 0 && frameTimestamp + arrivalTolerance < previousDeadline) {
    frameCapDecision.render = false;
    frameCapDecision.deadline = previousDeadline;
    return frameCapDecision;
  }
  let deadline = previousDeadline > 0 ? previousDeadline + frameIntervalMs : frameTimestamp + frameIntervalMs;
  if (deadline <= frameTimestamp)
    deadline = frameTimestamp + frameIntervalMs;
  frameCapDecision.render = true;
  frameCapDecision.deadline = deadline;
  return frameCapDecision;
}

function automaticSimulationIterations(current, fps, requestedTarget, frameCeiling, maxFrameRate)
{
  if (requestedTarget === 'Unlocked') return current;
  const requested = Number(requestedTarget);
  if (!Number.isFinite(requested) || requested <= 0 || !Number.isFinite(fps) || fps < 0) return current;
  const ceilings = [requested];
  if (Number.isFinite(frameCeiling) && frameCeiling > 0) ceilings.push(frameCeiling);
  if (Number.isFinite(maxFrameRate) && maxFrameRate > 0) ceilings.push(maxFrameRate);
  const target = Math.min(...ceilings);
  // Match the measured display/render cap while avoiding small integer-FPS
  // fluctuations repeatedly changing the requested iteration count.
  const adjustment = fps >= target - Math.max(1.5, target * 0.025) ? 1 : (fps / target - 1.0) * 5.0;
  return Math.round(Math.min(50, Math.max(1, current + adjustment)));
}


function mixGeneric(a, b, t, {clamp = false} = {})
{
  const clampT = v => (v < 0 ? 0 : v > 1 ? 1 : v);

  if (typeof a === 'number' && typeof b === 'number') {
    const tt = clamp ? clampT(t) : t;
    return a * (1 - tt) + b * tt;
  }

  // arrays / typed arrays
  if (Array.isArray(a) || ArrayBuffer.isView(a)) {
    if (!Array.isArray(b) && !ArrayBuffer.isView(b))
      throw new TypeError('mismatched types');
    if (a.length !== b.length)
      throw new RangeError('length mismatch');
    const out = new (Array.isArray(a) ? Array : a.constructor)(a.length);
    for (let i = 0; i < a.length; i++) {
      const tt = clamp ? clampT(t[i] ?? t) : (Array.isArray(t) ? t[i] ?? t : t);
      out[i] = a[i] * (1 - tt) + b[i] * tt;
    }
    return out;
  }

  // vector-like object with same keys
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const out = {};
    for (const k of Object.keys(a)) {
      if (typeof a[k] === 'number' && typeof b[k] === 'number') {
        const tt = clamp ? clampT(t[k] ?? t) : (t && typeof t === 'object' ? (t[k] ?? t) : t);
        out[k] = a[k] * (1 - tt) + b[k] * tt;
      }
    }
    return out;
  }

  throw new TypeError('Unsupported types for mixGeneric');
}

// Real soundings come from NOAA's IGRA archive (igra.js, loaded before this file).
// Returns null when a newer request has superseded this one, and [] when there is no sounding.
async function loadSounding(stationID, timeStamp, requestId)
{
  const superseded = () => requestId !== soundingRequestId;
  setSoundingStatus('Loading sounding...');
  try {
    const rows = await loadIgraSounding(+stationID, new Date(timeStamp * 1000), message => {
      if (!superseded())
        setSoundingStatus(message);
    });
    if (superseded())
      return null;
    // IGRA soundings can lack a whole field (often the wind); such rows cannot force the simulation.
    const usableRows = rows.filter(row => !sampleIsInvalid(row));
    if (usableRows.length <= 10)
      throw new Error('This sounding lacks temperature, humidity or wind data');
    showSoundingPreview(usableRows);
    setSoundingStatus('');
    return usableRows;
  } catch (error) {
    if (superseded())
      return null;
    console.warn('Sounding unavailable:', error.message);
    showSoundingPreview(null);
    // fetch() and the unzip stream report failures as a bare TypeError ("Failed to fetch").
    const reason = error instanceof TypeError ? 'Could not download from the NOAA IGRA archive' : error.message;
    setSoundingStatus(reason + '. Please select a different time or station.');
    return [];
  }
}

// The preview lives in the start menu, which is gone once a simulation is running.
function showSoundingPreview(rows)
{
  const preview = document.getElementById('soundingPreview');
  if (!preview)
    return;
  preview.hidden = !rows;
  if (rows)
    drawSoundingPreview(preview, rows);
}

function setSoundingStatus(message)
{
  const status = document.getElementById('soundingStatus');
  if (status)
    status.textContent = message;
}

function sampleIsInvalid(s)
{
  return !s || !Number.isFinite(s.alt) || !Number.isFinite(s.t) || !Number.isFinite(s.td) ||
    !Number.isFinite(s.vel) || !Number.isFinite(s.angle);
}

function rawSoundingToSimSounding(soundingData, simHeight, inSimSoundingRes)
{
  const validSoundingData = soundingData
    .filter(sample => !sampleIsInvalid(sample))
    .sort((a, b) => a.alt - b.alt);
  if (validSoundingData.length == 0)
    throw new Error('The sounding profile contains no valid samples.');

  const soundingForSim = [];
  let soundingDataIndex = 0;

  for (let y = 0; y < inSimSoundingRes; y++) {

    const inSimAlt = y * (simHeight / sim_res_y);

    while (soundingDataIndex < validSoundingData.length - 1 &&
           validSoundingData[soundingDataIndex].alt < inSimAlt) {
      soundingDataIndex++;
    }

    const sampleAboveOrEqual = validSoundingData[soundingDataIndex];
    const sampleBelow = validSoundingData[Math.max(soundingDataIndex - 1, 0)];
    let sample = sampleAboveOrEqual;
    if (sampleAboveOrEqual.alt != sampleBelow.alt &&
        inSimAlt > sampleBelow.alt && inSimAlt < sampleAboveOrEqual.alt) {
      const interpolation = (inSimAlt - sampleBelow.alt) /
        (sampleAboveOrEqual.alt - sampleBelow.alt);
      sample = mixGeneric(sampleBelow, sampleAboveOrEqual, interpolation);
    }

    const twoDimentionalVel = sample.vel * Math.cos(sample.angle * degToRad); // km/h

    const inSimVel = msToRawVelocity(twoDimentionalVel / 3.6); // convert to m/s first

    soundingForSim[y] = {'t' : sample.t, 'td' : sample.td, 'vel' : inSimVel};
  }

  return soundingForSim;
}

var stationSelector;

const presets = [
  {name : 'Summer storms in northern Italy', location : 'Milan', date : '2025-06-05', hour : 12}, {name : 'Some cells in the Netherlands', location : 'Essen', date : '2016-06-23', hour : 12},
  {name : 'Supercell in the Netherlands', location : 'De Bilt', date : '2014-06-09', hour : 12}, {name : 'Cold winter on Gotland', location : 'Gotland', date : '2025-01-03', hour : 12},
  {name : 'Spring cells in Germany', location : 'Stuttgart', date : '2021-06-09', hour : 12}, {name : 'Hot summer in Spain', location : 'Madrid', date : '2018-07-07', hour : 12},
  {name : 'Double inversion over Sicily', location : 'Sicily', date : '2021-07-14', hour : 12}, {name : 'Low base with CAPE in Rome', location : 'Rome', date : '2021-07-16', hour : 12},
  {name : 'High low level cape over mediterranean in fall', location : 'Ajaccio', date : '2025-10-23', hour : 12}
];

var startDate;
var startLatitude;

function createPresetSelect()
{
  let select = document.getElementById('presetSelect');

  //  console.log(presets);

  presets.forEach((preset, index) => {
    const option = document.createElement('option');
    option.value = index;
    option.textContent = preset.name;
    select.appendChild(option);
  });
  select.value = -1;

  select.onchange = function() {
    const presetIndex = Number(select.value);
    if (select.value === '' || !Number.isInteger(presetIndex))
      return;
    const preset = presets[presetIndex];
    if (!preset)
      return;
    const station = soundingStations[preset.location];
    if (!station)
      throw new Error(`Unknown sounding station in preset: ${preset.location}`);

    document.getElementById('datePicker').value = preset.date;

    startDate = new Date(preset.date + 'T00:00:00');

    document.getElementById('hourSelector').value = preset.hour;

    stationSelector.value = station.id;
    stationSelector.dispatchEvent(new Event('change', {bubbles : true}));
  };
}

const soundingStations = {
  'Andoya' : {id : 1010, lat : 69.1144},
  'Lapland' : {id : 2836, lat : 67.4160},
  'Iceland' : {id : 4018, lat : 64.9631},
  'Trondheim' : {id : 1241, lat : 63.4305},
  'Helsinki' : {id : 2963, lat : 60.1699},
  'Stavanger' : {id : 1415, lat : 58.9700},
  'Gotland' : {id : 2591, lat : 57.6359},
  'North Sea' : {id : 1400, lat : 56.5333},
  'Moscow' : {id : 27730, lat : 55.7558},
  'Gdańsk' : {id : 12120, lat : 54.3520},
  'Greifswald' : {id : 10184, lat : 54.0833},
  'Norderney' : {id : 10113, lat : 53.7000},
  'Hamburg' : {id : 10035, lat : 53.5507},
  'Nottingham' : {id : 3354, lat : 52.9500},
  'Bergen(DE)' : {id : 10238, lat : 52.8092},
  'Meppen' : {id : 10304, lat : 52.7928},
  'Berlin' : {id : 10393, lat : 52.5235},
  'Warsaw' : {id : 12374, lat : 52.2297},
  'De Bilt' : {id : 6260, lat : 52.1085},
  'Essen' : {id : 10410, lat : 51.4556},
  'Wroclaw' : {id : 12425, lat : 51.1079},
  'Brussels' : {id : 6458, lat : 50.8371},
  'Meiningen' : {id : 10548, lat : 50.5678},
  'Kraków' : {id : 12575, lat : 50.0647},
  'Idar-Oberstein' : {id : 10618, lat : 49.7167},
  'Nuremberg' : {id : 10771, lat : 49.4521},
  'Paris' : {id : 7145, lat : 48.8567},
  'Stuttgart' : {id : 10739, lat : 48.7758},
  'Brest' : {id : 7110, lat : 48.3900},
  'Vienna' : {id : 11035, lat : 48.2092},
  'Altenstadt' : {id : 10954, lat : 48.3556},
  'Munich' : {id : 10868, lat : 48.1333},
  'peißenberg' : {id : 10962, lat : 47.7975},
  'Insbruck' : {id : 11120, lat : 47.2692},
  'Bern' : {id : 6610, lat : 46.9480},
  'Udine' : {id : 16045, lat : 46.0713},
  'Zagreb' : {id : 14240, lat : 45.8150},
  'Milan' : {id : 16064, lat : 45.4642},
  'Bordeaux' : {id : 7510, lat : 44.8378},
  'Bologna' : {id : 16144, lat : 44.4968},
  'Bucharest' : {id : 15420, lat : 44.4268},
  'Cuneo' : {id : 16113, lat : 44.3843},
  'Zadar' : {id : 14430, lat : 44.1194},
  'Montpellier' : {id : 7645, lat : 43.6119},
  'Barcelona' : {id : 8190, lat : 41.3851},
  'Ajaccio' : {id : 7761, lat : 41.9192},
  'Rome' : {id : 16245, lat : 41.9028},
  'Istanbul' : {id : 17064, lat : 41.0082},
  'Madrid' : {id : 8221, lat : 40.4168},
  'Sardinia' : {id : 16546, lat : 40.1209},
  'Lisbon' : {id : 8536, lat : 38.7223},
  'Athens' : {id : 16716, lat : 37.9792},
  'Sicily' : {id : 16429, lat : 37.6000},
  'Krete' : {id : 16754, lat : 35.2401},
  'Cyprus' : {id : 17607, lat : 35.1264},
  'Palestine' : {id : 40179, lat : 32.0853},
  'Cairo' : {id : 62378, lat : 30.0444},
};

function createStationSelect()
{
  let select = document.getElementById('stationSelect');

  for (const [key, value] of Object.entries(soundingStations)) {
    let option = document.createElement('option');
    option.value = value.id;
    option.innerHTML = key + ' ' + value.lat.toFixed(1) + '° N';
    select.appendChild(option);
  }
  select.value = 10868;

  select.onchange = function() {
    const station = Object.values(soundingStations)[select.selectedIndex];
    if (!station)
      throw new Error('The selected sounding station is not available.');
    startLatitude = station.lat;
    prepareSounding();
  };

  let datePicker = document.getElementById('datePicker');
  datePicker.onchange = function() {
    startDate = datePicker.value ? new Date(datePicker.value + 'T00:00:00') : null;
    prepareSounding();
  };

  return select;
}


// Ensure the DOM is fully loaded before running the function
document.addEventListener('DOMContentLoaded', () => {
  createPresetSelect();
  stationSelector = createStationSelect();
  prepareSounding();
});


var canvas;
var gl;

var clockEl;
var lastClockTextKey = '';            // DOM clock only re-renders when visible text changes

var simDateTime;

var SETUP_MODE = false;
// Setup brightens the preview with post exposure. Terrain HDR reaches about 6 on the tallest hills,
// and 50x pushed those crests to clipped white with a red fringe (a phone GPU showed it). 8 keeps the
// terrain readable without clipping the crests. Read only by the setup branches.
const SETUP_POST_EXPOSURE = 8.0;

var loadingBar;
var cam;
var soundSystem;

const PI = 3.14159265359;
const degToRad = 0.0174533;
const radToDeg = 57.2957795;
const kmToMil = 0.62137;
const mToFt = 3.28084;

const saveFileVersionID = 263574037; // Uint32 id to check if save file is compatible
const COMPATIBLE_SAVE_VERSION_V1 = 263574036;
const MOTION_BLUR_WARNING = 'excessive blur can cause heavy frame drops.';

const guiControls_default = {
  vorticity : 0.005,
  dragMultiplier : 0.001, // 0.01
  wind : 0.0,
  globalEffectsStartAlt : 0,
  globalEffectsEndAlt : 10000,
  globalDrying : 0.000000, // 0.000010
  globalHeating : 0.0,
  soundingForcing : 0.0,
  sunIntensity : 1.0,
  waterTemperature : 25.0, // °C
  dynamicWaterTemperature : true,
  landEvaporation : 0.00005,
  waterEvaporation : 0.0001,
  evapHeat : 2.90,          //  Real: 2260 J/g
  meltingHeat : 0.43,       //  Real:  334 J/g
  condensationRate : 0.0050,
  waterWeight : 0.25,       // 0.50
  inactiveDroplets : 0,
  aboveZeroThreshold : 1.0, // PRECIPITATION
  subZeroThreshold : 0.005, // 0.01
  spawnChance : 0.00005,    // 30. 10 to 50
  snowDensity : 0.2,        // 0.3
  fallSpeed : 0.0005,       // upstream niels747 fall speed coefficient
  growthRate0C : 0.0001,    // 0.0005
  growthRate_30C : 0.001,   // 0.01
  freezingRate : 0.01,
  meltingRate : 0.01,
  evapRate : 0.0008, // 0.0005
  displayMode : 'DISP_REAL',
  wrapHorizontally : false,
  SmoothCam : false,
  camSpeed : 0.01,
  exposure : 1.0,
  timeOfDay : 9.9,
  latitude : 45.0,
  month : 6.65, // Northern hemisphere summer solstice
  sunAngle : 9.9,
  dayNightCycle : true,
  accelerateNight : true,
  realTimeCycle : false, // sync the sun to the user's wall clock (date and time of day)
  greenhouseGases : 0.0010,
  waterGreenHouseEffect : 0.0023,
  IR_rate : 1.0,
  tool : 'TOOL_NONE',
  artificialLightningVariant : 'ordinary_cg', // what the Artificial Lightning tool queues on click
  fireworkIntensity : 12,
  fireworkDuration : 2.5,
  brushSize : 20,
  wholeWidth : false,
  wholeWidthBrushWidth : 100,
  brushIntensity : 0.01,
  vaporIntensity : 50,     // Vapor Generator strength, 0-100 (as a percent)
  tornadoFormation : true, // storm-driven tornado genesis (needs deep convection + wind shear + rotation)
  windPushStrengthMph : 50,
  windPushDirection : 'right',
  windPushSetTemperature : false,
  windPushAirTemperatureC : 15,
  windPushSetHumidity : false,
  windPushRelativeHumidity : 60,
  windPushVerticalStrengthMph : 0,
  windPushVapor : 0,
  derechoStrengthMph : 120,
  microburstStrengthMph : 80,
  allowCaves : true,
  showGraph : false,
  realDewPoint : false, // show real dew point in graph, instead of dew point with cloud water included
  enablePrecipitation : true,
  showDrops : false,
  paused : false,
  IterPerFrame : 10,
  auto_IterPerFrame : true,
  // Factory Auto FPS Target is 60 (was 120): a 120 target made the sim ramp
  // toward maximum GPU load on 120 Hz+ displays for no visible gain there, and
  // on weak devices it chased a frame rate the hardware cannot reach. Saved
  // settings are never overridden; only the out-of-the-box default moved.
  autoFpsTarget : '60',
  maxFrameRate : '60', // cap rendered frames to limit heat and keep mobile GPUs responsive
  // Preserve native-resolution defaults and any explicitly saved settings.
  hdrQuality : '100%',
  spatialUpscalingEnabled : false, // explicit opt-in to a lower HDR render resolution
  // Zoomed-out 2x HDR renders the scene at 2x canvas size below ~0.75 zoom (4x the scene
  // pixels, plus a 2x coverage re-render — the lightning looks sharper but the fill cost
  // quadruples). Off by default: opt in if your GPU can take it.
  zoomSupersampleEnabled : false,
  // Anisotropic filtering (max 4x) along oblique, heavily minified mip-mapped
  // textures (the lightning bolt tiles and the noise texture). Off by default;
  // off falls back to the plain trilinear path. Bounded either way.
  anisotropicFiltering : false,
  bloomQuality : '100%',
  bloomEnabled : true,
  filmicToneMapping : false,
  fxaaEnabled : false,
  temporalAAEnabled : false,
  motionBlurEnabled : false, // opt in; saved user settings are preserved
  // 0–12× multiplier. 1× is the old 100% setting and 3.5× is the old 350%;
  // the shader applies a 2× visual boost to the resulting shutter.
  // The units marker lets old percentage saves migrate without dividing new saves twice.
  motionBlurIntensity : 1.0,
  motionBlurIntensityUnits : 'multiplier',
  superSharpDetail : false,
  fullscreenMode : false,
  cameraShakeEnabled : true,
  showWeatherStations : true,
  showStormLabels : false,
  showTornadoLabels : true,
  sound : true,
  dryLapseRate : 10.0,     // Real: 9.8 degrees / km
  simHeight : 12000,       // meters
  twelveHourClock : false, // only for display.  false = metric
  lengthUnit : 'LENGTH_UNIT_METRIC',
  tempUnit : 'TEMP_UNIT_C',
  speedUnit : 'SPEED_UNIT_KMH',
};

// Artificial lightning variants: what the Artificial Lightning tool queues.
// The slot pass translates the key picked in the in-page option list into the
// numeric selector the slot-manager shader dispatches on. Ground-striking
// variants (positive CG, superbolt, hyperbolt, ordinary CG)
// obey rod capture exactly like natural strikes; the rest keep their formation.
const artificialVariantOptions = {
  'Ordinary Cloud-to-Ground' : 'ordinary_cg',
  'Intra-cloud Flash' : 'intra_cloud',
  'Positive Intra-cloud Flash' : 'positive_ic',
  'Cloud-to-cloud (Negative)' : 'cc_negative',
  'Cloud-to-cloud (Positive)' : 'cc_positive',
  'Positive Cloud-to-Ground' : 'positive_cg',
  'Superbolt' : 'superbolt',
  'Hyperbolt' : 'hyperbolt'
};
const artificialVariantUniforms = {
  ordinary_cg: 0,
  intra_cloud: 1,
  positive_ic: 2,
  cc_negative: 3,
  cc_positive: 4,
  positive_cg: 5,
  superbolt: 6,
  lightning_generator: 8,
  hyperbolt: 12
};

// An opt-in, repeatable demonstration sequence. `at` is a simulation-iteration
// offset from the start button, not a wall-clock timer, so pause and variable FPS
// do not change the order or spacing of the events.
const FIXED_LIGHTNING_SCHEDULE = Object.freeze([
  Object.freeze({at : 30,  x : 0.18, y : 0.82, variant : 'ordinary_cg'}),
  Object.freeze({at : 180, x : 0.72, y : 0.78, variant : 'intra_cloud'}),
  Object.freeze({at : 360, x : 0.45, y : 0.84, variant : 'superbolt'}),
  Object.freeze({at : 600, x : 0.82, y : 0.76, variant : 'hyperbolt'}),
  Object.freeze({at : 900, x : 0.28, y : 0.80, variant : 'positive_cg'}),
  Object.freeze({at : 1200, x : 0.58, y : 0.72, variant : 'cc_negative'})
]);

var horizontalDisplayMult = 3.0; // 3.0 to cover srceen while zoomed out

// The display vertices are view-transformed world meshes, not fullscreen
// quads. When they do not cover the viewport, old framebuffer contents must
// be cleared before drawing. Match dispShader.vert / realDispShader.vert.
function displayMeshCoversViewport(viewX, viewY, zoom, xMult, yMult, simAspect, canvasAspect)
{
  if (!Number.isFinite(viewX) || !Number.isFinite(viewY) || !Number.isFinite(zoom) ||
      !Number.isFinite(xMult) || !Number.isFinite(yMult) || !Number.isFinite(simAspect) ||
      !Number.isFinite(canvasAspect) || zoom <= 0 || simAspect <= 0 || canvasAspect <= 0) return false;
  const left = (viewX - xMult) * zoom;
  const right = (viewX + xMult) * zoom;
  const bottom = (viewY * simAspect - yMult) * zoom * canvasAspect / simAspect;
  const top = (viewY * simAspect + yMult) * zoom * canvasAspect / simAspect;
  // A tiny conservative margin prevents pixel-edge rounding from leaking a stripe.
  return left <= -1.001 && right >= 1.001 && bottom <= -1.001 && top >= 1.001;
}

var guiControls;
var windPushControlsVisibilityUpdater = function() {};
var applySuperSharpDetail = function() {};
var applyAnisotropicFiltering = function() {};

// Vapor Generator production radius: the emitting disc around a placed vent's
// tip, in simulation cells. Twelve CSS pixels measured on the current canvas
// height — small on purpose; the factory chimney-scale source, not an area tool.
const VAPOR_TIP_RADIUS_PX = 12;
function vaporTipRadiusCells()
{
  const displayHeightPx = (typeof getCanvasDisplayHeight === 'function') ? getCanvasDisplayHeight() : window.innerHeight;
  return Math.max(1, Math.round(VAPOR_TIP_RADIUS_PX * (sim_res_y || 300) / Math.max(displayHeightPx || 720, 1)));
}

// Same representative-intensity reach as the rod capture shader; the actual
// strike-dependent radius can differ. Not a real-world safety boundary.
function lightningRodPreviewRadius(isSuper)
{
  const strikingDistance = Math.min(1600, Math.max(600, 500 + 180 * 2.8));
  const height = Math.min(clamp(720 / cellHeight, 8, 70) * cellHeight * (isSuper ? 1.8 : 1), strikingDistance);
  const radius = Math.sqrt(Math.max(0, 2 * strikingDistance * height - height * height));
  return Math.min(0.5, radius * (isSuper ? SUPER_LIGHTNING_ROD_REACH_MULT : 1) / Math.max(sim_height * sim_res_x / sim_res_y, 1));
}

function setBrushCursor(program, cursorType, cursorX, cursorY)
{
  cursorX = guiControls.wrapHorizontally ? mod(cursorX, 1.0) : clamp(cursorX, 0.0, 1.0);
  const cursorRadius = cursorType >= 8.0 ? clamp(240.0 / cellHeight, 4.0, 24.0) : // power line pylon height, in cells
                       cursorType >= 7.0 ? 8.0 : // tornado funnel cloud-base radius, in cells
                       cursorType >= 6.0 ? vaporTipRadiusCells() :
                       cursorType >= 4.0 ? lightningRodPreviewRadius(cursorType >= 5.0) : guiControls.brushSize * 0.5;
  gl.uniform4f(getUniformLoc(program, 'cursor'), cursorX, cursorY, cursorRadius, cursorType);
  gl.uniform1f(getUniformLoc(program, 'wholeWidthBrushWidth'), guiControls.wholeWidthBrushWidth * 0.01);
  gl.uniform1f(getUniformLoc(program, 'windPushWidth'), guiControls.wholeWidthBrushWidth * 0.01);
  gl.uniform1f(getUniformLoc(program, 'windPushDepth'), guiControls.brushSize / sim_res_y);
  gl.uniform1i(getUniformLoc(program, 'cursorWrapHorizontally'), guiControls.wrapHorizontally);
}

var displayVectorField = false;

var displayWeatherStations = true;

var sunIsUp = true;

var airplaneMode = false;

// Lightning-generator rods: a placed device that scans the sky above it for a
// nearby cloud and pulls a single return stroke down into its tip. Reach is in
// meters; the strike itself lasts about half a second on the stretched clock
// the slot manager gives it.
const LIGHTNING_GENERATOR_REACH_M = 1200;

var dropletFollowID = -1;
let dropletFollowReadback = null;
let lastDropletFollowUpdateMs = -Infinity;
let dropletInfoCanvasEl = null, dropletInfoCanvasCtx = null;

// cached #dropletInfoCanvas element + 2d context (the element never remounts)
function getDropletInfoCanvas() {
  if (!dropletInfoCanvasEl)
    dropletInfoCanvasEl = document.getElementById('dropletInfoCanvas');
  return dropletInfoCanvasEl;
}

var minShadowLight = 0.02;

var saveFileName = '';

var guiControlsFromSaveFile = null;
var datGui;

/*
 * Uploaded sky media is deliberately session-local. Object URLs and HTMLVideoElement
 * instances must never be serialised into a .weathersandbox file: a save file cannot
 * recreate a browser's local media resource after the tab has closed.
 */
let backgroundMedia = null;
let backgroundMediaTexture = null;
let backgroundMediaPlaceholderTexture = null;
let backgroundMediaRequest = 0;
let backgroundMediaStatusElement = null;

function setBackgroundMediaStatus(text)
{
  if (backgroundMediaStatusElement)
    backgroundMediaStatusElement.textContent = text;
}

function backgroundMediaKind(file)
{
  const type = String(file && file.type || '').toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  // Some browsers leave File.type empty for local media. The accept attribute is a
  // hint, not validation, so use the filename as a fallback as well.
  const name = String(file && file.name || '');
  if (/\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name)) return 'image';
  if (/\.(mp4|webm|ogv|ogg|m4v|mov)$/i.test(name)) return 'video';
  return null;
}

function deleteBackgroundMediaTexture()
{
  if (backgroundMediaTexture && gl)
    gl.deleteTexture(backgroundMediaTexture);
  backgroundMediaTexture = null;
}

// Texture units are global WebGL state, not per-program state. Unit 11 is also
// used by tornado and lightning passes, so never leave the uploaded media bound
// there after an upload or sky draw. This helper restores both the active unit
// and unit 11's previous texture, including when a callback changes units.
function withBackgroundMediaTextureBinding(texture, callback)
{
  if (!gl || (gl.isContextLost && gl.isContextLost())) return undefined;
  const previousUnit = gl.getParameter(gl.ACTIVE_TEXTURE);
  gl.activeTexture(gl.TEXTURE11);
  const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
  gl.bindTexture(gl.TEXTURE_2D, texture || null);
  try {
    return callback();
  } finally {
    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(gl.TEXTURE_2D, previousTexture);
    gl.activeTexture(previousUnit);
  }
}

function ensureBackgroundMediaTextures()
{
  if (!gl || (gl.isContextLost && gl.isContextLost())) return false;
  return withBackgroundMediaTextureBinding(null, () => {
    if (!backgroundMediaPlaceholderTexture) {
      backgroundMediaPlaceholderTexture = gl.createTexture();
      if (!backgroundMediaPlaceholderTexture) return false;
      gl.bindTexture(gl.TEXTURE_2D, backgroundMediaPlaceholderTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
                    new Uint8Array([0, 0, 0, 255]));
    }
    if (!backgroundMediaTexture) {
      backgroundMediaTexture = gl.createTexture();
      if (!backgroundMediaTexture) return false;
      gl.bindTexture(gl.TEXTURE_2D, backgroundMediaTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
                    new Uint8Array([0, 0, 0, 255]));
    }
    return true;
  });
}

// Upload one current frame. WebGL2's sRGB internal format linearises the source
// before the scene's existing exposure/tonemap/gamma stage, rather than applying
// the display gamma twice to an ordinary RGBA8 upload.
function writeBackgroundMediaTexture(media)
{
  const element = media && media.element;
  if (!element) return false;
  if (media.kind === 'video' && element.readyState < 2) return false;
  const width = media.kind === 'video' ? element.videoWidth : element.naturalWidth;
  const height = media.kind === 'video' ? element.videoHeight : element.naturalHeight;
  if (!width || !height || !ensureBackgroundMediaTextures()) return false;

  return withBackgroundMediaTextureBinding(backgroundMediaTexture, () => {
    const previousFlip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) === true;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
      const internalFormat = gl.SRGB8_ALPHA8 || gl.RGBA8 || gl.RGBA;
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, gl.RGBA, gl.UNSIGNED_BYTE, element);
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, previousFlip);
    }
    media.width = width;
    media.height = height;
    media.ready = true;
    media.lastUploadedTime = media.kind === 'video' ? element.currentTime : 0;
    return true;
  });
}

function updateBackgroundMediaTexture()
{
  const media = backgroundMedia;
  if (!media || !media.ready || media.kind !== 'video' || !media.element) return;
  const video = media.element;
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
  // A video can advance between rendered frames. Upload only a new frame, and
  // never re-upload a paused/seek-stationary video every animation frame.
  if (media.lastUploadedTime === video.currentTime) return;
  try {
    writeBackgroundMediaTexture(media);
  } catch (error) {
    failBackgroundMedia(media, backgroundMediaRequest, 'The video frame could not be uploaded; procedural sky restored.');
  }
}

function clearBackgroundMedia()
{
  backgroundMediaRequest++;
  const media = backgroundMedia;
  backgroundMedia = null;
  if (media) {
    if (media.kind === 'video' && media.element) {
      media.element.pause();
      media.element.removeAttribute('src');
      if (typeof media.element.load === 'function') media.element.load();
    }
    if (media.url && typeof URL !== 'undefined' && URL.revokeObjectURL)
      URL.revokeObjectURL(media.url);
  }
  deleteBackgroundMediaTexture();
  setBackgroundMediaStatus('Procedural sky');
}

function failBackgroundMedia(media, request, message)
{
  if (request !== backgroundMediaRequest || backgroundMedia !== media) return;
  clearBackgroundMedia();
  setBackgroundMediaStatus(message);
}

function chooseBackgroundMedia()
{
  let input = document.getElementById('backgroundMediaInput');
  if (!input) {
    input = document.createElement('input');
    input.id = 'backgroundMediaInput';
    input.type = 'file';
    input.accept = 'image/*,video/*';
    input.multiple = false; // one active sky, never an implicit playlist
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (file) loadBackgroundMediaFile(file);
    });
    document.body.appendChild(input);
  }
  input.click();
}

function loadBackgroundMediaFile(file)
{
  const kind = backgroundMediaKind(file);
  if (!kind) {
    setBackgroundMediaStatus('Please choose an image or video file.');
    return;
  }

  // Replacing the selection cancels any older asynchronous decode and releases
  // its object URL. Only the newest request may write the texture or status.
  clearBackgroundMedia();
  const request = backgroundMediaRequest;
  let url;
  try {
    url = URL.createObjectURL(file);
  } catch (error) {
    setBackgroundMediaStatus('This media file could not be opened.');
    return;
  }
  const name = file.name || 'Uploaded media';
  const media = {name, kind, url, element : null, ready : false, width : 1, height : 1, lastUploadedTime : -1};
  backgroundMedia = media;
  setBackgroundMediaStatus('Loading ' + name + '…');

  if (kind === 'image') {
    const image = new Image();
    media.element = image;
    image.onload = () => {
      if (request !== backgroundMediaRequest || backgroundMedia !== media) return;
      try {
        if (!writeBackgroundMediaTexture(media))
          throw new Error('The image has no usable dimensions.');
        URL.revokeObjectURL(url);
        media.url = null;
        media.element = null; // the decoded image is no longer needed after upload
        setBackgroundMediaStatus(name + ' · image · contained');
      } catch (error) {
        failBackgroundMedia(media, request, 'The image could not be loaded; procedural sky restored.');
      }
    };
    image.onerror = () => failBackgroundMedia(media, request, 'The image could not be loaded; procedural sky restored.');
    image.src = url;
    return;
  }

  const video = document.createElement('video');
  media.element = video;
  // Muted is set both as a property and as the default for subsequent loads.
  // playsInline prevents a phone from opening a separate native video player.
  video.muted = true;
  video.defaultMuted = true;
  video.volume = 0;
  video.playsInline = true;
  video.autoplay = true;
  video.loop = true; // one continuous sky, not a playlist
  video.preload = 'auto';
  let playbackStarted = false;
  const ready = () => {
    if (request !== backgroundMediaRequest || backgroundMedia !== media) return;
    try {
      if (!media.ready && !writeBackgroundMediaTexture(media)) return;
      setBackgroundMediaStatus(name + ' · video · muted');
      if (!playbackStarted) {
        playbackStarted = true;
        const playback = video.play();
        if (playback && playback.catch)
          playback.catch(() => {
            if (request === backgroundMediaRequest && backgroundMedia === media)
              setBackgroundMediaStatus(name + ' · video ready · muted (playback blocked)');
          });
      }
    } catch (error) {
      failBackgroundMedia(media, request, 'The video could not be loaded; procedural sky restored.');
    }
  };
  video.addEventListener('loadeddata', ready);
  video.addEventListener('canplay', ready);
  video.onerror = () => failBackgroundMedia(media, request, 'The video could not be loaded; procedural sky restored.');
  video.src = url;
  // Start from the upload gesture as well as loadeddata; muted autoplay is
  // permitted by current browsers, and the first frame remains usable if not.
  ready();
}

var sim_res_x;
var sim_res_y;
var sim_aspect; //  = sim_res_x / sim_res_y
var sim_height = 12000;

var cellHeight = 12000. / 300.; // guiControls.simHeight / sim_res_y;  // in meters // cell width is the same

var frameNum = 0;
var nextRenderFrameAt = 0;
// Consecutive-frame exception counter for the draw loop; see draw().
let drawFrameErrorStreak = 0;
// Contrast is cosmetic: read the finished frame through a fenced pack buffer
// rather than making the CPU wait for every preceding GPU draw. Each clock or
// station retains its previous colour while its own sample is in flight.
const sceneContrastStates = new WeakMap();
// Set only for opt-in diagnostics; contrast sampling remains unchanged.
let sceneContrastProfiler = null;
function disposeSceneContrast(owner)
{
  const state = sceneContrastStates.get(owner);
  if (!state) return;
  if (state.sync) state.gl.deleteSync(state.sync);
  if (state.buffer) state.gl.deleteBuffer(state.buffer);
  sceneContrastStates.delete(owner);
}
function getSceneContrastTextColor(screenX, screenY, owner)
{
  if (!gl || !canvas || gl.isContextLost() || canvas.width < 1 || canvas.height < 1)
    return '#ffffff';
  let state = sceneContrastStates.get(owner);
  if (!state || state.gl !== gl) {
    state = {gl, buffer: null, sync: null, size: 0, allocatedSize: 0, color: '#ffffff', lastRequest: -Infinity, disabled: false};
    sceneContrastStates.set(owner, state);
  }
  if (state.sync) {
    sceneContrastProfiler?.cpuBegin('contrast fence poll');
    const status = gl.clientWaitSync(state.sync, 0, 0);
    sceneContrastProfiler?.cpuEnd('contrast fence poll');
    if (status === gl.WAIT_FAILED) {
      gl.deleteSync(state.sync);
      state.sync = null;
      state.disabled = true; // retain the last colour instead of stalling the GPU
    } else if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
      gl.deleteSync(state.sync);
      state.sync = null;
      const values = new Uint8Array(state.size * state.size * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, state.buffer);
      sceneContrastProfiler?.cpuBegin('contrast buffer download');
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, values);
      sceneContrastProfiler?.cpuEnd('contrast buffer download');
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      let luminanceSum = 0;
      for (let i = 0; i < values.length; i += 4) {
        const r = values[i] / 255, g = values[i + 1] / 255, b = values[i + 2] / 255;
        const linearR = r <= 0.04045 ? r / 12.92 : Math.pow((r + 0.055) / 1.055, 2.4);
        const linearG = g <= 0.04045 ? g / 12.92 : Math.pow((g + 0.055) / 1.055, 2.4);
        const linearB = b <= 0.04045 ? b / 12.92 : Math.pow((b + 0.055) / 1.055, 2.4);
        luminanceSum += 0.2126 * linearR + 0.7152 * linearG + 0.0722 * linearB;
      }
      state.color = luminanceSum / (state.size * state.size) > 0.43 ? '#111820' : '#ffffff';
    }
  }
  if (state.disabled || state.sync || performance.now() - state.lastRequest < 1000)
    return state.color;
  // DOM geometry is needed only when issuing a new sample, not while polling.
  sceneContrastProfiler?.cpuBegin('contrast layout');
  if (typeof screenX === 'function') {
    const position = screenX();
    screenX = position.x;
    screenY = position.y;
  }
  const bounds = canvas.getBoundingClientRect();
  sceneContrastProfiler?.cpuEnd('contrast layout');
  if (bounds.width <= 0 || bounds.height <= 0) return state.color;
  const centerX = Math.floor((screenX - bounds.left) * canvas.width / bounds.width);
  const centerY = Math.floor((screenY - bounds.top) * canvas.height / bounds.height);
  const size = Math.min(9, canvas.width, canvas.height);
  const x = clamp(centerX - Math.floor(size / 2), 0, canvas.width - size);
  const y = clamp(canvas.height - centerY - Math.floor(size / 2) - 1, 0, canvas.height - size);
  if (!state.buffer) state.buffer = gl.createBuffer();
  if (!state.buffer) { state.disabled = true; return state.color; }
  // Allocate the pack buffer once and re-specify it only if the sample size
  // ever changes: calling bufferData every sample orphaned the storage and
  // made the driver discard the readback shadow copy it built for us.
  const packBytes = size * size * 4;
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, state.buffer);
  if (state.allocatedSize !== packBytes) {
    gl.bufferData(gl.PIXEL_PACK_BUFFER, packBytes, gl.STREAM_READ);
    state.allocatedSize = packBytes;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readBuffer(gl.BACK);
  sceneContrastProfiler?.cpuBegin('contrast read enqueue');
  gl.readPixels(x, y, size, size, gl.RGBA, gl.UNSIGNED_BYTE, 0);
  sceneContrastProfiler?.cpuEnd('contrast read enqueue');
  state.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  state.size = size;
  state.lastRequest = performance.now();
  if (!state.sync) state.disabled = true;
  // A later frame submits work normally; never force a flush or wait here.
  return state.color;
}
var lastFrameNum = 0;

var iterNum = 0;
var pauseController = null;
const depositionMassToWaterMm = 0.1; // Matches the shader calibration; particle mass has no kg unit.
// Fixed-point precipitation targets are chosen at startup from what the
// current device actually accepts as an MRT attachment. RGBA16_SNORM is not
// color-renderable on some Mali/PowerVR/Apple drivers (field report: the
// precipitation framebuffer was rejected at startup), so the three tiers are
// probed with a 1x1 framebuffer before any real allocation happens; if none
// are available the startup error path reports it instead of drawing nothing.
// SNORM tiers encode with the same expression: stored = value / scale,
// accumulated with ONE+ONE blending, decoded with value = stored * scale.
// RGBA8_UNORM (the last-resort tier for drivers that reject both SNORM
// formats) has no sign and cannot add negatives, so its fragment stage splits
// every signed channel into a non-negative half (heat+/heat-, vapor+/vapor-)
// that ONE+ONE blending round-trips exactly, and mass rides in the deposition
// target's A channel. There is deliberately NO encode bias anywhere: a bias
// would be added once per splat by the additive blend and could never be
// subtracted back out. See TODO.md (round 5) and README.md.
const precipitationFixedTiers = [
  { internalFormat : 'RGBA16_SNORM', type : 'SHORT', arrayType : 'Int16Array', denominator : 32767.0,
    channelScales : [64.0, 64.0, 64.0, 64.0], depositionScale : 64.0, splatSize : 4 },
  // 8-bit last resorts. Per-channel scales chosen so each atom survives the
  // 127/255-step quantization: smallest active droplet (~0.04 mass, 1 px
  // splat) stays above half a mass step, and the 1 px splat is also the
  // cheapest coverage on the weakest GPUs. Deposition resolution is
  // depositionScale/denominator per step; saturation bounds are documented
  // in TODO/README.
  { internalFormat : 'RGBA8_SNORM', type : 'BYTE', arrayType : 'Int8Array', denominator : 127.0,
    channelScales : [8.0, 2.0, 4.0, 4.0], depositionScale : 12.0, splatSize : 1 },
  // unormSigned: RGBA8_UNORM has no sign and additive blending cannot add
  // negatives, so the fragment stage splits the signed feedback channels into
  // non-negative halves — heat+/heat- in attachment 0 R/G, vapor+/vapor- in
  // attachment 0 B/A — and additive blending round-trips the signed sum
  // exactly: heat = (plus - minus) * scale. Mass is non-negative and rides in
  // the deposition target's A channel (massScale). Lightning strike mailbox
  // splats keep the scale-only encoding of every other tier (all four strike
  // channels are non-negative), so the slot manager decode is unchanged.
  { internalFormat : 'RGBA8_UNORM', type : 'UNSIGNED_BYTE', arrayType : 'Uint8Array', denominator : 255.0,
    channelScales : [2.0, 2.0, 4.0, 4.0], depositionScale : 12.0, splatSize : 1,
    unormSigned : true, massScale : 8.0 }
];

// Probe the exact configuration the precipitation framebuffer will use —
// the same three same-format attachments and the same drawBuffers call,
// at 1x1 — so a probe pass predicts the real framebuffer instead of just
// single-attachment renderability (drivers can differ between the two).
function probeFixedPointTarget(gl, internalFormat, type)
{
  const framebuffer = gl.createFramebuffer();
  const textures = [];
  for (let attachment = 0; attachment < 3; attachment++) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 1, 1, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    textures.push(texture);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  for (let attachment = 0; attachment < 3; attachment++)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + attachment, gl.TEXTURE_2D, textures[attachment], 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(framebuffer);
  for (const texture of textures)
    gl.deleteTexture(texture);
  return complete;
}
const rainGaugeBucketCapacityMm = 0.2;
const rainGaugeRateWindowMinutes = 10;
const rainGaugeMeasurableIntervalMm = 0.01;
const stationCloudCoverRadiusCells = 10;

function readRgbaChannel(data, pixelOffset, channel)
{
  return pixelOffset < 0 ? 0 : data[pixelOffset + channel];
}

// Decode the unsigned positive half of a fixed-point accumulation target.
// The fixed-point precipitation fallback stores deposition divided by the
// tier's scale; the station gauges need raw model units back.
function decodeFixedPrecipitationAccumulation(data, width, height, depositionScale, denominator)
{
  if (!(data instanceof Int16Array) && !(data instanceof Int8Array) && !(data instanceof Uint8Array))
    return data;
  const decoded = new Float32Array(width * height);
  const scale = depositionScale / denominator;
  for (let i = 0; i < decoded.length; i++)
    decoded[i] = Math.max(0.0, data[i * 4]) * scale;
  return decoded;
}

// Opt-in, asynchronous GPU timing. One non-overlapping query at a time,
// sampled sparsely; never wait for the GPU or change rendering settings.
function createGpuPerformanceProfiler(gl, enabled, focus)
{
  const names = ['velocity', 'curl', 'vorticity', 'boundary', 'advection', 'pressure', 'lighting',
                 'precipitation', 'lightning slots', 'lightning render state', 'ambient blur', 'sky', 'scene', 'bloom',
                 'post', 'precipitation display'];
  const ext = enabled && gl.getExtension('EXT_disjoint_timer_query_webgl2');
  // 'frame' is the whole draw call's GPU span and 'simulation batch' wraps the sim passes.
  // A per-stage breakdown can only be judged against a total: without one, work that no
  // timer covers (presentation, blits, passes added later) is invisible, and the stages
  // look like they add up when they do not.
  const resultNames = [...names, 'simulation batch', 'frame'];
  const scheduledNames = focus === 'simulation' ? ['simulation batch'] : (focus && names.includes(focus) ? [focus] : names);
  let next = 0, selected = null, active = null, pending = null, timerQuery = null, cpuStart = 0, previousFrameStart = null;
  let disjointSamples = 0;
  const results = Object.fromEntries(resultNames.map(name => [name, []]));
  const strikeResults = Object.fromEntries(resultNames.map(name => [name, []]));
  const strikeCpuFrames = [];
  const strikeFrameIntervals = [];
  let currentStrikeFrame = false, currentStrikeIntervalRecorded = false, selectedStrike = false;
  // A selection whose begin() never arrived (the pass was skipped that frame: bloom off,
  // simulation paused, droplets hidden) shows up as a null stage in the report. Counting
  // them apart from measured samples says whether a null means "not submitted" or
  // "the profiler never saw it", which are different bugs.
  const missedSamples = {};
  const cpuFrames = [];
  const frameIntervals = [];
  const cpuSections = {};
  const cpuStarts = {};
  const append = (array, value) => { array.push(value); if (array.length > 60) array.shift(); };
  // How often the loop actually missed, not only how bad the worst frame was:
  // a median of 18 ms with forty 40-ms frames is a different problem from a
  // steady 18 ms with one 40-ms frame, and the old report could not tell them
  // apart. Counted against the window's own median so it survives any refresh
  // rate (60, 90, 120 Hz, or a display that is itself the bottleneck).
  function frameDropSummary(intervals) {
    if (intervals.length < 4) return null;
    const sorted = [...intervals].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)];
    if (!(medianMs > 0)) return null;
    let over2x = 0, over3x = 0;
    for (const ms of intervals) {
      if (ms > medianMs * 2) over2x++;
      if (ms > medianMs * 3) over3x++;
    }
    return {frames: intervals.length, medianMs, over2xMedian: over2x, over3xMedian: over3x,
            worstMs: sorted[sorted.length - 1]};
  }
  function poll() {
    if (!pending || !gl.getQueryParameter(pending.query, gl.QUERY_RESULT_AVAILABLE)) return;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
    const ms = gl.getQueryParameter(pending.query, gl.QUERY_RESULT) / 1e6;
    if (!disjoint && Number.isFinite(ms)) {
      append(results[pending.name], ms);
      if (pending.strike)
        append(strikeResults[pending.name], ms);
    } else if (disjoint) disjointSamples++;
    // The result is consumed; retain the query object and reuse it for the next
    // sparse sample instead of creating/deleting driver objects every 4 frames.
    pending = null;
  }
  return {
    frame(frame, strikeActive = false) {
      if (!enabled) return;
      currentStrikeFrame = !!strikeActive;
      currentStrikeIntervalRecorded = false;
      cpuStart = performance.now();
      if (previousFrameStart !== null) {
        const interval = cpuStart - previousFrameStart;
        append(frameIntervals, interval);
        if (currentStrikeFrame) {
          append(strikeFrameIntervals, interval);
          currentStrikeIntervalRecorded = true;
        }
      }
      previousFrameStart = cpuStart;
      if (ext) poll();
      // A selection that never reached begin() would be lost silently; charge it to the
      // stage so the report can show "selected but never submitted".
      if (selected && !active && !pending)
        missedSamples[selected] = (missedSamples[selected] || 0) + 1;
      // Rotate even when a stage is absent (paused simulation, disabled bloom).
      // At low FPS a 30-frame interval can take minutes to cover all stages.
      //
      // The whole-frame span takes the frames the stage rotation does not use, so the
      // per-stage cadence is unchanged and the total is still sampled as often as any
      // one stage. It matters because a 67 ms frame whose fifteen stages only account
      // for 25 ms is a question about the total, not about one more stage.
      selected = null;
      selectedStrike = false;
      if (ext && !pending) {
        if (currentStrikeFrame) {
          // During a strike, use the four-frame cycle for the whole draw, the scene's
          // six-slot lightning shader/MRT writes (twice), and bloom on an even frame when
          // the pyramid actually runs. Idle frames keep their original full stage rotation.
          const strikePhase = frame % 4;
          selected = strikePhase === 0 ? 'frame'
                   : strikePhase === 2 ? 'bloom' : 'scene';
          selectedStrike = true;
        } else if (frame % 4 === 2)
          selected = 'frame';
        else if (frame % 4 === 0)
          selected = scheduledNames[next++ % scheduledNames.length];
      }
    },
    markStrikeFrame() {
      if (!enabled) return;
      currentStrikeFrame = true;
      if (!currentStrikeIntervalRecorded && previousFrameStart !== null) {
        append(strikeFrameIntervals, cpuStart - previousFrameStart);
        currentStrikeIntervalRecorded = true;
      }
      if (active)
        active.strike = true;
    },
    begin(name) {
      if (name !== selected || active || pending) return;
      const query = timerQuery || (timerQuery = gl.createQuery());
      if (!query) { selected = null; return; }
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      active = {query, name, strike : currentStrikeFrame || selectedStrike};
      selected = null;
      selectedStrike = false;
    },
    end(name) {
      if (!active || active.name !== name) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending = active;
      active = null;
    },
    cpuBegin(name) { if (enabled) cpuStarts[name] = performance.now(); },
    cpuEnd(name) {
      if (!enabled || cpuStarts[name] === undefined) return;
      if (!cpuSections[name]) cpuSections[name] = [];
      append(cpuSections[name], performance.now() - cpuStarts[name]);
      delete cpuStarts[name];
    },
    finish() {
      if (!enabled) return;
      if (active) this.end(active.name);
      const elapsed = performance.now() - cpuStart;
      append(cpuFrames, elapsed);
      if (currentStrikeFrame)
        append(strikeCpuFrames, elapsed);
    },
    report() {
      const summarize = samples => {
        if (!samples.length) return null;
        const sorted = [...samples].sort((a, b) => a - b);
        return {samples: sorted.length, medianMs: sorted[Math.floor(sorted.length / 2)], maxMs: sorted[sorted.length - 1]};
      };
      const gpu = Object.fromEntries(resultNames.map(name => [name, summarize(results[name])]));
      // The two sums a reader needs and should not have to do by hand. `stageSum` is the
      // medians of the individual stages added up - approximate, because each median comes
      // from a different frame - and `unaccounted` is what is left of the frame after it.
      // A large `unaccounted` is the signal that an untimed pass, a driver stall or
      // presentation is carrying the frame, not the physics.
      let stageSum = 0, stageCount = 0;
      for (const name of names) {
        const stage = gpu[name];
        if (stage) { stageSum += stage.medianMs; stageCount++; }
      }
      const frameMs = gpu.frame ? gpu.frame.medianMs : null;
      const strikeGpu = Object.fromEntries(resultNames.map(name => [name, summarize(strikeResults[name])]));
      const budget = frameMs === null && !stageCount ? null : {
        gpuFrameMs : frameMs === null ? null : Math.round(frameMs * 100) / 100,
        stageSumMs : Math.round(stageSum * 100) / 100,
        stagesMeasured : stageCount,
        unaccountedMs : frameMs === null ? null : Math.round((frameMs - stageSum) * 100) / 100
      };
      return {gpuTimerSupported: !!ext, gpuDisjointSamples: disjointSamples,
              frameInterval: summarize(frameIntervals), frameDrops: frameDropSummary(frameIntervals),
              cpuFrame: summarize(cpuFrames),
              cpuSections: Object.fromEntries(Object.entries(cpuSections).map(([name, samples]) => [name, summarize(samples)])),
              gpu, gpuBudget: budget,
              gpuStrike: {frames : strikeCpuFrames.length,
                          frameInterval : summarize(strikeFrameIntervals),
                          cpuFrame : summarize(strikeCpuFrames),
                          gpu : strikeGpu},
              gpuMissed: Object.keys(missedSamples).length ? {...missedSamples} : null};
    }
  };
}

/*
 * A GPU frame is not only its shaders. Every draw call, every framebuffer bind and every
 * program switch is driver work, and on the tile-based GPUs phones have, each render-target
 * switch also stores the tiles and reloads them for the next target. None of that shows up
 * in a per-pass timer, which is why a report can read 25 ms of timed stages inside a 67 ms
 * frame and not be able to say whether the missing 42 ms is presentation, a driver stall or
 * simply fifty framebuffer switches.
 *
 * Counting the commands makes that comparison possible for almost nothing: seven wrappers,
 * fixed arity (no per-call array allocation), and only while profiling is switched on with
 * ?gpuProfile=1. The counts are per rendered frame, averaged over the session.
 */
function createGpuCommandCounters(gl)
{
  const counters = {draws : 0, fboBinds : 0, fboSwitches : 0, programSwitches : 0,
                    textureBinds : 0, readPixels : 0, bufferDownloads : 0};
  const totals = {...counters};
  let frames = 0;
  let lastFramebuffer = null, lastProgram = null;

  const drawArrays = gl.drawArrays;
  if (drawArrays) gl.drawArrays = function (mode, first, count) {
    counters.draws++;
    return drawArrays.call(gl, mode, first, count);
  };
  const drawElements = gl.drawElements;
  if (drawElements) gl.drawElements = function (mode, count, type, offset) {
    counters.draws++;
    return drawElements.call(gl, mode, count, type, offset);
  };
  const bindFramebuffer = gl.bindFramebuffer;
  if (bindFramebuffer) gl.bindFramebuffer = function (target, framebuffer) {
    counters.fboBinds++;
    const bound = framebuffer || null;
    if (bound !== lastFramebuffer) { counters.fboSwitches++; lastFramebuffer = bound; }
    return bindFramebuffer.call(gl, target, framebuffer);
  };
  const useProgram = gl.useProgram;
  if (useProgram) gl.useProgram = function (program) {
    const bound = program || null;
    if (bound !== lastProgram) { counters.programSwitches++; lastProgram = bound; }
    return useProgram.call(gl, program);
  };
  const bindTexture = gl.bindTexture;
  if (bindTexture) gl.bindTexture = function (target, texture) {
    counters.textureBinds++;
    return bindTexture.call(gl, target, texture);
  };
  const readPixels = gl.readPixels;
  if (readPixels) gl.readPixels = function (x, y, width, height, format, type, pixels) {
    counters.readPixels++;
    return readPixels.call(gl, x, y, width, height, format, type, pixels);
  };
  const getBufferSubData = gl.getBufferSubData;
  if (getBufferSubData) gl.getBufferSubData = function (target, offset, destination, dstOffset, length) {
    counters.bufferDownloads++;
    return getBufferSubData.call(gl, target, offset, destination, dstOffset, length);
  };

  return {
    // Discard shader/program/FBO setup commands from before the first rendered frame.
    beginFrame() {
      for (const key in counters)
        counters[key] = 0;
    },
    // Called once per rendered frame, in the same place gpuProfiler.finish() runs.
    frame() {
      frames++;
      for (const key in counters)
        totals[key] += counters[key];
    },
    report() {
      const perFrame = {};
      for (const key in totals)
        perFrame[key] = frames ? Math.round(totals[key] / frames * 10) / 10 : null;
      return {frames, perFrame, total : {...totals}};
    }
  };
}

// global framebuffers for measurements
var frameBuff_0;
var wallFrameBuff; // most recent wall state (advection output)
var lightFrameBuff_0;
var precipitationFeedbackFrameBuff;

var dryLapse;


const timePerIteration = 0.00008; // in hours (0.00008 = 0.288 sec, at 40m cell size that means the speed of light & sound = 138.88 m/s = 500 km/h)

var NUM_DROPLETS;
const NUM_DROPLETS_DEVIDER = 25; // 25

// The initial-temperature / real-world sounding texture is bound once and read by
// the setup, advection, velocity and boundary passes for the life of the
// simulation. It needs a unit that no other pass ever binds: the realistic scene
// pass binds its own textures to units 0-15 (unit 15 held baseTexture_1 there,
// so advection read the fluid state as the temperature profile and its draw into
// frameBuff_1 became a feedback loop that WebGL silently dropped). WebGL2
// guarantees at least 32 combined units.
const SOUNDING_TEXTURE_UNIT = 16;

let hdrFBO;
let lightningIlluminationFBO = null;
let lightningIlluminationProgram = null;
let lightningIlluminationFailedSize = '';
const LIGHTNING_ILLUMINATION_SCALE = 0.5;
let temporalHistoryTexture;
let temporalHistoryValid = false;
let motionBlurHistoryValid = false;
let motionBlurPreviousView = null;
let temporalPreviousView = null;
let temporalPreviousDisplayMode = null;
let capeColumnFBO;

let bloomFBOs = [];

let ambientLightFBOs = [];
let emittedLightFBO;
let ambientLightDirty = true;
let hdrRenderScale = 1.0;
let bloomRenderScale = 1.0;
// The scale the bloom pyramid is actually built at this session: the smaller of the user's
// Bloom Quality and the HDR render scale in use. See createBloomFBOs().
let bloomBaseScale = 1.0;
// Single source of truth for the HDR/bloom quality scales; the FBO creation
// code needs it too when it degrades gracefully on small GPUs.
const RENDER_QUALITY_SCALES = {'25%': 0.25, '35%': 0.35, '50%': 0.5, '60%': 0.6, '75%': 0.75, '85%': 0.85, '100%': 1.0, '150%': 1.5, '200%': 2.0};
const uniformLocationCache = new WeakMap();
function getUniformLoc(program, name)
{
  let programMap = uniformLocationCache.get(program);
  if (!programMap) {
    programMap = new Map();
    uniformLocationCache.set(program, programMap);
  }
  const cached = programMap.get(name);
  // WebGL locations are objects or null, never undefined. The second check
  // preserves caching even for a stub/driver that returns undefined.
  if (cached !== undefined || programMap.has(name))
    return cached;
  const loc = gl.getUniformLocation(program, name);
  programMap.set(name, loc);
  return loc;
}


function clamp(num, min, max) { return Math.min(Math.max(num, min), max); }

// Cached display rect for the canvas. getBoundingClientRect() forces a
// synchronous layout flush, and the frame loop used to call it (through
// getCanvasDisplayWidth/Height) a dozen times per frame — every weather
// station redraw, every screenToSim/simToScreen, every diagnostic overlay.
// The canvas is a fixed full-viewport layer, so its rect only changes when
// the window resizes; invalidate on resize/scroll/fullscreen instead.
var canvasDisplayRectCache = null;
function invalidateCanvasDisplayRectCache()
{
  canvasDisplayRectCache = null;
}
function getCanvasDisplayRect()
{
  if (canvas) {
    if (canvasDisplayRectCache)
      return canvasDisplayRectCache;
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      canvasDisplayRectCache = rect;
      return rect;
    }
    if (canvas.clientWidth > 0 && canvas.clientHeight > 0) {
      canvasDisplayRectCache = { width : canvas.clientWidth, height : canvas.clientHeight,
                                 left : 0, top : 0, right : canvas.clientWidth, bottom : canvas.clientHeight };
      return canvasDisplayRectCache;
    }
  }
  return {
    width : Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1),
    height : Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1),
    left : 0,
    top : 0,
    right : Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1),
    bottom : Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1)
  };
}

function getCanvasDisplayWidth()
{
  return Math.max(1, getCanvasDisplayRect().width);
}

function getCanvasDisplayHeight()
{
  return Math.max(1, getCanvasDisplayRect().height);
}

function getRenderPixelRatio()
{
  return guiControls && guiControls.superSharpDetail ? 2 : 1;
}

function screenToSimX(screenX)
{
  const displayWidth = getCanvasDisplayWidth();
  let leftEdge = displayWidth / 2.0 - (displayWidth * cam.curZoom) / 2.0;
  let rightEdge = displayWidth / 2.0 + (displayWidth * cam.curZoom) / 2.0;
  return map_range(screenX, leftEdge, rightEdge, 0.0, 1.0) - cam.curXpos / 2.0;
}

function screenToSimY(screenY)
{
  const displayWidth = getCanvasDisplayWidth();
  const displayHeight = getCanvasDisplayHeight();
  let topEdge = displayHeight / 2.0 - ((displayWidth / sim_aspect) * cam.curZoom) / 2.0;
  let bottemEdge = displayHeight / 2.0 + ((displayWidth / sim_aspect) * cam.curZoom) / 2.0;
  return map_range(screenY, bottemEdge, topEdge, 0.0, 1.0) - (cam.curYpos / 2.0) * sim_aspect;
}

function simToScreenX(simX)
{
  simX += 0.5;
  simX /= sim_res_x;
  const displayWidth = getCanvasDisplayWidth();
  let leftEdge = displayWidth / 2.0 - (displayWidth * cam.curZoom) / 2.0;
  let rightEdge = displayWidth / 2.0 + (displayWidth * cam.curZoom) / 2.0;
  return map_range(simX + cam.curXpos / 2.0, 0.0, 1.0, leftEdge, rightEdge);
}

function simToScreenY(simY)
{
  simY += 0.5; // center in cell
  simY /= sim_res_y;
  const displayWidth = getCanvasDisplayWidth();
  const displayHeight = getCanvasDisplayHeight();
  let topEdge = displayHeight / 2.0 - ((displayWidth / sim_aspect) * cam.curZoom) / 2.0;
  let bottemEdge = displayHeight / 2.0 + ((displayWidth / sim_aspect) * cam.curZoom) / 2.0;
  return map_range(simY + (cam.curYpos / 2.0) * sim_aspect, 0.0, 1.0, bottemEdge, topEdge);
}

function download(filename, data)
{
  var url = URL.createObjectURL(data);
  const element = document.createElement('a');
  element.setAttribute('href', url);
  element.setAttribute('download', filename);
  element.style.display = 'none';
  document.body.appendChild(element);
  try {
    element.click();
  } finally {
    element.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

// Universal Functions

function mod(a, b)
{
  // proper modulo to handle negative numbers
  return ((a % b) + b) % b;
}

function map_range(value, low1, high1, low2, high2) { return low2 + ((high2 - low2) * (value - low1)) / (high1 - low1); }

function map_range_C(value, low1, high1, low2, high2) { return clamp(low2 + ((high2 - low2) * (value - low1)) / (high1 - low1), Math.min(low2, high2), Math.max(low2, high2)); }

// Temperature Functions

function CtoK(C) { return C + 273.15; }

function KtoC(K) { return K - 273.15; }

function CtoF(C) { return C * 1.8 + 32.0; }


function dT_saturated(dTdry, dTl)
{
  // dTl = temperature difference because of latent heat
  // if (dTl == 0.0)
  //   return dTdry;
  //  else {
  var multiplier = dTdry / (dTdry - dTl);
  return dTdry * multiplier;
  // }
}

const IR_constant = 5.670374419; // ×10−8

function IR_emitted(T)
{
  return Math.pow(T * 0.01, 4) * IR_constant; // Stefan–Boltzmann law
}

function IR_temp(IR)
{
  // inversed Stefan–Boltzmann law
  return Math.pow(IR / IR_constant, 1.0 / 4.0) * 100.0;
}

////////////// Water Functions ///////////////
const wf_devider = 250.0;
const wf_pow = 17.0;

function maxWater(Td)
{
  return Math.pow(Td / wf_devider,
                  wf_pow); // w = ((Td)/(250))^(18) // Td in Kelvin, w in grams per m^3
}

function dewpoint(W)
{
  //  if (W < 0.00001) // can't remember why this was here...
  //    return 0.0;
  //  else
  return wf_devider * Math.pow(W, 1.0 / wf_pow);
}

function relativeHumd(T, W) { return (W / maxWater(T)) * 100.0; }

// Print funtions:

function convertTempToSelectedUnit(tempC)
{
  switch (guiControls.tempUnit) {
  case 'TEMP_UNIT_C':
    return tempC;
  case 'TEMP_UNIT_F':
    return CtoF(tempC);
  case 'TEMP_UNIT_K':
    return (tempC + 273.15);
  }
}

function printTemp(tempC)
{
  let tempStr = convertTempToSelectedUnit(tempC).toFixed(1);
  switch (guiControls.tempUnit) {
  case 'TEMP_UNIT_C':
    return tempStr + '°C';
  case 'TEMP_UNIT_F':
    return tempStr + '°F';
  case 'TEMP_UNIT_K':
    return tempStr + ' K';
  }
}

function mmToIn(mm) { return mm * 0.393701; }

function msToKnots(ms) { return ms * 1.94384; };

function msToMPH(ms) { return ms * 2.23694; };

function knotsToMs(kt) { return kt * 0.514444; };

function printSnowHeight(snowHeight_cm)
{
  if (guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL') {
    return mmToIn(snowHeight_cm).toFixed(1) + '"'; // inches
  } else
    return snowHeight_cm.toFixed(1) + ' cm';
}

function printSoilMoisture(soilMoisture_mm)
{
  if (guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL') {
    return mmToIn(soilMoisture_mm).toFixed(1) + '"'; // inches
  } else
    return soilMoisture_mm.toFixed(1) + ' mm';
}


function printDistance(m)
{
  if (guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL') {
    let miles = m * kmToMil / 1000;
    let ft = m * mToFt;
    return miles < 1.0 ? ft.toFixed(0) + ' ft' : miles.toFixed(1) + ' miles';
  } else {
    let km = m / 1000;
    return m < 1000 ? m.toFixed(0) + ' m' : km.toFixed(1) + ' km';
  }
}

function printAltitude(meters)
{
  if (guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL') {
    let feet = meters * mToFt;
    return feet.toFixed() + ' ft';
  } else
    return meters.toFixed() + ' m';
}

function convertVelocityToSelectedUnit(ms)
{
  switch (guiControls.speedUnit) {
  case 'SPEED_UNIT_KMH':
    return ms * 3.6;
  case 'SPEED_UNIT_MS':
    return ms;
  case 'SPEED_UNIT_MPH':
    return msToMPH(ms);
  case 'SPEED_UNIT_KT':
    return msToKnots(ms);
  }
}

function printVelocity(ms)
{
  let velStr = convertVelocityToSelectedUnit(ms).toFixed();
  switch (guiControls.speedUnit) {
  case 'SPEED_UNIT_KMH':
    return velStr + ' km/h';
  case 'SPEED_UNIT_MS':
    return velStr + ' m/s';
  case 'SPEED_UNIT_MPH':
    return velStr + ' MPH';
  case 'SPEED_UNIT_KT':
    return velStr + ' kt';
  }
}

function printVerticalVelocity(ms)
{
  let veloStr = ms >= 0. ? '+' : '';
  let unitStr = '';

  if (guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL') {
    veloStr += (ms * 196.8504).toFixed(0);
    unitStr = ' ft/m';
  } else {
    veloStr += ms.toFixed(1);
    unitStr = ' m/s';
  }
  return [ veloStr, unitStr ];
}

function rawVelocityTo_ms(vel)
{                          // Raw velocity is in cells/iteration
  vel /= timePerIteration; // convert to cells per hour
  vel *= cellHeight;       // convert to meters per hour
  vel /= 3600.0;           // convert to m/s
  return vel;
}

function msToRawVelocity(vel)
{                          // Raw velocity is in cells/iteration
  vel *= 3600;             // convert to meters per hour
  vel /= cellHeight;       // convert to cells per hour
  vel *= timePerIteration; // convert to raw (cells per iteration)
  return vel;
}

function CtoK(c) { return c + 273.15; }

function realToPotentialT(realT, y) { return realT + (y / sim_res_y) * dryLapse; }

function potentialToRealT(potentialT, y) { return potentialT - (y / sim_res_y) * dryLapse; }


// Global Classes:

class Vec2D // simple 2D vector
{
  x;
  y;
  constructor(x = 0, y = 0)
  {
    this.x = x;
    this.y = y;
  }
  static fromAngle(angle, mag) // create vector from angle and optional magnitude
  {
    if (mag == null)
      mag = 1.0;
    let x = -Math.cos(angle) * mag;
    let y = Math.sin(angle) * mag;
    return new Vec2D(x, y);
  }

  copy() { return new Vec2D(this.x, this.y); }
  add(other)
  {
    this.x += other.x;
    this.y += other.y;
    return this;
  }
  subtract(other)
  {
    this.x -= other.x;
    this.y -= other.y;
    return this;
  }
  mult(mult)
  {
    this.x *= mult;
    this.y *= mult;
    return this;
  }
  div(div)
  {
    this.x /= div;
    this.y /= div;
    return this;
  }

  rotate(angle) // rotate vector
  {
    let newX = Math.sin(angle) * this.y + Math.cos(angle) * this.x;
    this.y = Math.cos(angle) * this.y - Math.sin(angle) * this.x;
    this.x = newX;
    return this;
  }

  mag() { return Math.sqrt(this.x * this.x + this.y * this.y); } // get magnitude of vector

  magSq() { return this.x * this.x + this.y * this.y; }          // square of magnitude

  angle()                                                        // get angle of vector
  {
    // Deliberately atan, not atan2: applyForce's torque, the stereo panning and the autoland
    // glideslope expect the vector's slope whichever way it points along x.
    if (this.x === 0 && this.y === 0)
      return 0; // a stationary plane has no slope; 0 / -0 is NaN
    return Math.atan(this.y / -this.x);
  }
}

class FBO // wraps texture, frambuffer and info in one
{
  width;
  height;
  texelSizeX;
  texelSizeY;
  texture;
  frameBuffer;
  isNormalized;

  constructor(w, h, internalFormat, format, type, texFilter, wrapMode_S)
  {
    this.width = w;
    this.height = h;
    gl.activeTexture(gl.TEXTURE0);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, texFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, texFilter);

    if (!wrapMode_S)
      wrapMode_S = gl.CLAMP_TO_EDGE;

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapMode_S);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);

    this.frameBuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frameBuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.texelSizeX = 1.0 / this.width;
    this.texelSizeY = 1.0 / this.height;
  }

  dispose()
  {
    gl.deleteFramebuffer(this.frameBuffer);
    gl.deleteTexture(this.texture);
    if (this.lightningCoverageTexture)
      gl.deleteTexture(this.lightningCoverageTexture);
    if (this.lightningBackgroundTexture)
      gl.deleteTexture(this.lightningBackgroundTexture);
  }
}

// A single reusable pixel-pack buffer avoids a CPU/GPU rendezvous on every
// lightning status check. Never overwrite an in-flight read: poll its fence
// without waiting and skip new requests until the prior snapshot is ready.
function createLightningReadback(gl, values, width, profiler, label)
{
  let buffer = null;
  let sync = null;
  let pending = null;
  let synchronous = false;

  function resetAsync() {
    if (sync) gl.deleteSync(sync);
    if (buffer) gl.deleteBuffer(buffer);
    sync = null;
    buffer = null;
    pending = null;
  }

  function disableAsync() {
    resetAsync();
    synchronous = true;
  }

  return {
    reset: resetAsync,
    hasPending() { return sync !== null; },
    poll(deferDownload = false) {
      // Deferral must precede clientWaitSync. Even a zero-timeout fence query can
      // round-trip through the GPU process; doing that on every busy strike frame
      // reintroduces the very hitch the download gate is meant to prevent.
      if (!sync || deferDownload) return null;
      if (profiler) profiler.cpuBegin(label + ' fence poll');
      const status = gl.clientWaitSync(sync, 0, 0);
      if (profiler) profiler.cpuEnd(label + ' fence poll');
      // A separate sample count makes exceptional WAIT_FAILED visible in reports.
      if (profiler && status === gl.WAIT_FAILED) {
        profiler.cpuBegin(label + ' fence wait failed');
        profiler.cpuEnd(label + ' fence wait failed');
      }
      if (status !== gl.WAIT_FAILED && status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
        return null;
      // A completed PBO download can still stall inside the driver (notably on
      // tile-based mobile GPUs). The boundary helper only reaches this path when
      // downloading is allowed; otherwise the snapshot remains staged for a later
      // quiet frame and no event data or GPU work is lost.
      // WAIT_FAILED is exceptional; retrieve the staged snapshot before falling
      // back to synchronous reads, so an accepted event is not retried twice.
      if (profiler) profiler.cpuBegin(label + ' completed snapshot');
      gl.deleteSync(sync);
      sync = null;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      if (profiler) profiler.cpuBegin(label + ' buffer download');
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, values);
      if (profiler) profiler.cpuEnd(label + ' buffer download');
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      if (profiler) profiler.cpuEnd(label + ' completed snapshot');
      const result = pending;
      pending = null;
      if (status === gl.WAIT_FAILED) disableAsync();
      return result;
    },
    request(framebuffer, sample) {
      if (pending) return {accepted: false, result: null};
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      if (!buffer && !synchronous) {
        buffer = gl.createBuffer();
        if (buffer) {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
          gl.bufferData(gl.PIXEL_PACK_BUFFER, values.byteLength, gl.STREAM_READ);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        } else {
          synchronous = true;
        }
      }
      if (!synchronous) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.readPixels(0, 0, width, 2, gl.RGBA, gl.FLOAT, 0);
        sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        if (sync) {
          pending = sample;
          return {accepted: true, result: null};
        }
        disableAsync();
      }
      // If allocation or synchronization fails, preserve lightning events via
      // the original synchronous read rather than losing thunder or rod counts.
      gl.readPixels(0, 0, width, 2, gl.RGBA, gl.FLOAT, values);
      return {accepted: true, result: sample};
    },
    dispose() { disableAsync(); }
  };
}

// Query a 1x1 GPU predicate before downloading event slots. Availability is
// polled without waiting; quiet skies never call getBufferSubData. A positive
// result remains latched until a snapshot is accepted, so busy readbacks do not
// lose events. If query allocation fails, use the original snapshot path.
function createLightningEventGate(gl, program, framebuffer, vao)
{
  let query = null, sample = null, ready = false, cutoff = 0, generation = -1;
  let supported = true;
  let locTex = null, locAfter = null, locSuperboltOnly = null, cachedProgram = null;
  let defaultRestoreState = null;
  function reset(nextGeneration) {
    if (query) gl.deleteQuery(query);
    query = null; sample = null; ready = false; cutoff = 0; generation = nextGeneration;
  }
  return {
    setRestoreDefaults(vaoBind, viewport) {
      defaultRestoreState = { vao: vaoBind, viewport };
    },
    poll(currentGeneration, due, probe = true) {
      if (generation !== currentGeneration) reset(currentGeneration);
      if (!supported) return due;
      // Answering a query status is a synchronous round trip to the GPU process, so the
      // caller decides which frames are worth one (see gpuProbeDue). A latched `ready`
      // stays latched, so nothing is lost by asking later.
      if (query && probe && gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
        const found = gl.getQueryParameter(query, gl.QUERY_RESULT);
        gl.deleteQuery(query); query = null;
        if (found) ready = true;
        else cutoff = Math.max(cutoff, sample.iteration);
        sample = null;
      }
      return ready;
    },
    request(texture, iteration, currentGeneration, superboltOnly = false) {
      if (generation !== currentGeneration) reset(currentGeneration);
      if (!supported || query || ready) return;
      query = gl.createQuery();
      if (!query) { supported = false; return; }
      if (cachedProgram !== program) {
        cachedProgram = program;
        locTex = gl.getUniformLocation(program, 'lightningDataTex');
        locAfter = gl.getUniformLocation(program, 'afterIteration');
        locSuperboltOnly = gl.getUniformLocation(program, 'superboltOnly');
      }
      const fastRestore = defaultRestoreState;
      const previousFramebuffer = fastRestore ? null : gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const previousProgram = fastRestore ? null : gl.getParameter(gl.CURRENT_PROGRAM);
      const previousViewport = fastRestore ? fastRestore.viewport : gl.getParameter(gl.VIEWPORT);
      const previousVao = fastRestore ? fastRestore.vao : gl.getParameter(gl.VERTEX_ARRAY_BINDING);
      const colorMask = fastRestore ? [true, true, true, true] : gl.getParameter(gl.COLOR_WRITEMASK);
      const activeTexture = fastRestore ? gl.TEXTURE0 : gl.getParameter(gl.ACTIVE_TEXTURE);
      gl.activeTexture(gl.TEXTURE0);
      const previousTexture = fastRestore ? null : gl.getParameter(gl.TEXTURE_BINDING_2D);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, 1, 1);
      gl.colorMask(false, false, false, false);
      gl.useProgram(program);
      gl.uniform1i(locTex, 0);
      gl.uniform1f(locAfter, cutoff);
      if (locSuperboltOnly !== null && typeof gl.uniform1i === 'function')
        gl.uniform1i(locSuperboltOnly, superboltOnly ? 1 : 0);
      gl.bindVertexArray(vao);
      gl.beginQuery(gl.ANY_SAMPLES_PASSED, query);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.endQuery(gl.ANY_SAMPLES_PASSED);
      gl.colorMask(...colorMask);
      gl.bindTexture(gl.TEXTURE_2D, previousTexture);
      gl.activeTexture(activeTexture);
      gl.bindVertexArray(previousVao);
      gl.useProgram(previousProgram);
      gl.viewport(...previousViewport);
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
      sample = {iteration};
    },
    accepted(iteration) { cutoff = iteration; ready = false; },
    reset(nextGeneration) { reset(nextGeneration); },
    dispose() { reset(-1); }
  };
}

// Snapshot the infrequent precipitation count into one reusable staging buffer.
// The compact path copies the freshly written transform-feedback buffer; the
// float-blend path reads its one-pixel counter. Never read or overwrite an
// in-flight snapshot until its fence signals.
function createPrecipitationCountReadback(gl, numDroplets, compact)
{
  let values = null; // allocated once, on the first request
  let buffer = null, sync = null, pending = null, synchronous = false;
  function resetAsync() {
    if (sync) gl.deleteSync(sync);
    if (buffer) gl.deleteBuffer(buffer);
    sync = null; buffer = null; pending = null;
  }
  function disableAsync() {
    resetAsync();
    synchronous = true;
  }
  function count() {
    if (!compact) return values[0];
    let result = 0;
    for (let i = 2; i < values.length; i += 5)
      if (values[i] < 0) result++;
    return result;
  }
  function synchronousRead(source) {
    if (compact) {
      gl.bindBuffer(gl.COPY_READ_BUFFER, source);
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, values);
      gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    } else {
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, values);
    }
    return count();
  }
  return {
    poll() {
      if (!sync) return null;
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status === gl.WAIT_FAILED) { disableAsync(); return null; }
      if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED) return null;
      gl.deleteSync(sync); sync = null;
      gl.bindBuffer(gl.COPY_READ_BUFFER, buffer);
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, values);
      gl.bindBuffer(gl.COPY_READ_BUFFER, null);
      const result = {count: count(), generation: pending};
      pending = null;
      return result;
    },
    request(source, generation) {
      if (sync) return null;
      if (!values) values = new Float32Array(compact ? numDroplets * 5 : 4);
      if (!buffer && !synchronous) {
        buffer = gl.createBuffer();
        if (buffer) {
          gl.bindBuffer(gl.COPY_WRITE_BUFFER, buffer);
          gl.bufferData(gl.COPY_WRITE_BUFFER, values.byteLength, gl.STREAM_READ);
          gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
        } else synchronous = true;
      }
      if (!synchronous) {
        if (compact) {
          gl.bindBuffer(gl.COPY_READ_BUFFER, source);
          gl.bindBuffer(gl.COPY_WRITE_BUFFER, buffer);
          gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, 0, values.byteLength);
          gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
          gl.bindBuffer(gl.COPY_READ_BUFFER, null);
        } else {
          gl.readBuffer(gl.COLOR_ATTACHMENT0);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, 0);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        }
        sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (sync) { pending = generation; return null; }
        disableAsync();
      }
      // Preserve the original counter if staging or synchronization fails.
      return {count: synchronousRead(source), generation};
    },
    reset: resetAsync,
    dispose() { disableAsync(); }
  };
}

// Droplet following needs only one five-float vertex, but reading it directly
// from the transform-feedback buffer stalls the whole simulation queue. Copy
// just that vertex to a reusable staging buffer on the GPU, then download the
// staging buffer after a fence. The source ping-pong buffer can be written on
// the next simulation iteration, so the copy must happen before it is reused.
function createDropletFollowReadback(gl, valuesPerDroplet)
{
  const values = new Float32Array(valuesPerDroplet);
  const byteLength = values.byteLength;
  let stagingBuffer = null;
  let sync = null;
  let pending = null;
  let synchronous = false;

  function reset()
  {
    if (sync) gl.deleteSync(sync);
    if (stagingBuffer) gl.deleteBuffer(stagingBuffer);
    sync = null;
    stagingBuffer = null;
    pending = null;
  }

  function disableAsync()
  {
    reset();
    synchronous = true;
  }

  function readSynchronously(sourceBuffer, droplet)
  {
    const byteOffset = droplet * valuesPerDroplet * Float32Array.BYTES_PER_ELEMENT;
    gl.bindBuffer(gl.COPY_READ_BUFFER, sourceBuffer);
    gl.getBufferSubData(gl.COPY_READ_BUFFER, byteOffset, values, 0, valuesPerDroplet);
    gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    return { values, droplet };
  }

  return {
    reset,
    hasPending() { return pending !== null; },
    request(sourceBuffer, droplet, generation)
    {
      if (pending && pending.generation !== generation) reset();
      if (pending) return null;
      if (!synchronous && (!gl.copyBufferSubData || !gl.fenceSync || !gl.getBufferSubData))
        synchronous = true;
      if (!synchronous && !stagingBuffer) {
        stagingBuffer = gl.createBuffer();
        if (!stagingBuffer) {
          synchronous = true;
        } else {
          gl.bindBuffer(gl.COPY_WRITE_BUFFER, stagingBuffer);
          gl.bufferData(gl.COPY_WRITE_BUFFER, byteLength, gl.STREAM_READ);
          gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
        }
      }
      if (!synchronous) {
        const byteOffset = droplet * valuesPerDroplet * Float32Array.BYTES_PER_ELEMENT;
        gl.bindBuffer(gl.COPY_READ_BUFFER, sourceBuffer);
        gl.bindBuffer(gl.COPY_WRITE_BUFFER, stagingBuffer);
        gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, byteOffset, 0, byteLength);
        gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
        gl.bindBuffer(gl.COPY_READ_BUFFER, null);
        sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (sync) {
          pending = { droplet, generation };
          return null;
        }
        disableAsync();
      }
      // WebGL2 implementations without the staging/fence path retain the old
      // behavior rather than dropping the overlay or camera follow.
      return readSynchronously(sourceBuffer, droplet);
    },
    poll(expectedGeneration, deferDownload)
    {
      if (!sync) return null;
      if (pending.generation !== expectedGeneration) {
        reset();
        return null;
      }
      // A fence poll itself is non-blocking; the subsequent driver download is
      // the operation that can flush a busy pipeline.
      if (deferDownload) return null;
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status === gl.WAIT_FAILED) {
        disableAsync();
        return null;
      }
      if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
        return null;
      gl.deleteSync(sync);
      sync = null;
      const completed = pending;
      pending = null;
      gl.bindBuffer(gl.COPY_READ_BUFFER, stagingBuffer);
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, values, 0, valuesPerDroplet);
      gl.bindBuffer(gl.COPY_READ_BUFFER, null);
      return { values, droplet : completed.droplet, generation : completed.generation };
    }
  };
}

function createHdrFBO()
{
  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  // Retry the user's requested quality on resize even after a hardware fallback.
  const preferred = guiControls && RENDER_QUALITY_SCALES[guiControls.hdrQuality];
  const requested = (preferred || hdrRenderScale) * (guiControls && guiControls.spatialUpscalingEnabled ? 2 / 3 : 1);
  // texImage2D beyond MAX_TEXTURE_SIZE fails silently and leaves an incomplete
  // framebuffer - which used to leave a black canvas with no message anywhere.
  // Try the requested scale, then step down until the device can render it.
  const ladder = [...new Set([requested, ...[1.5, 1.0, 0.85, 0.75, 0.6, 0.5, 0.35, 0.25]
    .filter(scale => scale <= requested)])];
  for (const scale of ladder) {
    const width = Math.max(1, Math.floor(canvas.width * scale));
    const height = Math.max(1, Math.floor(canvas.height * scale));
    if (width > maxTextureSize || height > maxTextureSize)
      continue;
    let candidate;
    try {
      candidate = new FBO(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    } catch (error) {
      console.warn(`HDR render target ${width}x${height} could not be allocated; trying a smaller one.`, error);
      continue;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, candidate.frameBuffer);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) == gl.FRAMEBUFFER_COMPLETE) {
      candidate.isNormalized = false;
      if (hdrFBO)
        hdrFBO.dispose();
      hdrFBO = candidate;
      // Prepare lightning's optional coverage planes with the HDR target, not
      // lazily on the first strike frame.
      ensureLightningCoverageTarget(candidate);
      ensureLightningIlluminationTarget(candidate);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      hdrRenderScale = preferred || hdrRenderScale;
      if (scale != requested && !(guiControls && guiControls.spatialUpscalingEnabled)) {
        hdrRenderScale = scale;
        // Keep the chosen setting unchanged; only the active target is reduced.
        console.warn(`This device cannot render a ${Math.round(requested * 100)}% HDR target; using ${Math.round(scale * 100)}% instead.`);
      }
      return true;
    }
    candidate.dispose();
    console.warn(`HDR render target ${width}x${height} is not renderable on this device; trying a smaller one.`);
  }

  // A device can have enough memory for the simulation but not for another
  // full-size FP16 display target. Before declaring initialization impossible,
  // try the same ladder with the universally renderable RGBA8 format. This is
  // an emergency compatibility path, not a replacement for HDR: bloom and the
  // optional FP16 lightning attachments are disabled for this target below.
  // During resize we deliberately do not replace a working old target with a
  // lower-quality one; the previous-target branch below preserves that contract.
  if (!hdrFBO) {
    for (const scale of ladder) {
      const width = Math.max(1, Math.floor(canvas.width * scale));
      const height = Math.max(1, Math.floor(canvas.height * scale));
      if (width > maxTextureSize || height > maxTextureSize)
        continue;
      let candidate;
      try {
        candidate = new FBO(width, height, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
      } catch (error) {
        console.warn(`Compatibility render target ${width}x${height} could not be allocated.`, error);
        continue;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, candidate.frameBuffer);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) == gl.FRAMEBUFFER_COMPLETE) {
        candidate.isNormalized = true;
        hdrFBO = candidate;
        hdrRenderScale = scale;
        if (guiControls)
          guiControls.bloomEnabled = false;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        console.warn(`Floating-point HDR targets are unavailable; using a ${Math.round(scale * 100)}% normalized color target with bloom and optional lightning targets disabled.`);
        return true;
      }
      candidate.dispose();
      console.warn(`Compatibility render target ${width}x${height} is not renderable; trying a smaller one.`);
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (hdrFBO) {
    // Resize could not recreate the target; the previous one still works.
    console.warn('HDR render target could not be recreated; keeping the previous one.');
    return false;
  }
  console.warn('No floating-point or normalized HDR target could be allocated. Lower the simulation resolution and close other graphics-heavy tabs before retrying.');
  throw new Error('This graphics device cannot allocate the floating-point HDR target the display needs.');
}

// A transient 2x HDR target for distant lightning. Keep the user's HDR
// setting and the ordinary target intact, and bound memory on small devices.
let zoomHdrFBO = null;
let zoomHdrWanted = false;
let zoomHdrFailedSize = '';
let previousZoomSupersampleActive = false;
function selectZoomHdrFBO(zoom, enabled, suspend = false)
{
  zoomHdrWanted = enabled && guiControls.zoomSupersampleEnabled && (zoomHdrWanted ? zoom < 0.85 : zoom < 0.75);
  // A strike temporarily uses the ordinary HDR target. Keep an already allocated zoom target
  // cached instead of disposing and rebuilding it on every flash; the suspension is only a
  // render-path choice, not a change to the user's saved quality setting.
  const useExtra = !(hdrFBO && hdrFBO.isNormalized) && !suspend && zoomHdrWanted &&
                   hdrRenderScale < 2.0 && !guiControls.superSharpDetail;
  if (!useExtra) {
    if (!suspend || !enabled) {
      if (zoomHdrFBO) zoomHdrFBO.dispose();
      zoomHdrFBO = null;
      zoomHdrFailedSize = '';
    }
    return hdrFBO;
  }
  const width = canvas.width * 2, height = canvas.height * 2;
  const sizeKey = `${width}x${height}`;
  if (zoomHdrFBO && (zoomHdrFBO.width !== width || zoomHdrFBO.height !== height)) {
    zoomHdrFBO.dispose();
    zoomHdrFBO = null;
  }
  if (zoomHdrFBO) return zoomHdrFBO;
  if (zoomHdrFailedSize === sizeKey) return hdrFBO;
  // RGBA16F uses 8 bytes/pixel; this target is in addition to the base HDR.
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (width > maxSize || height > maxSize || width * height * 8 > 64 * 1024 * 1024) {
    zoomHdrFailedSize = sizeKey;
    console.warn('Zoomed-out supersampling exceeds the GPU size or memory budget; using the selected HDR scale.');
    return hdrFBO;
  }
  const candidate = new FBO(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
  gl.bindFramebuffer(gl.FRAMEBUFFER, candidate.frameBuffer);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    candidate.dispose();
    zoomHdrFailedSize = sizeKey;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    console.warn('Zoomed-out supersampling is unavailable; using the selected HDR scale.');
    return hdrFBO;
  }
  ensureLightningCoverageTarget(candidate);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  zoomHdrFBO = candidate;
  return zoomHdrFBO;
}

// Lightning-only detail target. The ordinary scene target and its HDR scale are
// untouched. This target stores channel/coverage only; it is never a full-scene
// replacement. Keep it cached across quiet frames to avoid strike-onset allocation.
let lightningDetailFBO = null;
let lightningDetailFailedSize = '';
function selectLightningDetailFBO(enabled, boundsReady, target = null)
{
  if (!enabled || !boundsReady)
    return null;
  // The old fixed 2x target made strike cost independent of HDR quality: at
  // HDR 25% it still shaded four times the canvas pixels. Follow the ordinary
  // HDR target used for strikes (not a temporary zoom target), and never
  // allocate above canvas resolution. This keeps the detail composite while
  // making low-quality strikes genuinely cheaper and avoiding strike-time resizes.
  const source = target || (typeof hdrFBO !== 'undefined' ? hdrFBO : null);
  if (source && source.isNormalized) {
    if (lightningDetailFBO) {
      lightningDetailFBO.dispose();
      lightningDetailFBO = null;
    }
    return null;
  }
  const sourceWidth = source && source.width ? source.width : canvas.width;
  const sourceHeight = source && source.height ? source.height : canvas.height;
  const width = Math.max(1, Math.min(canvas.width, Math.floor(sourceWidth)));
  const height = Math.max(1, Math.min(canvas.height, Math.floor(sourceHeight)));
  const sizeKey = `${width}x${height}`;
  if (lightningDetailFBO && (lightningDetailFBO.width !== width || lightningDetailFBO.height !== height)) {
    lightningDetailFBO.dispose();
    lightningDetailFBO = null;
    lightningDetailFailedSize = '';
  }
  if (lightningDetailFBO)
    return lightningDetailFBO;
  if (lightningDetailFailedSize === sizeKey)
    return null;
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  // RGBA16F channel (8 B) + RG16F coverage (4 B), including the FBO's color plane.
  if (width > maxSize || height > maxSize || width * height * 12 > 64 * 1024 * 1024) {
    lightningDetailFailedSize = sizeKey;
    return null;
  }
  try {
    const candidate = new FBO(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, candidate.frameBuffer);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE &&
        ensureLightningDetailCoverageTarget(candidate) &&
        gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      lightningDetailFBO = candidate;
      lightningDetailFailedSize = '';
      return candidate;
    }
    candidate.dispose();
  } catch (error) {
    console.warn('Lightning detail target unavailable; keeping the ordinary scene path.', error);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  lightningDetailFailedSize = sizeKey;
  return null;
}

// Query a sim_res_x x 1 GPU predicate before downloading the four full-grid
// tornado genesis textures. Clear or thin-cloud skies pass zero fragments and
// avoid multi-megabyte readbacks completely.
function createTornadoEventGate(gl, program, framebuffer, vao)
{
  let query = null, generation = -1, supported = true, pendingIter = -1;
  let locTex = null, locSimSize = null, locMaxRow = null, cachedProgram = null;
  function reset(nextGeneration) {
    if (query) gl.deleteQuery(query);
    query = null; pendingIter = -1; generation = nextGeneration;
  }
  return {
    isPending() { return query !== null; },
    poll(currentGeneration) {
      if (generation !== currentGeneration) reset(currentGeneration);
      if (!supported) return 'fallback';
      if (!query) return null;
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return 'pending';
      const found = gl.getQueryParameter(query, gl.QUERY_RESULT);
      const iter = pendingIter;
      gl.deleteQuery(query); query = null; pendingIter = -1;
      return found ? { found: true, iteration: iter } : { found: false, iteration: iter };
    },
    request(waterTex, simWidth, simHeight, maxScanRow, iteration, currentGeneration) {
      if (generation !== currentGeneration) reset(currentGeneration);
      if (!supported) return false;
      if (query) return true;
      query = gl.createQuery();
      if (!query) { supported = false; return false; }
      if (cachedProgram !== program) {
        cachedProgram = program;
        locTex = gl.getUniformLocation(program, 'waterTex');
        locSimSize = gl.getUniformLocation(program, 'simSize');
        locMaxRow = gl.getUniformLocation(program, 'maxScanRow');
      }
      const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const previousProgram = gl.getParameter(gl.CURRENT_PROGRAM);
      const previousViewport = gl.getParameter(gl.VIEWPORT);
      const previousVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
      const colorMask = gl.getParameter(gl.COLOR_WRITEMASK);
      const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
      gl.activeTexture(gl.TEXTURE0);
      const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
      gl.bindTexture(gl.TEXTURE_2D, waterTex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, simWidth, 1);
      gl.colorMask(false, false, false, false);
      gl.useProgram(program);
      gl.uniform1i(locTex, 0);
      gl.uniform2i(locSimSize, simWidth, simHeight);
      gl.uniform1i(locMaxRow, maxScanRow);
      gl.bindVertexArray(vao);
      gl.beginQuery(gl.ANY_SAMPLES_PASSED, query);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.endQuery(gl.ANY_SAMPLES_PASSED);
      gl.colorMask(...colorMask);
      gl.bindTexture(gl.TEXTURE_2D, previousTexture);
      gl.activeTexture(activeTexture);
      gl.bindVertexArray(previousVao);
      gl.useProgram(previousProgram);
      gl.viewport(...previousViewport);
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
      pendingIter = iteration;
      return true;
    },
    reset() { reset(generation); },
    dispose() { reset(-1); }
  };
}

// Sharper mip filtering along oblique lightning paths where supported.
// No setting changes or extra texture allocations; unsupported GPUs keep the
// existing trilinear path. Bounded to avoid unbounded sampling cost. The
// Performance > Anisotropic Filtering toggle turns the 4x bound off entirely
// (the parameter is then pinned back to 1.0, the plain trilinear path).
// `enabled` defaults to the saved guiControls setting; the VM tests exercise
// the function without either.
function configureLightningAnisotropy(gl, enabled)
{
  const ext = gl.getExtension('EXT_texture_filter_anisotropic');
  if (!ext) return;
  const on = enabled === undefined
    ? !(typeof guiControls !== 'undefined' && guiControls && guiControls.anisotropicFiltering === false)
    : !!enabled;
  const max = gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
  if (!Number.isFinite(max) || !(max > 1)) return;
  gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, on ? Math.min(max, 4) : 1.0);
}

// Bolt-free HDR background and coverage planes let the display resolve
// partial pixels after tone mapping. Shared bloom still reads the original HDR.
function ensureLightningCoverageTarget(target)
{
  // The normalized compatibility target has no FP16 attachments. Its ordinary
  // color texture is the post-processing fallback instead.
  if (target && target.isNormalized) return false;
  if (target.lightningCoverageTexture) return true;
  if (target.lightningCoverageAttempted) return false;
  target.lightningCoverageAttempted = true;
  if (target.width * target.height * 12 > 80 * 1024 * 1024) { // 8 B background + 4 B coverage
    console.warn('Lightning coverage targets exceed memory budget; using HDR fallback.');
    return false;
  }
  const background = gl.createTexture(), coverage = gl.createTexture();
  if (!background || !coverage) {
    if (background) gl.deleteTexture(background);
    if (coverage) gl.deleteTexture(coverage);
    return false;
  }
  gl.activeTexture(gl.TEXTURE0);
  for (const [texture, attachment, internalFormat, format] of [
    [background, gl.COLOR_ATTACHMENT2, gl.RGBA16F, gl.RGBA],
    [coverage, gl.COLOR_ATTACHMENT3, gl.RG16F, gl.RG] // g: coverage x the strike type's glow strength
  ]) {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, target.width, target.height, 0, format, gl.HALF_FLOAT, null);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, 0);
  }
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, null, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT3, gl.TEXTURE_2D, null, 0);
    gl.deleteTexture(background);
    gl.deleteTexture(coverage);
    console.warn('Lightning coverage targets unavailable; using HDR fallback.');
    return false;
  }
  target.lightningBackgroundTexture = background;
  target.lightningCoverageTexture = coverage;
  return true;
}

// The detail pass does not need a second background plane: post-processing uses
// the ordinary target's bolt-free background. Attach only RG16F coverage to the
// detail FBO, keeping its memory use to channel RGBA16F + coverage RG16F.
function ensureLightningDetailCoverageTarget(target)
{
  if (target.lightningCoverageTexture) return true;
  if (target.lightningCoverageAttempted) return false;
  target.lightningCoverageAttempted = true;
  if (target.width * target.height * 12 > 64 * 1024 * 1024) return false;
  const coverage = gl.createTexture();
  if (!coverage) return false;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, coverage);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, target.width, target.height, 0, gl.RG, gl.HALF_FLOAT, null);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT3, gl.TEXTURE_2D, coverage, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT3, gl.TEXTURE_2D, null, 0);
    gl.deleteTexture(coverage);
    return false;
  }
  target.lightningCoverageTexture = coverage;
  return true;
}

// A low-resolution scalar field carries the broad, smooth light that strikes
// throw onto clouds and visible structures. The scene shader samples this once
// per pixel instead of evaluating several per-strike distance/division terms at
// full HDR resolution. Bolt geometry, bloom, timing and coverage stay full-res.
function ensureLightningIlluminationTarget(target)
{
  if (target && target.isNormalized) {
    if (lightningIlluminationFBO) {
      lightningIlluminationFBO.dispose();
      lightningIlluminationFBO = null;
    }
    lightningIlluminationFailedSize = '';
    return null;
  }
  const width = Math.max(1, Math.ceil(target.width * LIGHTNING_ILLUMINATION_SCALE));
  const height = Math.max(1, Math.ceil(target.height * LIGHTNING_ILLUMINATION_SCALE));
  const key = width + 'x' + height;
  if (!lightningIlluminationProgram)
    return null;
  if (lightningIlluminationFBO && lightningIlluminationFBO.width === width &&
      lightningIlluminationFBO.height === height)
    return lightningIlluminationFBO;
  if (lightningIlluminationFailedSize === key)
    return null;
  if (lightningIlluminationFBO) {
    lightningIlluminationFBO.dispose();
    lightningIlluminationFBO = null;
  }
  if (width * height * 8 > 32 * 1024 * 1024) {
    lightningIlluminationFailedSize = key;
    console.warn('Lightning illumination cache exceeds memory budget; using the full-resolution fallback.');
    return null;
  }
  try {
    const candidate = new FBO(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, candidate.frameBuffer);
    if (candidate.texture && candidate.frameBuffer &&
        gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
      lightningIlluminationFBO = candidate;
      lightningIlluminationFailedSize = '';
      return candidate;
    }
    candidate.dispose();
  } catch (error) {
    console.warn('Lightning illumination cache unavailable; using the full-resolution fallback.', error);
  }
  lightningIlluminationFailedSize = key;
  return null;
}

const clearLightningBloom = new Float32Array([0, 0, 0, 0]);
const clearDisplayBackground = new Float32Array([0, 0, 0, 1]);
let bloomDetectedBright = false;
// Which bright-pass path each frame took, and whether the pyramid ran at all. The gate is
// the one piece of bloom state that survives between frames, so a report can say what it did.
// There is deliberately no lightning/airplane/fire force-bloom path: bright HDR content is
// the only reason to rebuild the pyramid.
const bloomGateFrames = {forced : 0, gated : 0, skippedNoBloom : 0, reusedPyramid : 0, heldPyramid : 0};
const bloomPyramidView = [0, 0, 1]; // render view (x, y, zoom) the bloom pyramid was built for
// The last frame whose bloom pyramid was completed, so a frame that decides "nothing is
// bright" can reuse it instead of dropping the glow. See BLOOM_PYRAMID_HOLD_FRAMES.
let bloomPyramidFrameNum = -1;
// A finished pyramid stays usable for a couple of frames. The answer that would say "nothing
// is bright any more" arrives on the four-frame probe rotation (see gpuProbeDue), so on the
// first frame it is absent the scene may still be emitting light: dropping the glow there
// snapped a still-bright core back to a hard-clipped shape for a frame or two. Two frames is
// short enough to be indistinguishable from the real thing; past it the gate skips as
// before, which is what keeps a quiet sky cheap.
const BLOOM_PYRAMID_HOLD_FRAMES = 2;
// How often each of the two answers that decide an expensive pass was collected on a frame
// whose GPU queue had already drained instead of waiting for its rotation slot.
const earlyProbeAnswers = {lightningActive : 0, bloomBright : 0};

// Bounded lightning emission remains part of the shared HDR bright pass.
const LIGHTNING_BLOOM_SCALE = 1.0;

// Realistic-display #define set for one frame. The render path and the startup
// precompile both call this, so a cached variant key always matches what a frame
// requests. The order is part of the cache key and must not change.
// Vector field, built walls and runways are not keys: their shader code is guarded by
// wall types or by uniforms that are already zero when they are off, so one compiled
// program draws every map. That leaves the key set small enough to build at load.
function realisticBandDefs(f)
{
  const defs = [];
  if (f.singleMrt) defs.push('SINGLE_MRT_DISPLAY');
  // This define is performance-only. The frame sets it only after the six-row
  // state prepass has completed; startup callers opt in for lightning keys.
  if (f.lightning && f.colorCache) defs.push('LIGHTNING_COLOR_CACHE');
  if (!f.lightning) defs.push('DISABLE_LIGHTNING_DISPLAY');
  if (!f.rods) defs.push('DISABLE_RODS_DISPLAY');
  if (!f.cursor) defs.push('DISABLE_CURSOR_DISPLAY');
  if (!f.power) defs.push('DISABLE_POWER_LINES_DISPLAY');
  if (f.canSplit) defs.push('DISABLE_SUBSURFACE_DISPLAY');
  if (f.disableAboveSky) defs.push('DISABLE_ABOVE_SKY_DISPLAY');
  return defs;
}

function createBloomFBOs()
{
  bloomDetectedBright = false;
  bloomPyramidFrameNum = -1;
  if (hdrFBO && hdrFBO.isNormalized) {
    // Do not spend the memory that the compatibility fallback just had to save
    // on another FP16 pyramid which cannot improve this clipped color path.
    for (const fbo of bloomFBOs)
      fbo.dispose();
    bloomFBOs = [];
    bloomBaseScale = 0;
    if (guiControls)
      guiControls.bloomEnabled = false;
    return;
  }
  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  // Bloom is the biggest full-screen effect in the frame - about 2.7x its base resolution
  // over twenty-two draws, at 16 bytes per pixel on every level - and lightning forces it on
  // every second frame of a flash. It used to be sized from the canvas alone, so it ignored
  // the HDR render scale completely: dropping HDR to 60 % on a phone changed nothing, which
  // is exactly what a report of "lower resolution did not help" looks like. The pyramid now
  // follows the smaller of the user's Bloom Quality and the HDR target actually in use
  // (including the step-down the device forced), so lowering the render scale lowers the
  // whole frame. Above 100 % HDR it stays at its own resolution: a supersampled scene does
  // not need a coarser glow.
  const hdrRatio = hdrFBO ? clamp(hdrFBO.width / Math.max(1, canvas.width), 0.25, 1.0) : 1.0;
  bloomBaseScale = Math.min(bloomRenderScale, hdrRatio);
  let res = new Vec2D(
    Math.max(1, Math.floor(canvas.width * bloomBaseScale)),
    Math.max(1, Math.floor(canvas.height * bloomBaseScale))
  );

  const candidate = [];
  for (let i = 0; i < 100; i++) { // max bloom iterations
    let width = res.x >> i;       // right shift to devide by 2 multiple times
    let height = res.y >> i;

    if (width < 2 || height < 2)
      break; // stop when texture resolution is 2 x 2
    if (width > maxTextureSize || height > maxTextureSize)
      continue; // skip mips the device cannot hold; smaller ones still work

    let fbo = new FBO(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    candidate.push(fbo);
  }

  let complete = candidate.length > 0;
  for (const fbo of candidate) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.frameBuffer);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) != gl.FRAMEBUFFER_COMPLETE)
      complete = false;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  if (complete) {
    for (const fbo of bloomFBOs)
      fbo.dispose();
    bloomFBOs = candidate;
  } else {
    for (const fbo of candidate)
      fbo.dispose();
    if (bloomFBOs.length == 0) {
      // Never had a working pyramid: turning bloom off keeps the scene visible.
      if (guiControls)
        guiControls.bloomEnabled = false;
      console.warn('The bloom target is not renderable on this device; bloom was turned off.');
    } else {
      console.warn('The bloom target could not be recreated; keeping the previous one.');
    }
  }

}

function createTemporalHistoryTexture()
{
  if (temporalHistoryTexture)
    gl.deleteTexture(temporalHistoryTexture);

  temporalHistoryTexture = gl.createTexture();
  if (!temporalHistoryTexture)
    throw new Error('Unable to allocate temporal anti-aliasing history texture.');

  gl.bindTexture(gl.TEXTURE_2D, temporalHistoryTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, canvas.width, canvas.height, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
  temporalHistoryValid = false;
  motionBlurHistoryValid = false;
}

function createAmbientLightFBOs()
{
  // Releasing the old pyramid and emitter here keeps a re-create (startup, or a
  // future resize path) from leaking GL textures and framebuffers — dropping
  // the references alone only leaks them. Called once at startup today.
  if (emittedLightFBO)
    emittedLightFBO.dispose();
  for (const fbo of ambientLightFBOs)
    fbo.dispose();
  ambientLightFBOs.length = 0;   // empty array

  emittedLightFBO = new FBO(sim_res_x, sim_res_y, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
  ambientLightDirty = true;

  let res = new Vec2D(sim_res_x, sim_res_y);

  // console.log('createAmbientLightFBOs');

  for (let i = 1; i < 80; i++) { // half-res pyramid base feeds full-grid bilinear lookups cleanly
    let width = res.x >> i;      // right shift to devide by 2 multiple times
    let height = res.y >> i;

    if (width < 2 || height < 2)
      break; // stop when texture width or height is <= 2

    let fbo = new FBO(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR, gl.REPEAT);
    ambientLightFBOs.push(fbo);
  }
}

var weatherStationLayer;

function getWeatherStationLayer()
{
  if (!weatherStationLayer) {
    weatherStationLayer = document.createElement('div');
    weatherStationLayer.id = 'weatherStationLayer';
    weatherStationLayer.setAttribute('aria-label', 'Weather stations');
    document.body.appendChild(weatherStationLayer);
  }
  return weatherStationLayer;
}

// Weather balloon: released from the ground, it rises at a fixed ascent rate and drifts with the
// wind. On every measurement tick (the same cadence as the stations) it logs altitude above its
// launch point, air temperature and wind speed at its own cell, then moves on.
const BALLOON_ASCENT_MS = 5.0;     // typical sounding balloon ascent rate, m/s
const WEATHER_MEASURE_TICKS = 208; // iterations between station and balloon measurements (~60 game seconds)
var nextWeatherBalloonId = 1;
var weatherBalloons = [];

class WeatherBalloon
{
  #id = nextWeatherBalloonId++;
  #x;
  #y;
  #groundY;
  #status = 'ascending'; // 'ascending' | 'burst' | 'left domain'
  #log = [];
  #mainDiv;
  #marker;
  #panel;
  #panelOpen = false;
  #lastLeft = null;
  #lastTop = null;

  constructor(x, y)
  {
    this.#x = x;
    this.#y = y;
    this.#groundY = y;
    this.#mainDiv = document.createElement('div');
    this.#mainDiv.className = 'weather-balloon';
    this.#marker = document.createElement('button');
    this.#marker.type = 'button';
    this.#marker.className = 'weather-balloon-marker';
    this.#marker.addEventListener('click', event => {
      event.stopPropagation();
      this.#panelOpen = !this.#panelOpen;
      this.#refresh();
    });
    this.#panel = document.createElement('div');
    this.#panel.className = 'weather-balloon-log';
    this.#panel.hidden = true;
    this.#mainDiv.append(this.#marker, this.#panel);
    getWeatherStationLayer().appendChild(this.#mainDiv);
  }

  get id() { return this.#id; }
  get alive() { return this.#status === 'ascending'; }
  get x() { return this.#x; }
  get y() { return this.#y; }

  setHidden(hidden)
  {
    this.#mainDiv.style.display = hidden ? 'none' : '';
  }

  destroy()
  {
    this.#mainDiv.remove();
  }

  // Log the air at the balloon's current cell without moving it (used at launch).
  record(sample)
  {
    const sampledTemperature = Number.isFinite(sample?.temperature) ? sample.temperature : 280.0;
    const sampledVx = Number.isFinite(sample?.vx) ? sample.vx : 0.0;
    const sampledVy = Number.isFinite(sample?.vy) ? sample.vy : 0.0;
    const tempC = KtoC(potentialToRealT(sampledTemperature, this.#y));
    this.#log.push({
      time: simDateTime.toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}),
      altitudeM: (this.#y - this.#groundY) * cellHeight,
      tempC: tempC,
      windMs: rawVelocityTo_ms(Math.hypot(sampledVx, sampledVy))
    });
    this.#refresh();
  }

  // One measurement tick: log, then rise and drift. Raw velocities are cells per iteration.
  step(sample)
  {
    if (!this.alive)
      return;
    // Retire at the top before sampling a clamped edge cell. Previously an
    // overshooting balloon logged repeated readings from the top row while its
    // reported altitude continued above the simulated atmosphere.
    if (!Number.isFinite(this.#x) || !Number.isFinite(this.#y) || this.#y >= sim_res_y - 0.5) {
      this.#y = Math.min(Number.isFinite(this.#y) ? this.#y : sim_res_y - 0.5, sim_res_y - 0.5);
      this.#status = 'burst';
      this.#refresh();
      return;
    }
    const vx = Number.isFinite(sample?.vx) ? sample.vx : 0.0;
    const vy = Number.isFinite(sample?.vy) ? sample.vy : 0.0;
    this.record({...sample, vx, vy});
    let nextX = this.#x + vx * WEATHER_MEASURE_TICKS;
    if (guiControls.wrapHorizontally)
      nextX = mod(nextX, sim_res_x);
    if (nextX < 0 || nextX >= sim_res_x) {
      this.#status = 'left domain';
      this.#refresh();
      return;
    }
    const nextY = this.#y + (msToRawVelocity(BALLOON_ASCENT_MS) + vy) * WEATHER_MEASURE_TICKS;
    if (!Number.isFinite(nextY)) {
      this.#status = 'data unavailable';
    } else if (nextY >= sim_res_y - 0.5) {
      this.#y = sim_res_y - 0.5;
      this.#status = 'burst';
    } else {
      this.#x = nextX;
      this.#y = Math.max(this.#groundY, nextY);
    }
    this.#refresh();
  }

  updateCanvas()
  {
    if (this.#mainDiv.style.display === 'none')
      return;
    const left = simToScreenX(this.#x) + 'px';
    const top = simToScreenY(this.#y) + 'px';
    if (left !== this.#lastLeft) { this.#mainDiv.style.left = left; this.#lastLeft = left; }
    if (top !== this.#lastTop) { this.#mainDiv.style.top = top; this.#lastTop = top; }
  }

  #refresh()
  {
    const last = this.#log[this.#log.length - 1];
    let text = 'Balloon ' + this.#id;
    if (last)
      text += ' · ' + (last.altitudeM / 1000).toFixed(2) + ' km · ' + last.tempC.toFixed(1) + ' °C · ' + last.windMs.toFixed(1) + ' m/s';
    if (this.#status !== 'ascending')
      text += ' · ' + this.#status;
    this.#marker.textContent = text;
    this.#marker.setAttribute('aria-expanded', String(this.#panelOpen));
    this.#panel.hidden = !this.#panelOpen;
    if (this.#panelOpen) {
      const rows = this.#log.map(entry => {
        const tr = document.createElement('tr');
        for (const value of [entry.time, (entry.altitudeM / 1000).toFixed(2), entry.tempC.toFixed(1), entry.windMs.toFixed(1)]) {
          const td = document.createElement('td');
          td.textContent = value;
          tr.appendChild(td);
        }
        return tr;
      });
      const table = document.createElement('table');
      const head = document.createElement('tr');
      for (const title of ['Time', 'Altitude (km)', 'Temp (°C)', 'Wind (m/s)']) {
        const th = document.createElement('th');
        th.textContent = title;
        head.appendChild(th);
      }
      table.appendChild(head);
      rows.forEach(row => table.appendChild(row));
      this.#panel.replaceChildren(table);
    }
  }
}

// Air at one cell for a balloon: wind (raw cells per iteration) and potential temperature.
function readBalloonSample(x, y)
{
  const cellX = clamp(Math.floor(x), 0, sim_res_x - 1);
  const cellY = clamp(Math.floor(y), 0, sim_res_y - 1);
  const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
  gl.readBuffer(gl.COLOR_ATTACHMENT0); // base texture
  const values = new Float32Array(4);
  gl.readPixels(cellX, cellY, 1, 1, gl.RGBA, gl.FLOAT, values);
  gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
  return { vx: values[0], vy: values[1], temperature: values[3] };
}

let weatherBalloonReadbackPbo = null;
let weatherBalloonReadbackSync = null;
let weatherBalloonReadbackItems = null;
let weatherBalloonReadbackCapacity = 0;
let weatherBalloonReadbackValues = new Float32Array(0);

// Balloon samples are infrequent but synchronously reading one pixel per
// balloon drains the entire GPU queue in one burst. Batch every active balloon
// into a single fenced PBO snapshot and consume it on a later animation frame.
function updateWeatherBalloons()
{
  if (weatherBalloonReadbackSync)
    return; // never overwrite an in-flight snapshot
  const items = weatherBalloons.filter(balloon => balloon.alive).map(balloon => ({
    balloon, x: clamp(Math.floor(balloon.x), 0, sim_res_x - 1),
    y: clamp(Math.floor(balloon.y), 0, sim_res_y - 1)
  }));
  if (!items.length)
    return;
  const byteLength = items.length * 4 * Float32Array.BYTES_PER_ELEMENT;
  if (!weatherBalloonReadbackPbo)
    weatherBalloonReadbackPbo = gl.createBuffer();
  if (!weatherBalloonReadbackPbo) {
    for (const item of items)
      item.balloon.step(readBalloonSample(item.x, item.y));
    return;
  }
  if (byteLength > weatherBalloonReadbackCapacity) {
    weatherBalloonReadbackCapacity = byteLength;
    weatherBalloonReadbackValues = new Float32Array(items.length * 4);
  }
  const oldFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const oldReadBuffer = gl.getParameter(gl.READ_BUFFER);
  const oldPackBuffer = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
  gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
  gl.readBuffer(gl.COLOR_ATTACHMENT0);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, weatherBalloonReadbackPbo);
  gl.bufferData(gl.PIXEL_PACK_BUFFER, weatherBalloonReadbackCapacity, gl.STREAM_READ);
  items.forEach((item, index) => {
    gl.readPixels(item.x, item.y, 1, 1, gl.RGBA, gl.FLOAT, index * 16);
  });
  weatherBalloonReadbackSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, oldPackBuffer);
  gl.bindFramebuffer(gl.FRAMEBUFFER, oldFramebuffer);
  gl.readBuffer(oldReadBuffer);
  if (!weatherBalloonReadbackSync) {
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, weatherBalloonReadbackPbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, weatherBalloonReadbackValues, 0, items.length * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, oldPackBuffer);
    items.forEach((item, index) => {
      const offset = index * 4;
      item.balloon.step({vx: weatherBalloonReadbackValues[offset], vy: weatherBalloonReadbackValues[offset + 1], temperature: weatherBalloonReadbackValues[offset + 3]});
    });
    return;
  }
  weatherBalloonReadbackItems = items;
}

function pollWeatherBalloonReadback()
{
  if (!weatherBalloonReadbackSync)
    return;
  if (gpuDownloadsDeferred()) // see gpuDownloadsDeferred: a download is a driver flush
    return;
  const status = gl.clientWaitSync(weatherBalloonReadbackSync, 0, 0);
  if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED && status !== gl.WAIT_FAILED)
    return;
  gl.deleteSync(weatherBalloonReadbackSync);
  weatherBalloonReadbackSync = null;
  const items = weatherBalloonReadbackItems || [];
  weatherBalloonReadbackItems = null;
  if (status === gl.WAIT_FAILED)
    return;
  const oldPackBuffer = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, weatherBalloonReadbackPbo);
  gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, weatherBalloonReadbackValues, 0, items.length * 4);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, oldPackBuffer);
  items.forEach((item, index) => {
    if (!item.balloon.alive || !weatherBalloons.includes(item.balloon))
      return;
    const offset = index * 4;
    item.balloon.step({vx: weatherBalloonReadbackValues[offset], vy: weatherBalloonReadbackValues[offset + 1], temperature: weatherBalloonReadbackValues[offset + 3]});
  });
}

function resetWeatherBalloonReadback()
{
  if (weatherBalloonReadbackSync) gl.deleteSync(weatherBalloonReadbackSync);
  if (weatherBalloonReadbackPbo) gl.deleteBuffer(weatherBalloonReadbackPbo);
  weatherBalloonReadbackPbo = null;
  weatherBalloonReadbackSync = null;
  weatherBalloonReadbackItems = null;
  weatherBalloonReadbackCapacity = 0;
  weatherBalloonReadbackValues = new Float32Array(0);
}

function clearWeatherBalloons()
{
  for (const balloon of weatherBalloons)
    balloon.destroy();
  weatherBalloons = [];
}

var nextWeatherStationId = 1;

class Weatherstation
{
  #id = nextWeatherStationId++;
  #width = 260;
  #height = 125;
  #mainDiv;
  #menuPage = 0;
  #canvas;
  #c; // 2d canvas context
  #menuHint;
  #stationMarker;
  #stationMarkerLabel;
  #lastMarkerStyleKey = null;
  #lastMarkerColor = null;
  #x; // position in simulation
  #y;

  #isOnLand = false;
  #isOnWater = false;

  #time;             // ISO time string of moment of last measurement
  #temperature = 0;  // °C
  #dewpoint = 0;     // °C
  #relativeHumd = 0; // %
  #velocity = 0;     // ms
  #soilMoisture = 0; // mm
  #snowHeight = 0;   // cm
  #airQuality = 0;   // AQI
  #waterTemperature = 0;
  #rainRate = 0;
  #rainHistory = [];
  #rainBucketWaterMm = 0;
  #rainTipHistory = [];
  #rainIntervalMm = 0;
  #rainIntervalTips = 0;
  #lastRainMeasurementIteration;
  #hourlyRainTotal = 0;
  #dailyRainTotal = 0;
  #peakHourlyRainRate = 0;
  #rainDurationMinutes = 0;
  #nearSurfaceAirTemperature = 0;
  #previousSnowHeight = null;
  #snowDepthChangeCm = 0;
  #snowDepthChangeHistory = [];
  #snowDepthChangeLastHourCm = 0;
  #cloudCoverFraction = 0;
  #cloudOktas = 0;
  #cloudCeilingMeters = null;
  #skyCondition = 'CLR';
  #weatherIconElement;
  #textColor = '#ffffff';
  #lastCanvasPaintMs = 0; // station canvases repaint at ~10 Hz, not every frame

  #netIRpow = 0;
  #solarPower = 0;

  #chartCanvas;
  #historyChart;

  #displaySunAndIRPower;


  constructor(xIn, yIn)
  {
    this.#x = Math.floor(xIn);
    this.#y = Math.floor(yIn);
    this.#lastRainMeasurementIteration = iterNum;
    this.#mainDiv = document.createElement('div');
    this.#mainDiv.className = 'weather-station';
    this.#canvas = document.createElement('canvas');
    this.#canvas.className = 'weather-station-display';
    this.#mainDiv.appendChild(this.#canvas);
    this.#menuHint = document.createElement('div');
    this.#menuHint.className = 'weather-station-menu-hint';
    this.#menuHint.setAttribute('aria-hidden', 'true');
    this.#menuHint.innerHTML = `
      <div class="scroll-downs" aria-hidden="true">
        <div class="mousey"><div class="scroller"></div></div>
      </div>
      <span>Scroll to change menus</span>
    `;
    this.#mainDiv.appendChild(this.#menuHint);
    this.#stationMarker = document.createElement('div');
    this.#stationMarker.className = 'weather-station-marker';
    this.#stationMarker.setAttribute('aria-hidden', 'true');
    this.#stationMarker.style.left = this.#width / 2 + 'px';
    this.#mainDiv.addEventListener('mouseenter', () => this.#mainDiv.classList.add('is-hovered'));
    this.#mainDiv.addEventListener('mouseleave', () => this.#mainDiv.classList.remove('is-hovered'));
    this.#weatherIconElement = document.createElement('img');
    this.#weatherIconElement.alt = '';
    this.#weatherIconElement.setAttribute('aria-hidden', 'true');
    this.#stationMarkerLabel = document.createElement('span');
    this.#stationMarkerLabel.textContent = 'St ' + this.#id;
    this.#stationMarker.append(this.#weatherIconElement, this.#stationMarkerLabel);
    this.#mainDiv.appendChild(this.#stationMarker);
    getWeatherStationLayer().appendChild(this.#mainDiv);
    this.#canvas.height = this.#height;
    this.#canvas.width = this.#width;

    this.#mainDiv.style.position = 'absolute';
    this.#mainDiv.style.width = '0px';
    this.#mainDiv.style.height = '0px';
    this.#mainDiv.style.setProperty('--weather-station-width', this.#width + 'px');
    this.#mainDiv.style.setProperty('--weather-station-height', this.#height + 'px');

    this.#c = this.#canvas.getContext('2d');

    this.#canvas.style.position = 'absolute';
    this.#canvas.style.zIndex = 1; // z-index
    this.#canvas.style.width = this.#width + 'px';
    this.#canvas.style.height = this.#height + 'px';
    this.#canvas.style.maxWidth = 'none';
    this.#canvas.style.transform = 'none';
    this.#canvas.style.pointerEvents = 'auto';

    this.#displaySunAndIRPower = false;

    let thisObj = this;
    this.#canvas.addEventListener('mousedown', function(event) {
      if (event.button == 0) {     // left mouse button
        if (guiControls.tool == 'TOOL_STATION') {
          thisObj.destroy();       // remove weather station
          event.stopPropagation(); // prevent mousedown on body from firing
        } else {
          if (guiControls.dayNightCycle == true) {
            thisObj.#chartCanvas.style.display = (thisObj.#chartCanvas.style.display == 'none') ? 'block' : 'none'; // toggle visibility of chart canvas
          }
        }
      } else if (event.button == 2) {                                   // right mouse button
        thisObj.#displaySunAndIRPower = !thisObj.#displaySunAndIRPower; // toggle display of radiation flux
      }
    });

    this.#canvas.addEventListener('contextmenu', function(event) { event.preventDefault(); }); // Prevent the browser's context menu from appearing
    this.#mainDiv.addEventListener('wheel', function(event) {
      if (event.deltaY == 0)
        return;
      event.preventDefault();
      event.stopPropagation();
      thisObj.#scrollMenu(event.deltaY);
    }, {passive : false});

    this.createChartJSCanvas();
  }

  createChartJSCanvas()
  {
    this.#chartCanvas = document.createElement('canvas');

    this.#mainDiv.appendChild(this.#chartCanvas);

    const ctx = this.#chartCanvas.getContext('2d');

    this.#chartCanvas.height = 400;
    this.#chartCanvas.width = 500;

    let style = this.#chartCanvas.style;

    style.marginTop = '100px';
    style.pointerEvents = 'auto';

    style.position = 'relative';

    style.left = '-200px';

    style.display = 'none'; // hide initially


    this.#historyChart = new Chart(ctx, {
      type : 'line',
      data : {
        labels : [], // Time-based labels
        datasets : [
          {
            label : 'Temperature',
            data : [],
            backgroundColor : 'rgba(255, 0, 0, 0.9)',
            borderColor : 'rgba(255, 0, 0, 1)',
            radius : 0,
            borderWidth : 1,
            fill : false,
          },
          {
            label : 'Dew Point',
            data : [],
            backgroundColor : '#00FFFF',
            borderColor : '#00FFFF',
            radius : 0,
            borderWidth : 1,
            fill : false,
          },
          {label : 'Wind Speed', data : [], backgroundColor : '#AAAAAA', borderColor : '#AAAAAA', radius : 0, borderWidth : 1, fill : false, hidden : true},                            //
          {label : 'Air Quality', data : [], backgroundColor : '#803c00', borderColor : '#803c00', radius : 0, borderWidth : 1, fill : false, hidden : true},                           //
          {label : 'Precipitation', data : [], backgroundColor : '#0055FF', borderColor : '#0055FF', radius : 0, borderWidth : 1, fill : false, hidden : true, reallyHidden : true},    //
          {label : 'Snow Height', data : [], backgroundColor : '#FFFFFF', borderColor : '#FFFFFF', radius : 0, borderWidth : 1, fill : false, hidden : true, reallyHidden : true},      //
          {label : 'Water Temperature', data : [], backgroundColor : '#406cff', borderColor : '#406cff', radius : 0, borderWidth : 1, fill : false, hidden : true, reallyHidden : true} //
        ]
      },
      options : {
        scales : {
          x : {
            type : 'time', // Set the x-axis to use a time scale
            time : {unit : 'minute', tooltipFormat : 'HH:mm'},
            title : {
              display : true,
              color : 'white' // Make sure title color is white
            },
            ticks : {
              color : 'white' // White color for the x-axis labels
            },
            grid : {
              color : 'rgba(255, 255, 255, 0.2)' // Optional: light white for grid lines
            }
          },
          y : {
            beginAtZero : false, // Start the y-axis at 0
            ticks : {
              color : 'white'    // White color for the y-axis labels
            },
            title : {
              display : true,
              color : 'white' // Make sure title color is white
            },
            grid : {
              color : 'rgba(255, 255, 255, 0.2)' // Optional: light white for grid lines
            }
          }
        },
        plugins : {
          legend : {
            display : true,
            labels : {
              color : 'white', // White color for legend text
              font : {
                size : 14,
                family : 'Segoe UI'
              },
              filter : function(item, chart) { return !chart.datasets[item.datasetIndex].reallyHidden; }
            }
          }
        },
        responsive : false, // Auto rescale on canvas resize
        maintainAspectRatio : false,
        animation : false,  // Disables all animations
        font : {family : 'Segoe UI'},
        normalized : true
        // parsing : false
      }
    });
  }

  updateChartJS() // add newest measurement to chart
  {
    if (this.#historyChart) {
      this.#historyChart.data.datasets[0].data.push(convertTempToSelectedUnit(this.#temperature));
      this.#historyChart.data.datasets[1].data.push(convertTempToSelectedUnit(this.#dewpoint));
      this.#historyChart.data.datasets[2].data.push(convertVelocityToSelectedUnit(this.#velocity));
      this.#historyChart.data.datasets[3].data.push(this.#airQuality);

      if (this.#isOnLand) {
        this.#historyChart.data.datasets[4].data.push(guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL' ? mmToIn(this.#soilMoisture) : this.#soilMoisture);
        this.#historyChart.data.datasets[5].data.push(guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL' ? mmToIn(this.#snowHeight) : this.#snowHeight);
      } else if (this.#isOnWater) {
        this.#historyChart.data.datasets[6].data.push(convertTempToSelectedUnit(this.#waterTemperature));
      }

      this.#historyChart.data.labels.push(this.#time);

      if (this.#historyChart.data.labels.length > 60 * 24) { // max 24 hour history. Remove the oldest data and label
        this.#historyChart.data.labels.shift();
        this.#historyChart.data.datasets.forEach(dataSet => { dataSet.data.shift(); });
      }

      if (guiControls.dayNightCycle == true) {
        if (this.#chartCanvas.style.display != 'none') // only update if visible
          this.#historyChart.update();
      } else {
        this.#chartCanvas.style.display = 'none';
      }
    }
  }

  clearChart()
  {
    this.#historyChart.data.datasets.forEach(dataSet => { dataSet.data = []; });
    this.#historyChart.data.labels = [];
    this.#historyChart.update();
  }

  destroy()
  {
    disposeSceneContrast(this);
    this.#historyChart.destroy();
    this.#mainDiv.remove();
    let index = weatherStations.indexOf(this);
    if (index >= 0)
      weatherStations.splice(index, 1);
  }

  measure(measurements = null)
  {
    let baseTextureValues;
    let waterTextureValues;
    let lightTextureValues;
    let baseRow0Offset;
    let baseRow1Offset;
    let baseRow2Offset;
    let waterRow0Offset;
    let waterRow1Offset;
    let lightPixelOffset;
    if (measurements) {
      baseTextureValues = measurements.baseData;
      waterTextureValues = measurements.waterData;
      lightTextureValues = measurements.lightData;
      baseRow0Offset = measurements.baseRow0Offset;
      baseRow1Offset = measurements.baseRow1Offset;
      baseRow2Offset = measurements.baseRow2Offset;
      waterRow0Offset = baseRow0Offset;
      waterRow1Offset = baseRow1Offset;
      lightPixelOffset = baseRow1Offset;
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
      gl.readBuffer(gl.COLOR_ATTACHMENT0); // basetexture
      const baseRow0Y = Math.max(0, this.#y - 1);
      const baseRow1Y = this.#y;
      const baseRow2Y = Math.min(sim_res_y - 1, this.#y + 1);
      const baseStartY = baseRow0Y;
      const baseEndY = baseRow2Y;
      baseTextureValues = new Float32Array(4 * (baseEndY - baseStartY + 1));
      gl.readPixels(this.#x, baseStartY, 1, baseEndY - baseStartY + 1, gl.RGBA, gl.FLOAT, baseTextureValues);
      baseRow0Offset = (baseRow0Y - baseStartY) * 4;
      baseRow1Offset = (baseRow1Y - baseStartY) * 4;
      baseRow2Offset = (baseRow2Y - baseStartY) * 4;

      gl.readBuffer(gl.COLOR_ATTACHMENT1); // watertexture
      const waterStartY = baseRow0Y;
      const waterEndY = baseRow1Y;
      waterTextureValues = new Float32Array(4 * (waterEndY - waterStartY + 1));
      gl.readPixels(this.#x, waterStartY, 1, waterEndY - waterStartY + 1, gl.RGBA, gl.FLOAT, waterTextureValues);
      waterRow0Offset = (baseRow0Y - waterStartY) * 4;
      waterRow1Offset = (baseRow1Y - waterStartY) * 4;

      gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_0);
      gl.readBuffer(gl.COLOR_ATTACHMENT0); // light texture
      lightTextureValues = new Float32Array(4);
      gl.readPixels(this.#x, this.#y, 1, 1, gl.RGBA, gl.FLOAT, lightTextureValues);
      lightPixelOffset = 0;
    }

    let T = potentialToRealT(readRgbaChannel(baseTextureValues, baseRow1Offset, 3), this.#y); // temperature in kelvin

    this.#temperature = KtoC(T);
    this.#nearSurfaceAirTemperature = this.#temperature;
    this.#velocity = rawVelocityTo_ms(Math.hypot(
      readRgbaChannel(baseTextureValues, baseRow2Offset, 0),
      readRgbaChannel(baseTextureValues, baseRow1Offset, 1)
    ));

    if (readRgbaChannel(waterTextureValues, waterRow1Offset, 0) > 1000.) { // is not air
      this.destroy();                        // remove weather station
      return;
    }

    if (readRgbaChannel(waterTextureValues, waterRow0Offset, 0) > 1001.5) { // water wall
      this.#waterTemperature = KtoC(readRgbaChannel(baseTextureValues, baseRow0Offset, 3));
    } else {
      this.#waterTemperature = -100.;
    }

    this.#dewpoint = KtoC(dewpoint(readRgbaChannel(waterTextureValues, waterRow1Offset, 0)));

    if (guiControls.realDewPoint) {
      this.#dewpoint = Math.min(this.#temperature, this.#dewpoint);
    }

    this.#relativeHumd = relativeHumd(T, readRgbaChannel(waterTextureValues, waterRow1Offset, 0));
    if (guiControls.realDewPoint) {
      this.#relativeHumd = Math.min(this.#relativeHumd, 100.0);
    }


    if (readRgbaChannel(waterTextureValues, waterRow0Offset, 0) > 1000.5 && readRgbaChannel(waterTextureValues, waterRow0Offset, 0) < 1001.5) { // on land surface
      this.#soilMoisture = readRgbaChannel(waterTextureValues, waterRow0Offset, 2);
      this.#snowHeight = readRgbaChannel(waterTextureValues, waterRow0Offset, 3);

      if (!this.#isOnLand) {
        this.clearChart();
        this.#isOnLand = true;
        this.#isOnWater = false;
        this.#historyChart.data.datasets[4].reallyHidden = false;
        this.#historyChart.data.datasets[5].reallyHidden = false;
        this.#historyChart.data.datasets[6].reallyHidden = true;
      }

    } else if (readRgbaChannel(waterTextureValues, waterRow0Offset, 0) > 1001.5) { // on water surface
      if (!this.#isOnWater) {
        this.clearChart();
        this.#isOnWater = true;
        this.#isOnLand = false;
        this.#historyChart.data.datasets[4].reallyHidden = true;
        this.#historyChart.data.datasets[5].reallyHidden = true;
        this.#historyChart.data.datasets[6].reallyHidden = false;
      }
    } else { // in air
      if (this.#isOnLand || this.#isOnWater) {
        this.clearChart();
        this.#isOnLand = false;
        this.#isOnWater = false;
        this.#soilMoisture = 0;
        this.#snowHeight = 0;
        this.#waterTemperature = -10.0;
        this.#historyChart.data.datasets[4].reallyHidden = true;
        this.#historyChart.data.datasets[5].reallyHidden = true;
        this.#historyChart.data.datasets[6].reallyHidden = true;
      }
    }


    this.#airQuality = readRgbaChannel(waterTextureValues, waterRow1Offset, 3) * 300.0; // read smoke

    this.#netIRpow = readRgbaChannel(lightTextureValues, lightPixelOffset, 2) - readRgbaChannel(lightTextureValues, lightPixelOffset, 3); // IR_DOWN - IR_UP
    // this.#netIRpow = lightTextureValues[1] / 0.000002; // or calculate from NET_HEATING

    let directSunlight = Math.max(readRgbaChannel(lightTextureValues, lightPixelOffset, 0) * Math.sin(guiControls.sunAngle * degToRad), 0.0);

    this.#solarPower = directSunlight;

    this.#snowDepthChangeCm = this.#previousSnowHeight === null || !this.#isOnLand ?
      0 : this.#snowHeight - this.#previousSnowHeight;
    this.#previousSnowHeight = this.#isOnLand ? this.#snowHeight : null;
    this.#snowDepthChangeHistory.push({iteration : iterNum, changeCm : this.#snowDepthChangeCm});
    const hourAgo = iterNum - 1 / timePerIteration;
    while (this.#snowDepthChangeHistory.length &&
        this.#snowDepthChangeHistory[0].iteration <= hourAgo)
      this.#snowDepthChangeHistory.shift();
    this.#snowDepthChangeLastHourCm = this.#snowDepthChangeHistory.reduce(
      (total, sample) => total + sample.changeCm, 0
    );
    this.#time = simDateTime.toISOString();
    this.updateChartJS(); // update chart
  }

  measureRain(rainSamples = null)
  {
    let totalRainDeposition = 0;
    let sampledCells = 0;
    if (guiControls.enablePrecipitation && rainSamples) {
      const { prefixes, xStart, width, yStart, height } = rainSamples;
      const requestedRadius = Math.ceil(2500 / cellHeight);
      const radius = guiControls.wrapHorizontally ?
        Math.min(requestedRadius, Math.floor((sim_res_x - 1) / 2)) : Math.max(1, requestedRadius);
      for (let dy = -radius; dy <= radius; dy++) {
        const y = this.#y + dy;
        if (y < yStart || y >= yStart + height)
          continue;

        const halfWidth = Math.floor(Math.sqrt(radius * radius - dy * dy));
        const leftX = this.#x - halfWidth;
        const rightX = this.#x + halfWidth;
        const rowStart = (y - yStart) * (width + 1);
        if (guiControls.wrapHorizontally) {
          if (leftX < 0 || rightX >= sim_res_x) {
            const wrappedLeftX = mod(leftX, sim_res_x);
            const wrappedRightX = mod(rightX, sim_res_x);
            totalRainDeposition += prefixes[rowStart + width] - prefixes[rowStart + wrappedLeftX];
            totalRainDeposition += prefixes[rowStart + wrappedRightX + 1];
          } else {
            totalRainDeposition += prefixes[rowStart + rightX - xStart + 1] - prefixes[rowStart + leftX - xStart];
          }
          sampledCells += halfWidth * 2 + 1;
        } else {
          const clippedLeftX = Math.max(leftX, 0);
          const clippedRightX = Math.min(rightX, sim_res_x - 1);
          if (clippedLeftX <= clippedRightX) {
            totalRainDeposition += prefixes[rowStart + clippedRightX - xStart + 1] - prefixes[rowStart + clippedLeftX - xStart];
            sampledCells += clippedRightX - clippedLeftX + 1;
          }
        }
      }
    }

    const elapsedIterations = Math.max(0, iterNum - this.#lastRainMeasurementIteration);
    const elapsedHours = elapsedIterations * timePerIteration;
    const intervalMinutes = elapsedHours * 60;
    this.#lastRainMeasurementIteration = iterNum;
    const intervalMm = sampledCells ?
      totalRainDeposition / sampledCells * depositionMassToWaterMm : 0;
    this.#rainIntervalMm = Number.isFinite(intervalMm) && intervalMm > 0 ? intervalMm : 0;
    const bucketWaterMm = this.#rainBucketWaterMm + this.#rainIntervalMm;
    this.#rainIntervalTips = Math.floor((bucketWaterMm + 1e-9) / rainGaugeBucketCapacityMm);
    this.#rainBucketWaterMm = Math.max(0, bucketWaterMm - this.#rainIntervalTips * rainGaugeBucketCapacityMm);
    if (this.#rainIntervalTips > 0)
      this.#rainTipHistory.push({iteration : iterNum, tips : this.#rainIntervalTips});
    const rateWindowIterations = rainGaugeRateWindowMinutes / 60 / timePerIteration;
    while (this.#rainTipHistory.length &&
        iterNum - this.#rainTipHistory[0].iteration > rateWindowIterations)
      this.#rainTipHistory.shift();
    const recentTips = this.#rainTipHistory.reduce((total, sample) => total + sample.tips, 0);
    this.#rainRate = recentTips * rainGaugeBucketCapacityMm /
      (rainGaugeRateWindowMinutes / 60);

    this.#rainHistory.push({
      iteration : iterNum,
      rate : elapsedHours > 0 ? this.#rainIntervalMm / elapsedHours : 0,
      millimeters : this.#rainIntervalMm,
      intervalMinutes,
      measurable : this.#rainIntervalMm >= rainGaugeMeasurableIntervalMm
    });
    const iterationsPerDay = 24 / timePerIteration;
    const oldestIteration = iterNum - iterationsPerDay;
    while (this.#rainHistory.length && this.#rainHistory[0].iteration < oldestIteration)
      this.#rainHistory.shift();

    this.#hourlyRainTotal = 0;
    this.#dailyRainTotal = 0;
    this.#peakHourlyRainRate = 0;
    this.#rainDurationMinutes = 0;
    const hourAgo = iterNum - 1 / timePerIteration;
    let measuringContinuousRain = true;
    for (let i = this.#rainHistory.length - 1; i >= 0; i--) {
      const sample = this.#rainHistory[i];
      this.#dailyRainTotal += sample.millimeters;
      if (sample.iteration > hourAgo) {
        this.#hourlyRainTotal += sample.millimeters;
        this.#peakHourlyRainRate = Math.max(this.#peakHourlyRainRate, sample.rate);
      }

      if (measuringContinuousRain) {
        if (sample.measurable)
          this.#rainDurationMinutes += sample.intervalMinutes;
        else
          measuringContinuousRain = false;
      }
    }
  }

  getXpos() { return this.#x; }

  getYpos() { return this.#y; }

  calculateOverheadClouds(waterColumnData, wallColumnData, width, height, stationLocalX, surfaceY, cellHeightMeters)
  {
    const fovRadius = stationCloudCoverRadiusCells;
    const cloudWaterThreshold = 0.05;
    let totalCloudCover = 0;
    let totalLines = 0;
    let lowestBaseMeters = null;

    if (waterColumnData && wallColumnData && Number.isInteger(width) && width > 0 &&
        Number.isInteger(height) && height > 0 &&
        Number.isInteger(stationLocalX) && Number.isInteger(surfaceY) &&
        Number.isFinite(cellHeightMeters) && cellHeightMeters > 0 &&
        waterColumnData.length >= width * height * 4 &&
        wallColumnData.length >= width * height * 4) {
      for (let dx = -fovRadius; dx <= fovRadius; dx++) {
        let colX = stationLocalX + dx;
        if (guiControls.wrapHorizontally) {
          colX = mod(colX, width);
        } else if (colX < 0 || colX >= width) {
          continue;
        }

        totalLines++;
        let lineTransmission = 1;
        for (let y = Math.max(0, surfaceY + 1); y < height; y++) {
          const pixelOffset = (y * width + colX) * 4;
          if (wallColumnData[pixelOffset + 1] === 0)
            continue;
          const cloudLiquidWater = waterColumnData[pixelOffset + 1];
          if (Number.isFinite(cloudLiquidWater) && cloudLiquidWater >= cloudWaterThreshold) {
            const cloudDensity = cloudLiquidWater * 13.6;
            lineTransmission /= 1 + cloudDensity;
            const baseAlt = (y - surfaceY) * cellHeightMeters;
            if (lowestBaseMeters === null || baseAlt < lowestBaseMeters) {
              lowestBaseMeters = baseAlt;
            }
          }
        }
        totalCloudCover += 1 - lineTransmission;
      }
    }

    this.#cloudCoverFraction = totalLines > 0 ? totalCloudCover / totalLines : 0;
    this.#cloudOktas = Math.round(this.#cloudCoverFraction * 8);
    this.#cloudCeilingMeters = lowestBaseMeters;

    if (this.#cloudOktas === 0)
      this.#skyCondition = 'CLR';
    else if (this.#cloudOktas <= 2)
      this.#skyCondition = 'FEW';
    else if (this.#cloudOktas <= 4)
      this.#skyCondition = 'SCT';
    else if (this.#cloudOktas <= 7)
      this.#skyCondition = 'BKN';
    else
      this.#skyCondition = 'OVC';
  }

  setHidden(hidden)
  {
    this.#mainDiv.style.display = hidden ? 'none' : 'block';
    this.#chartCanvas.style.display = 'none'; // hide charts
  }

  #scrollMenu(deltaY)
  {
    if (deltaY !== 0) {
      this.#menuPage = 1 - this.#menuPage;
      this.#lastCanvasPaintMs = 0; // flip pages immediately, don't wait out the repaint throttle
    }
  }

  updateCanvas()
  {
    let screenX = simToScreenX(this.#x) - this.#width / 2;
    let screenY = simToScreenY(this.#y) - this.#height;

    // Writing the same left/top/color strings every frame invalidated style
    // for every marker; skip the DOM writes entirely when the camera and the
    // contrast colour are unchanged.
    const markerKey = screenX + '|' + screenY;
    if (markerKey !== this.#lastMarkerStyleKey) {
      this.#mainDiv.style.left = screenX + 'px';
      this.#mainDiv.style.top = screenY + 'px';
      this.#lastMarkerStyleKey = markerKey;
    }
    this.#textColor = getSceneContrastTextColor(screenX + this.#width / 2, screenY + this.#height * 0.4, this);
    if (this.#textColor !== this.#lastMarkerColor) {
      this.#stationMarkerLabel.style.color = this.#textColor;
      this.#menuHint.dataset.contrast = this.#textColor == '#111820' ? 'dark' : 'light';
      this.#lastMarkerColor = this.#textColor;
    }

    // The marker position above has to track the camera every frame, but the
    // canvas repaint below (clearRect + text + layout of ~a dozen fillText
    // calls per station) does not need to run more often than the values it
    // shows — the station data itself is measured about once per second.
    const nowMs = performance.now();
    if (this.#lastCanvasPaintMs && nowMs - this.#lastCanvasPaintMs < 100)
      return;
    this.#lastCanvasPaintMs = nowMs;
    // this.#canvas.style.left = screenX + 'px';
    // this.#canvas.style.top = screenY + 'px';
    let c = this.#c;
    c.clearRect(0, 0, this.#width, this.#height);
    c.fillStyle = '#00000000';
    c.fillRect(0, 0, this.#width, this.#height);

    const useImperialRainUnits = guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL';
    const convertRainAmount = amount => useImperialRainUnits ? amount * 0.0393701 : amount;
    const rainAmountUnit = useImperialRainUnits ? 'in' : 'mm';
    const rainRateUnit = useImperialRainUnits ? 'in/h' : 'mm/h';
    const roundedRainDurationMinutes = Math.round(this.#rainDurationMinutes);
    const durationHours = Math.floor(roundedRainDurationMinutes / 60);
    const durationMinutes = roundedRainDurationMinutes % 60;
    const cloudText = Math.round(this.#cloudCoverFraction * 100) + '% (' + this.#skyCondition + ')' +
      (this.#cloudCeilingMeters === null ? ' (No ceiling)' : ' @ ' + printAltitude(this.#cloudCeilingMeters));
    const iconPath = 'resources/icons/weather/' + this.getWeatherIcon() + '.svg';
    if (this.#weatherIconElement.getAttribute('src') != iconPath)
      this.#weatherIconElement.src = iconPath;

    const weatherDetails = [];
    if (this.#displaySunAndIRPower) {
      weatherDetails.push(
        ['Relative humidity', this.#relativeHumd.toFixed(1) + ' %'],
        ['Solar radiation', this.#solarPower.toFixed(1) + ' W/m²'],
        ['Net IR radiation', this.#netIRpow.toFixed(1) + ' W/m²']
      );
    } else {
      weatherDetails.push(
        ['Dew point', printTemp(this.#dewpoint)],
        ['Wind', printVelocity(this.#velocity)]
      );
      if (this.#soilMoisture > 0)
        weatherDetails.push(['Soil moisture', printSoilMoisture(this.#soilMoisture)]);
      else if (this.#waterTemperature > -1)
        weatherDetails.push(['Water temperature', printTemp(this.#waterTemperature)]);
      if (this.#snowHeight > 0)
        weatherDetails.push(['Snow depth', printSnowHeight(this.#snowHeight)]);
    }
    weatherDetails.push(['Sky', cloudText]);
    const rainDetails = [
      ['Last hour', convertRainAmount(this.#hourlyRainTotal).toFixed(2) + ' ' + rainAmountUnit],
      ['Last 24 hours', convertRainAmount(this.#dailyRainTotal).toFixed(2) + ' ' + rainAmountUnit],
      ['Raining', durationHours + 'h ' + durationMinutes + 'm'],
      ['Peak 1-hour rate', convertRainAmount(this.#peakHourlyRainRate).toFixed(2) + ' ' + rainRateUnit],
      ['Sky', cloudText]
    ];
    const drawMenuPage = (page, offsetY) => {
      c.save();
      c.beginPath();
      c.rect(0, 0, this.#width, this.#height - 20);
      c.clip();
      c.translate(0, offsetY);
      c.font = '600 11px "Segoe UI", Tahoma, sans-serif';
      c.fillStyle = this.#textColor;
      c.shadowColor = 'transparent';
      c.shadowBlur = 0;
      const title = page == 0 ? 'Weather' : 'Rain';
      const details = page == 0 ? weatherDetails : rainDetails;
      const lineHeight = 9;
      const contentTop = 12;
      const drawFadedText = (text, x, y, font) => {
        const edgeFade = Math.min(clamp((y - 4) / 12, 0, 1), clamp((this.#height - 24 - y) / 12, 0, 1));
        if (edgeFade <= 0)
          return;
        c.globalAlpha = edgeFade;
        c.font = font;
        c.fillText(text, x, y, this.#width - 16);
      };
      const isWeatherPage = page == 0;
      const headlineValue = isWeatherPage
        ? printTemp(this.#temperature)
        : convertRainAmount(this.#rainRate).toFixed(2) + ' ' + rainRateUnit;
      c.textAlign = 'center';
      c.globalAlpha = 1;
      c.fillStyle = this.#textColor;
      c.shadowColor = 'transparent';
      c.shadowBlur = 0;
      c.font = '600 16px "Segoe UI", Tahoma, sans-serif';
      c.fillText(headlineValue, this.#width / 2, contentTop + 25, this.#width - 24);
      drawFadedText(title, this.#width / 2, contentTop + 41, '600 10px "Segoe UI", Tahoma, sans-serif');
      details.forEach(([label, value], index) => {
        drawFadedText(label + ': ' + value, this.#width / 2, contentTop + 55 + index * lineHeight, '400 10px "Segoe UI", Tahoma, sans-serif');
      });
      c.restore();
    };

    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.globalAlpha = 1;
    drawMenuPage(this.#menuPage, 0);

    //  }
  }

  getWeatherIcon()
  {
    if (this.#snowDepthChangeCm > 0 && this.#nearSurfaceAirTemperature <= 0)
      return 'cloud-snow';
    if (this.#rainIntervalTips > 0)
      return 'cloud-rain';
    if (this.#skyCondition == 'OVC')
      return 'cloud';
    if (this.#skyCondition == 'BKN')
      return 'cloud-sun';
    if (this.#skyCondition == 'SCT' || this.#skyCondition == 'FEW')
      return 'cloud-sun';
    return this.#solarPower >= 100 ? 'sun' : this.#solarPower >= 5 ? 'cloud-sun' : 'moon';
  }

}


let weatherStations = []; // array holding all weather stations

// Lightning rods. The Lightning Rod tool plants one of these masts on the
// terrain; clicking the open sky does nothing. Each rod is { x, y } in
// normalized sim coordinates, where y is the height of the terrain surface it
// stands on. Rods belong to the running simulation, so they are
// cleared whenever a new simulation (or a save file) is loaded.
// The shared mast list also carries the Vapor Generators (the Vapor Generator
// tool): rods tagged isVapor render as vent stacks and emit water vapour
// instead of collecting lightning, so the two tools share placement code but
// stay separate in the UI.
let lightningRods = [];
let lightningRodsVersion = 0;
let lightningRodCaptures = 0;
let tornadoes = [];               // active tornadoes; uploadTornadoUniforms ships them to the GPU each frame.
                                  // Each vortex's GPU locations are cached per-program inside the uploader (init scope).

// Persistent, user-placed severe-weather cells. These are simulation forcings,
// not merely labels: the boundary pass samples this small event table every
// iteration. Derecho cells carry a sustained horizontal jet and vertical shear;
// microburst cells carry a bounded downdraft and near-surface outflow.
const MAX_SEVERE_WEATHER = 8;
let severeWeatherEvents = [];
let severeWeatherVersion = 0;
let severeWeatherIdCounter = 0;
const severeWeatherStatus = { placed : '0' };
function hasActiveSevereWeather()
{
  return typeof severeWeatherEvents !== 'undefined' && severeWeatherEvents.some(event =>
    Number.isFinite(event.strengthRaw) && Math.abs(event.strengthRaw) > 0.00001);
}
function updateSevereWeatherStatus()
{
  const derechos = severeWeatherEvents.filter(event => event.kind === 'derecho').length;
  const microbursts = severeWeatherEvents.length - derechos;
  severeWeatherStatus.placed = severeWeatherEvents.length + ' (' + derechos + ' derecho' +
    (derechos === 1 ? '' : 's') + ', ' + microbursts + ' microburst' + (microbursts === 1 ? '' : 's') + ')';
}
// Tornado bookkeeping — declared at file scope so setupDatGui (which runs
// before the tool placement functions in loadData) can render the counter.
const MAX_TORNADOES = 4;
const TORNADO_SCAN_INTERVAL = 480;   // formation scan runs about every 138 in-game seconds (0.288 s/iteration)
const TORNADO_SCAN_LOOKAHEAD = 42;   // cells above the ground searched for cloud
// A tornadic mesocyclone rotates coherently through the whole lowest layer of
// the storm: the same sign of vorticity everywhere. Random turbulence does not;
// it cancels out in the signed sum. This gate rejects noise that happens to sit
// above the absolute-rotation bar. Scale-free (0..1); 0.38 asks for the coherent
// part to dominate roughly two-fifths of the absolute swirl.
const TORNADO_COHERENCE_MIN = 0.38;
// Genesis needs a breather between auto-placed funnels. Without one, every
// scan that sees a strong-enough storm births a new funnel almost immediately,
// so tornadoes were carpeting the map. ~3000 iterations is about 14.4 in-game
// minutes between automatic geneses (manual Tornado-tool placements are exempt).
const TORNADO_GENESIS_COOLDOWN = 3000; // iterations
// Vorticity slider value at which the formation bars and cooldown sit at their published baseline; the bars scale down and the cooldown scales down as the slider rises above it.
const TORNADO_VORTICITY_REFERENCE = 0.005;
// Real tornadoes are short-lived: a median of minutes, almost never an hour.
// Each funnel rolls its own lifespan at spawn, around ~9.5 in-game minutes,
// and ropes out over the last quarter of its life. Manual placements age too.
const TORNADO_BASE_LIFESPAN = 2000;   // iterations (0.288 in-game seconds each) ~ 9.6 in-game minutes
const TORNADO_LIFESPAN_SPREAD = 0.35; // ±35% per funnel, rolled at spawn
// A short residual window lets the last of the rope-out decay naturally, but
// gives every funnel a hard upper bound even if a storm keeps feeding it.
const TORNADO_DISSIPATION_TAIL = 240;
const tornadoStatus = { placed : '0' };
let tornadoIdCounter = 0;
let lastTornadoScanIteration = -1e9;
let lastTornadoGenesisIteration = -1e9;
// Fenced readback machinery for the formation scan and the per-funnel steering
// sample. Both used to issue synchronous gl.readPixels from inside the frame
// loop, which waits for every command the sim has queued -- a recurring stall
// on every device. The reads now go into PIXEL_PACK_BUFFERs behind a fence;
// the harvest runs on a later frame once the fence signals (see pollTornado*).
var tornadoScanReadback = { batch : null, syncCapable : true };
var tornadoSteerReadback = { batch : null, syncCapable : true };
// Tornado damage rating: a 4x1 GPU pass shades the strongest wind that reached
// trees, buildings, lightning rods, or generators for each funnel (see
// shaders/fragment/tornadoDamageShader.frag). Created in mainScript.
let tornadoDamageProgram = null;
let tornadoGate = null;
let tornadoMaxSurfaceRow = -1;
let tornadoScanPool = null;
let tornadoSteerPool = null;
let stationReadbackPool = null;
// How many frames may be in flight before the loop stops submitting.
//
// Two is the floor: a bounded backlog of one frame plus the frame being built. The
// ceiling exists because of what a measured profile showed on a phone (2026-12-20):
// 43.2 ms between *rendered* frames with 1.7 ms of CPU and 16.3 ms of GPU work in
// them, i.e. frames the app itself declined to render. The only thing that declines
// is this gate, and it declines whenever the oldest fence has not signalled yet - so
// on a device whose GPU pipeline takes longer than two display intervals (which is
// what a compositor sharing the GPU does) a hard two-frame window throws away display
// ticks nobody asked it to throw away.
//
// So the window is a window and not a constant: it widens a step each time the loop
// has to skip for want of a fence, and narrows a step for every second in which it
// did not have to. Backlog stays bounded (four frames at the very most, ~67 ms at
// 60 Hz) and the skip only happens when the GPU really is behind.
const MAX_IN_FLIGHT_GPU_FRAMES = 2;
const MAX_IN_FLIGHT_GPU_FRAMES_CEILING = 4;
let gpuFrameWindow = MAX_IN_FLIGHT_GPU_FRAMES;
let gpuFrameWindowSkips = 0;        // this second
let gpuFrameWindowSkipsTotal = 0;
let gpuFrameFences = [];

// Whether the GPU still had work in flight when this frame started.
//
// Every GPU->CPU download here (getBufferSubData on a staging buffer, or readPixels into
// client memory) is a driver pipeline flush, not a copy: an on-device profile of this app
// (2026-12-13, phone) measured the lightning slot download at 4.4 ms median and **74.2 ms
// max**, with the fence already ALREADY_SIGNALED - the stall was inside the driver call,
// waiting for the frame that was still queued. That is the "harsh spike on every strike":
// each strike asks for one slot readback, and the download landed on a frame whose own
// work was still in flight.
//
// The fix is to download only when nothing is queued. gpuQueueBusy is set at the top of
// each frame from the fence list, before that frame submits any work, so a false value
// means every earlier frame has completed and the driver has nothing to flush.
//
// Starvation guard: on a device where the GPU is *always* a frame behind, deferring
// forever would silently stop thunder, camera shake and rod captures. After
// GPU_DOWNLOAD_STARVE_FRAMES consecutive deferred frames one shared retry is allowed
// through, then a fresh deferral window starts - a late hitch beats a missing feature,
// without turning a permanently busy GPU into a synchronous poll on every tick.
const GPU_DOWNLOAD_STARVE_FRAMES = 4;
let gpuQueueBusy = false;
let gpuDownloadDeferralFrames = 0;
let gpuDownloadDeferralsTotal = 0;
let gpuDownloadForcedTotal = 0;
let gpuDeferralLoggedThisFrame = false;
let gpuDownloadForcedThisFrame = false;

function gpuDownloadsDeferred()
{
  if (!gpuQueueBusy) {
    gpuDownloadDeferralFrames = 0; // the GPU caught up: nothing is starving
    gpuDownloadForcedThisFrame = false;
    return false;
  }
  // Every consumer in one animation-frame pass must make the same decision. In
  // particular, a forced retry must not be consumed by the first poller while
  // the remaining pollers start downloading again on the next call. Clear the
  // forced marker when starting a new busy decision as well as at the frame
  // boundary, so a gate used by a non-draw caller cannot inherit an old retry.
  if (!gpuDeferralLoggedThisFrame)
    gpuDownloadForcedThisFrame = false;
  if (gpuDeferralLoggedThisFrame)
    return !gpuDownloadForcedThisFrame;
  gpuDeferralLoggedThisFrame = true;
  if (gpuDownloadDeferralFrames >= GPU_DOWNLOAD_STARVE_FRAMES) {
    // Allow one retry, then start a fresh deferral window. Returning false on
    // every later call would turn a permanently busy GPU into a per-tick poll
    // of queries and fences, which is itself a synchronous GPU round trip.
    gpuDownloadForcedTotal++;
    gpuDownloadForcedThisFrame = true;
    gpuDownloadDeferralFrames = 0;
    return false;
  }
  gpuDownloadDeferralFrames++;
  gpuDownloadDeferralsTotal++;
  return true;
}

// Delivered animation-frame callbacks, counted where they arrive (the top of draw())
// so a report can compare the tick rate the browser delivers with the rate the app
// actually renders. A gap between the two is the app's own doing; ticks below 60 mean
// the display or the browser is the limit.
let rafTickCount = 0;
let lastRafTickCount = 0;
let rafTicksPerSecond = 0;
let gpuWindowSkipsLastSecond = 0;
// Frames the frame-rate cap itself declined. Reported separately from the GPU window's
// skips, because "the app is dropping frames" is only diagnosable if the report says which
// gate dropped them.
let frameCapSkips = 0;
let frameCapSkipsTotal = 0;
let frameCapSkipsLastSecond = 0;
let frameCappingActive = false;

function widenGpuFrameWindow()
{
  if (gpuFrameWindow < MAX_IN_FLIGHT_GPU_FRAMES_CEILING)
    gpuFrameWindow++;
  gpuFrameWindowSkips++;
  gpuFrameWindowSkipsTotal++;
}

function narrowGpuFrameWindow()
{
  if (gpuFrameWindow > MAX_IN_FLIGHT_GPU_FRAMES)
    gpuFrameWindow--;
}

// Every WebGL query and fence status is answered synchronously through the GPU
// process, and each of those round trips can stall for milliseconds exactly when the
// GPU is busy - which, in a storm, is every frame. None of the answers is needed
// *this* frame: the three event predicates (lightning activity, precipitation
// feedback, bloom brightness) latch their result for later frames anyway, and the
// lightning event gate only decides whether a slot readback is worth requesting. So
// the probes are spread over a fixed cycle - at most one per rendered frame instead
// of three or four - which removes most of the per-frame round trips without changing
// what any of them decides.
const GPU_PROBE_SLOTS = 4;
function gpuProbeDue(slot)
{
  return frameNum % GPU_PROBE_SLOTS === slot;
}

// Always-on frame-interval ring for the Current Performance panel.
//
// The profiler's drop summary (docs/expensive-effects.md) only exists while
// ?gpuProfile=1 is on, which is no help to someone reporting "constant lag spikes"
// from a normal session. Sixty rendered frames is one second at 60 fps: enough to see
// whether the spikes are every frame, every second, or once per storm, and cheap
// enough to keep on. A gap longer than FRAME_INTERVAL_IGNORE_MS is a tab switch, a
// load stall or a debugger pause rather than a spike, and is not recorded.
const FRAME_INTERVAL_SAMPLES = 60;
const FRAME_INTERVAL_IGNORE_MS = 2000;
const frameIntervals = new Float64Array(FRAME_INTERVAL_SAMPLES);
let frameIntervalCount = 0;
let frameIntervalNext = 0;
let previousFrameTimestamp = -1;

// The interval the last recorded frame actually took, so the frame itself can tell whether
// it was one of the slow ones (the strike accounting in draw() reads this).
let lastRecordedFrameIntervalMs = 0;
function recordFrameInterval(frameTimestamp)
{
  const previous = previousFrameTimestamp;
  previousFrameTimestamp = frameTimestamp;
  lastRecordedFrameIntervalMs = 0;
  if (previous < 0 || !Number.isFinite(frameTimestamp))
    return;
  const interval = frameTimestamp - previous;
  if (!(interval > 0) || interval > FRAME_INTERVAL_IGNORE_MS)
    return;
  lastRecordedFrameIntervalMs = interval;
  frameIntervals[frameIntervalNext] = interval;
  frameIntervalNext = (frameIntervalNext + 1) % FRAME_INTERVAL_SAMPLES;
  if (frameIntervalCount < FRAME_INTERVAL_SAMPLES)
    frameIntervalCount++;
}

// Median, how many frames were more than 2x / 3x that median, and the worst frame.
// A steady 18 ms with one 240 ms frame and 18 ms with forty 45 ms frames are
// different bugs; the median alone cannot tell them apart.
function summariseFrameIntervals()
{
  const count = frameIntervalCount;
  if (count < 4)
    return null;
  const sorted = frameIntervals.slice(0, count).sort();
  const medianMs = sorted[Math.floor(count / 2)];
  if (!(medianMs > 0))
    return null;
  let over2x = 0;
  let over3x = 0;
  for (let i = 0; i < count; i++) {
    if (sorted[i] > medianMs * 2)
      over2x++;
    if (sorted[i] > medianMs * 3)
      over3x++;
  }
  return {samples : count, medianMs, over2x, over3x, worstMs : sorted[count - 1]};
}
// Tornadoes ride the steering wind like real funnels: a 1-column readback of
// the horizontal wind just below the parent cloud base refreshes every few
// iterations, and the funnel drifts with it until the next sample.
const TORNADO_WIND_INTERVAL = 60;   // ~17 simulation seconds between wind samples
const TORNADO_WIND_MIN_MS = 500;    // limit driver flushes even at high iteration rates
const TORNADO_SURFACE_INTERVAL = 240; // recheck stationary terrain; moved columns refresh immediately
const TORNADO_SCAN_MIN_MS = 4000;   // full-grid scans cannot flood the GPU readback queue
let lastTornadoScanTime = -Infinity;
const tornadoWindValues = new Float32Array(4);
var lastTornadoScanNote = '';
var lastLightningGeneratorScanIteration = -1e9;
const SUPER_LIGHTNING_ROD_REACH_MULT = 2.5;
const lightningRodStatus = { placed : '0 (0 hits)' };
const vaporGeneratorStatus = { placed : '0' };
const MAX_POWER_LINES = 64;
let powerLines = [];
let loadedPowerLines = [];
let powerLinesVersion = 0;
let lastPowerLineTip = null;
const powerLineStatus = { placed : '0 (0 faults)' };
let activeStormCells = [];
let activeMicrobursts = [];
var stormLabelScanReadback = { batch : null, syncCapable : true };
let lastStormScanIteration = -1e9;
let lastStormScanTime = -Infinity;

function updatePowerLineStatus()
{
  let spans = 0;
  let faults = 0;
  for (const p of powerLines) {
    if (p.y2 >= 0) spans++;
    if (p.state >= 0.5) faults++;
  }
  powerLineStatus.placed = powerLines.length + ' (' + spans + ' span' + (spans === 1 ? '' : 's') +
    (faults ? ', ' + faults + ' fault' + (faults === 1 ? '' : 's') : '') + ')';
}

function updateLightningRodStatus()
{
  let masts = 0;
  let vapor = 0;
  for (const rod of lightningRods) {
    if (rod.isVapor) vapor++;
    else masts++;
  }
  lightningRodStatus.placed = masts + ' (' + lightningRodCaptures + ' hits)';
  vaporGeneratorStatus.placed = String(vapor);
}

function createSaveDataArrayView(data, offset, ArrayType, count, label)
{
  const byteLength = ArrayType.BYTES_PER_ELEMENT * count;
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(byteLength) || byteLength < 0 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset + byteLength > data.byteLength)
    throw new Error(`The save file is incomplete or invalid (${label}).`);
  const byteOffset = data.byteOffset + offset;
  if (byteOffset % ArrayType.BYTES_PER_ELEMENT !== 0)
    throw new Error(`The save file is misaligned (${label}).`);
  // The inflated save buffer already owns all payload bytes. Typed-array views
  // avoid copying each multi-megabyte field before WebGL uploads it.
  return new ArrayType(data.buffer, byteOffset, count);
}

function inflateSaveOnMainThread(compressedData)
{
  return {data: window.pako.inflate(compressedData), wallFlags: null};
}

function inflateSaveData(compressedData)
{
  if (typeof Worker !== 'function')
    return Promise.resolve(inflateSaveOnMainThread(compressedData));

  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./workers/inflateSaveFile.worker.js?v=' + encodeURIComponent(APP_BUILD || 'dev'), document.baseURI));
    } catch (error) {
      // Blob/file restrictions can block workers on some hosts; retain the
      // original synchronous path as a compatibility fallback.
      try { resolve(inflateSaveOnMainThread(compressedData)); }
      catch (inflateError) { reject(inflateError); }
      return;
    }

    const finish = (callback, value) => {
      worker.terminate();
      callback(value);
    };
    worker.onmessage = event => {
      if (event.data && event.data.error) {
        // The original compressed bytes are still available for an exact
        // main-thread fallback if the worker could not initialize pako.
        try { finish(resolve, inflateSaveOnMainThread(compressedData)); }
        catch (error) { finish(reject, error); }
        return;
      }
      if (!(event.data && event.data.buffer instanceof ArrayBuffer)) {
        finish(reject, new Error('The save decompression worker returned invalid data.'));
        return;
      }
      const wallFlags = event.data.wallFlags;
      finish(resolve, {
        data: new Uint8Array(event.data.buffer),
        wallFlags: wallFlags && typeof wallFlags.hasFireOrBuiltWalls === 'boolean' &&
          typeof wallFlags.hasUrbanIndusWalls === 'boolean' && typeof wallFlags.hasRunwayWalls === 'boolean'
          ? wallFlags : null,
      });
    };
    worker.onerror = event => {
      event.preventDefault?.();
      try { finish(resolve, inflateSaveOnMainThread(compressedData)); }
      catch (error) { finish(reject, error); }
    };

    // Transfer a copy: if the worker fails to start, the original remains for
    // the fallback without duplicating the much larger decompressed payload.
    const transferBuffer = compressedData.buffer.slice(
      compressedData.byteOffset, compressedData.byteOffset + compressedData.byteLength);
    try {
      worker.postMessage(transferBuffer, [transferBuffer]);
    } catch (error) {
      try { finish(resolve, inflateSaveOnMainThread(compressedData)); }
      catch (inflateError) { finish(reject, inflateError); }
    }
  });
}

let simulationStartInProgress = false;

async function loadData()
{
  // Every path out of this function is a user decision, and a double-click
  // used to be one too: two clicks on Start (or on a save file whose picker
  // fires twice) ran two mainScript() in parallel, doubling every GPU
  // allocation and letting both runs fight over the same globals. One start
  // at a time; the button is disabled while it runs.
  if (simulationStartInProgress)
    return;
  simulationStartInProgress = true;
  const startButton = document.querySelector('#startBtn .main-menu-submit');
  if (startButton) {
    startButton.disabled = true;
    startButton.setAttribute('aria-busy', 'true');
  }
  // Last line of defense: startSimulationFromUserAction catches its own
  // failures, but if one ever slips through it must surface as the same
  // visible error — never as a silent, unhandled rejection.
  try {
    await startSimulationFromUserAction();
  } catch (error) {
    console.error('The simulation could not be initialized.', error);
    loadingBar?.remove();
    alert('The simulation could not be initialized: ' + (error instanceof Error ? error.message : String(error)));
  } finally {
    simulationStartInProgress = false;
    if (startButton) {
      startButton.disabled = false;
      startButton.removeAttribute('aria-busy');
    }
  }
}

async function startSimulationFromUserAction()
{
  // If the service worker swapped shells in the background (a new deploy went
  // live while this tab was open), starting now mixes this page's code with
  // the new shaders and textures. The reliable fix is a reload, and the user
  // asked to start — so reload once automatically. If we already reloaded for
  // this build and the versions still disagree (a stuck or failing worker),
  // start anyway rather than leave a dead button behind a modal the user
  // might never see; a slightly mixed boot beats a silent no-op.
  const shellVersion = await checkShellVersion();
  if (shellVersion && APP_BUILD && shellVersion !== APP_BUILD) {
    let reloaded = null;
    try {
      reloaded = sessionStorage.getItem('shellReloadOnce');
    } catch (error) { /* storage disabled: start anyway rather than block */ }
    if (reloaded !== shellVersion) {
      try {
        sessionStorage.setItem('shellReloadOnce', shellVersion);
      } catch (error) { /* storage disabled: the reload still happens below */ }
      console.warn('2D Weather Sandbox was updated in the background; reloading to start cleanly.');
      location.reload();
      return;
    }
    console.warn('The page is running build ' + APP_BUILD + ' but the service worker serves ' + shellVersion + '; starting anyway.');
  }

  const fileInput = document.getElementById('fileInput');
  const file = fileInput.files[0];

  if (!file) {
    sim_res_x = Number.parseInt(document.getElementById('simResSelX').value, 10);
    sim_res_y = Number.parseInt(document.getElementById('simResSelY').value, 10);
    sim_height = Number.parseInt(document.getElementById('simHeightSel').value, 10);
    const cellCount = sim_res_x * sim_res_y;
    if (!Number.isInteger(sim_res_x) || !Number.isInteger(sim_res_y) || !Number.isInteger(sim_height) ||
        sim_res_x < 100 || sim_res_x > 16000 || sim_res_y < 100 || sim_res_y > 500 ||
        sim_height < 5000 || sim_height > 15000 || cellCount % NUM_DROPLETS_DEVIDER != 0) {
      alert('Invalid simulation dimensions. Please choose valid resolution settings.');
      return;
    }

    NUM_DROPLETS = cellCount / NUM_DROPLETS_DEVIDER;
    SETUP_MODE = true;
    try {
      await setLoadingBar('Preparing new simulation');
      await mainScript(null);
    } catch (error) {
      console.error('The simulation could not be initialized.', error);
      loadingBar?.remove();
      alert('The simulation could not be initialized: ' + (error instanceof Error ? error.message : String(error)));
    }
    return;
  }

  await setLoadingBar('Reading save file');
  try {
    if (file.size < Uint32Array.BYTES_PER_ELEMENT)
      throw new Error('The file is too small to contain a valid save header.');

    const versionBuffer = await file.slice(0, Uint32Array.BYTES_PER_ELEMENT).arrayBuffer();
    const version = new DataView(versionBuffer).getUint32(0, true);
    const hasStructuredMetadata = version == saveFileVersionID || version == COMPATIBLE_SAVE_VERSION_V1;
    if (!hasStructuredMetadata && version != 1939327491) {
      alert('Incompatible file!');
      fileInput.value = '';
      loadingBar?.remove();
      return;
    }

    await loadingBar.set(2, 'Reading compressed simulation data');
    const compressedData = new Uint8Array(await file.slice(Uint32Array.BYTES_PER_ELEMENT).arrayBuffer());
    await new Promise(resolve => requestAnimationFrame(resolve));
    await loadingBar.set(3, 'Decompressing simulation data');
    await new Promise(resolve => requestAnimationFrame(resolve));
    const inflatedSave = await inflateSaveData(compressedData);
    const data = inflatedSave.data;
    await loadingBar.set(5, 'Restoring simulation grid and precipitation');
    await new Promise(resolve => requestAnimationFrame(resolve));
    let offset = 0;
    const readArray = (ArrayType, count, label) => {
      const values = createSaveDataArrayView(data, offset, ArrayType, count, label);
      offset += ArrayType.BYTES_PER_ELEMENT * count;
      return values;
    };

    const resolution = readArray(Uint16Array, 2, 'resolution');
    const loadedWidth = resolution[0];
    const loadedHeight = resolution[1];
    const cellCount = loadedWidth * loadedHeight;
    if (loadedWidth < 100 || loadedWidth > 16000 || loadedHeight < 100 || loadedHeight > 500 ||
        cellCount % NUM_DROPLETS_DEVIDER != 0) {
      throw new Error('The save file contains unsupported simulation dimensions.');
    }

    const loadedDropletCount = cellCount / NUM_DROPLETS_DEVIDER;
    const baseTexture = readArray(Float32Array, cellCount * 4, 'air data');
    const waterTexture = readArray(Float32Array, cellCount * 4, 'water data');
    const wallTexture = readArray(Int8Array, cellCount * 4, 'terrain data');
    const precipitation = readArray(Float32Array, loadedDropletCount * 5, 'precipitation data');
    let loadedStationPositions = new Int16Array(0);
    let loadedSettings = null;
    loadedPowerLines = [];

    if (hasStructuredMetadata) {
      const stationCount = readArray(Uint16Array, 1, 'weather station count')[0];
      loadedStationPositions = readArray(Int16Array, stationCount * 2, 'weather station positions');
      for (let stationIndex = 0; stationIndex < stationCount; stationIndex++) {
        const x = loadedStationPositions[stationIndex * 2];
        const y = loadedStationPositions[stationIndex * 2 + 1];
        if (x < 0 || x >= loadedWidth || y < 0 || y >= loadedHeight)
          throw new Error('The save file contains an out-of-range weather station.');
      }
      const settingsText = new TextDecoder().decode(data.slice(offset));
      const parsedSettings = JSON.parse(settingsText);
      if (!parsedSettings || typeof parsedSettings != 'object' || Array.isArray(parsedSettings))
        throw new Error('The save file contains invalid simulation settings.');
      loadedSettings = settingsText;
    }
    const loadedWeatherStations = Array.from({length: loadedStationPositions.length / 2}, (_, stationIndex) =>
      new Weatherstation(loadedStationPositions[stationIndex * 2], loadedStationPositions[stationIndex * 2 + 1]));

    sim_res_x = loadedWidth;
    sim_res_y = loadedHeight;
    NUM_DROPLETS = loadedDropletCount;
    clearWeatherBalloons();
    weatherStations = loadedWeatherStations;
    guiControlsFromSaveFile = loadedSettings;
    saveFileName = file.name.includes('.') ? file.name.split('.').slice(0, -1).join('.') : file.name;

    console.log('loading file: ' + saveFileName);
    console.log('File versionID: ' + version);
    console.log('sim_res_x: ' + sim_res_x);
    console.log('sim_res_y: ' + sim_res_y);
    if (!hasStructuredMetadata)
      alert('Save File from older version, settings will not be loaded');

    // Keep the saved precipitation seed for the in-simulation reload shortcut,
    // but detach it from the large shared inflate buffer so the air/water/wall
    // views can be reclaimed after their texture uploads finish.
    await mainScript(baseTexture, waterTexture, wallTexture, precipitation.slice(), inflatedSave.wallFlags);
  } catch (error) {
    console.error('The simulation save could not be loaded.', error);
    loadingBar?.remove();
    alert('The simulation save could not be loaded: ' + (error instanceof Error ? error.message : String(error)));
    fileInput.value = '';
  }
}

function loadImageOnce(url)
{
  return new Promise((resolve, reject) => {
    let img = new Image();
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      reject(new Error('Timed out loading image: ' + url));
    }, 12000);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); reject(new Error('Image failed to load: ' + url)); };
    img.src = url;
  });
}

/*
 * Images load over the network (or a flaky cache), and one dropped connection
 * used to mean the simulation silently started with zero-filled textures.
 * Give each image the same three attempts the shader loads get. Throws with
 * the failing URL if every attempt fails.
 */
async function loadImage(url)
{
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await loadImageOnce(url);
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw lastError;
}

// Accessible, compact progress overlay shared by simulation startup and save
// loading. The intro stays mounted behind its glass backdrop until completion;
// progress updates remain task-oriented and clamp safely to the 0..100 range.
class LoadingBar
{
  #screen;
  #bar;
  #underBar;

  constructor(percentIn)
  {
    this.percent = percentIn == null ? 0 : percentIn;
    this.description = 'Preparing simulation';

    this.#screen = document.createElement('div');
    this.#screen.id = 'loadingScreen';
    this.#screen.className = 'loading-screen';
    this.#screen.setAttribute('role', 'progressbar');
    this.#screen.setAttribute('aria-live', 'polite');
    this.#screen.setAttribute('aria-label', 'Simulation loading progress');
    this.#screen.setAttribute('aria-valuemin', '0');
    this.#screen.setAttribute('aria-valuemax', '100');

    this.#bar = document.createElement('div');
    this.#underBar = document.createElement('div');
    this.#screen.appendChild(this.#bar);
    this.#screen.appendChild(this.#underBar);
    Object.assign(this.#screen.style, {
      width: '100%', height: '100px', color: 'white', textAlign: 'center',
      lineHeight: '50px', backgroundColor: 'gray', marginTop: '0',
      position: 'fixed', top: '40vh', left: '0', zIndex: '20000',
    });
    Object.assign(this.#bar.style, {height: '50px', backgroundColor: 'green', fontSize: '20px'});
    Object.assign(this.#underBar.style, {width: '100%', height: '50px', backgroundColor: 'black'});
    document.body.appendChild(this.#screen);
    this.#update();
  }

  async add(num, text)
  {
    return this.set(this.percent + num, text);
  }

  async set(num, text)
  {
    this.percent = clamp(Number(num) || 0, 0, 100);
    this.description = text;
    this.#update();
  }

  async showError(error)
  {
    this.#bar.style.backgroundColor = 'red';
    this.description = String(error || 'Unable to prepare the simulation');
    this.#update();
  }

  #update()
  {
    const percent = Math.round(this.percent);
    this.#bar.style.width = percent + '%';
    this.#bar.textContent = percent + ' %';
    this.#underBar.textContent = this.description || '';
    this.#screen.setAttribute('aria-valuenow', String(percent));
  }

  async remove(completed = false)
  {
    if (completed) {
      document.getElementById('IntroScreen')?.remove();
    }
    this.#screen.remove();
    document.body.classList.remove('is-loading');
    if (loadingBar == this)
      loadingBar = null;
  }
}


async function setLoadingBar(task)
{
  if (!loadingBar) {
    const intro = document.getElementById('IntroScreen');
    if (intro?.parentNode)
      intro.parentNode.removeChild(intro);
    document.body.style.backgroundColor = 'black';
    loadingBar = new LoadingBar(0);
    document.body.classList.add('is-loading');
  }
  if (task)
    await loadingBar.set(loadingBar.percent, task);
}

var soundingData;
var soundingRequestId = 0;
// True only when the load-time sounding rows hold real observations. With no
// sounding (offline, archive unreachable, station without data) the rows are zeros, and
// the advection pass would relax temperature toward 0 K and humidity and wind
// toward zero every iteration. effectiveSoundingForcing() keeps that off.
var soundingRowsValid = false;
function effectiveSoundingForcing() { return soundingRowsValid ? guiControls.soundingForcing : 0.0; }

async function prepareSounding()
{
  const requestId = ++soundingRequestId;
  const dateSel = document.getElementById('datePicker');
  const date = new Date(dateSel.value);
  const station = stationSelector.options[stationSelector.selectedIndex];
  if (!dateSel.value || !Number.isFinite(date.getTime()) || !station) {
    soundingData = [];
    showSoundingPreview(null);
    setSoundingStatus('');
    return;
  }

  let epochTime = Math.floor(date.getTime() / 1000);

  const hourSelector = document.getElementById('hourSelector');
  const hour = Number(hourSelector.value);
  if (!Number.isFinite(hour)) {
    soundingData = [];
    showSoundingPreview(null);
    setSoundingStatus('');
    return;
  }

  epochTime += hour * 3600;

  const nextSoundingData = await loadSounding(station.value, epochTime, requestId);
  if (requestId === soundingRequestId && nextSoundingData !== null)
    soundingData = nextSoundingData;
}

async function mainScript(initialBaseTex, initialWaterTex, initialWallTex, initialRainDrops, initialWorldFlags = null)
{
  // Resize observers can fire while shaders and programs are still being
  // initialized. Defer canvas reallocation until the final startup pass so an
  // early event cannot touch let-bound programs before their declarations run.
  let renderResourcesReady = false;

  // A new simulation starts with the procedural sky; local media belongs to the
  // previous simulation's session and cannot be restored from a save file.
  clearBackgroundMedia();
  // A rod belongs to the terrain it was planted on, so a new simulation (or a
  // loaded save file) starts without any.
  lightningRods = [];
  tornadoes = [];
  powerLines = [];
  lastPowerLineTip = null;
  activeStormCells = [];
  activeMicrobursts = [];
  severeWeatherEvents = [];
  severeWeatherVersion++;
  updateSevereWeatherStatus();
  lastTornadoScanIteration = -1e9;
  lastTornadoScanTime = -Infinity;
  lastStormScanIteration = -1e9;
  lastStormScanTime = -Infinity;
  lastTornadoGenesisIteration = -1e9;
  lightningRodsVersion++;
  powerLinesVersion++;
  lightningRodCaptures = 0;
  updateLightningRodStatus();
  updatePowerLineStatus();
  const artificialLightningStatus = { status : 'Ready' };
  const fixedLightningDemo = {
    enabled : false,
    status : 'Off',
    play : () => startFixedLightningSchedule(),
    stop : () => stopFixedLightningSchedule()
  };
  let fixedScheduleStartIteration = -1;
  let fixedScheduleNextEvent = 0;
  let fixedScheduleHoldUntil = -1;
  let fixedScheduleRun = 0;

  let loadedShaderCount = 0;
  const totalShaderCount = 38;

  await setLoadingBar();

  let lastSaveTime = new Date();
  let weatherStationsVisibilityController;
  let stormLabelsVisibilityController;
  let tornadoLabelsVisibilityController;
  let currentPerformanceReadouts;
  let currentPerformanceReadoutControllers;
  let currentPerformanceScoreIcon;
  let displayModeController;
  let fullscreenModeController;
  let previousDisplayMode = guiControls_default.displayMode;
  let displayModeToast;
  let displayModeTransitionTimer;
  let capeHoverTooltip;
  let diagnosticLegend;
  let lastCapeColumnUpdateFrame = -Infinity;
  let lastCapeHoverUpdateTime = 0;
  let lastCapeHoverKey = null;
  let lastCapeHoverLeft = null;
  let lastCapeHoverTop = null;
  const capeHoverValues = new Float32Array(4);
  // Fenced readback for the CAPE hover tooltip. The old path issued a
  // synchronous gl.readPixels on every 150 ms refresh — a full pipeline drain
  // that stalled every queued frame behind it. The sample now goes into one
  // pack buffer behind a fence; the harvest runs on a later frame, and the
  // tooltip keeps showing the previous numbers until the new column lands.
  const capeHoverReadback = { batch : null, syncCapable : true, column : -1, pbo : null };
  let measuredSimulationStepsPerSecond = 0;
  let lastPerformanceIterationNum = iterNum;
  // A GUI request is consumed at the start of a rendered frame. This keeps the
  // reset ordered after earlier GPU work and avoids feedback-loop hazards.
  let atmosphereResetRequested = false;

  function showDisplayModeTransition(mode)
  {
    if (mode == previousDisplayMode)
      return;
    previousDisplayMode = mode;

    const options = displayModeController ? displayModeController.domElement.querySelectorAll('option') : [];
    let option = null;
    for (let i = 0; i < options.length; i++) {
      if (options[i].value == mode) {
        option = options[i];
        break;
      }
    }
    const modeName = option ? option.textContent.replace(/^\d+\s*/, '') : mode.replace(/^DISP_/, '').replace(/_/g, ' ');
    if (!displayModeToast) {
      displayModeToast = document.createElement('div');
      displayModeToast.className = 'display-mode-toast';
      displayModeToast.setAttribute('aria-live', 'polite');
      document.body.appendChild(displayModeToast);
    }
    clearTimeout(displayModeTransitionTimer);
    displayModeToast.textContent = modeName;
    displayModeToast.classList.add('is-visible');
    displayModeTransitionTimer = setTimeout(function() {
      displayModeToast.classList.remove('is-visible');
    }, 850);
  }

  function setDisplayMode(mode)
  {
    if (guiControls.displayMode == mode)
      return;
    guiControls.displayMode = mode;
    if (displayModeController)
      displayModeController.updateDisplay();
    showDisplayModeTransition(mode);
  }

  function setWeatherStationsVisible(visible)
  {
    displayWeatherStations = visible;
    if (guiControls)
      guiControls.showWeatherStations = visible;
    if (Array.isArray(weatherStations)) {
      for (let stationIndex = 0; stationIndex < weatherStations.length; stationIndex++)
        weatherStations[stationIndex].setHidden(!visible);
    }
    for (const balloon of weatherBalloons)
      balloon.setHidden(!visible);
    if (weatherStationsVisibilityController)
      weatherStationsVisibilityController.updateDisplay();
  }

  let stormLabelsLayer = null;
  let stormLabelNodes = [];
  // The frame loop calls renderStormLabels() every frame. Touching the DOM is
  // only necessary when something a label shows actually changed: writing the
  // same style.display / className / textContent back invalidated style for the
  // whole overlay on every frame of every funnel, and the hidden case rewrote
  // the layer's display every frame even with nothing to show. These flags and
  // per-node keys make a steady frame a pure read.
  let stormLabelsShown = false;
  let stormLabelsShownCount = 0;

  function getStormLabelsLayer()
  {
    if (!stormLabelsLayer) {
      stormLabelsLayer = document.createElement('div');
      stormLabelsLayer.id = 'stormLabelsLayer';
      stormLabelsLayer.setAttribute('aria-label', 'Storm cell labels');
      document.body.appendChild(stormLabelsLayer);
    }
    return stormLabelsLayer;
  }

  function setStormLabelsVisible(visible)
  {
    if (guiControls)
      guiControls.showStormLabels = visible;
    if (!visible) {
      activeStormCells = [];
      activeMicrobursts = [];
    }
    if (!visible && !(guiControls && guiControls.showTornadoLabels)) {
      if (stormLabelsLayer)
        stormLabelsLayer.style.display = 'none';
      for (const node of stormLabelNodes) {
        node.style.display = 'none';
        node.__labelShown = false;
      }
      stormLabelsShown = false;
      stormLabelsShownCount = 0;
    }
    if (stormLabelsVisibilityController)
      stormLabelsVisibilityController.updateDisplay();
  }

  function setTornadoLabelsVisible(visible)
  {
    if (guiControls)
      guiControls.showTornadoLabels = visible;
    if (!visible && !(guiControls && guiControls.showStormLabels)) {
      if (stormLabelsLayer)
        stormLabelsLayer.style.display = 'none';
      for (const node of stormLabelNodes)
        node.style.display = 'none';
    }
    if (tornadoLabelsVisibilityController)
      tornadoLabelsVisibilityController.updateDisplay();
  }

  function updateStormLabelsFromScan(columns)
  {
    if (Array.isArray(columns?.microbursts))
      activeMicrobursts = columns.microbursts;
    else
      activeMicrobursts = [];
    if (Array.isArray(columns?.storms))
      activeStormCells = columns.storms;
    else
      activeStormCells = [];
  }

  function renderStormLabels()
  {
    const showStorms = Boolean(guiControls && guiControls.showStormLabels);
    const showTornadoes = Boolean(guiControls && guiControls.showTornadoLabels);
    // Keep this renderer usable by the standalone label harness as well as the
    // full application, where the persistent event list is file-scope state.
    const severeEvents = typeof severeWeatherEvents !== 'undefined' && Array.isArray(severeWeatherEvents)
      ? severeWeatherEvents : [];
    const visible = !SETUP_MODE && guiControls &&
                    guiControls.displayMode === 'DISP_REAL' && !airplaneMode &&
                    ((showStorms && (activeStormCells.length > 0 || activeMicrobursts.length > 0 || severeEvents.length > 0)) ||
                     (showTornadoes && tornadoes.length > 0));
    if (!visible) {
      if (stormLabelsShown && stormLabelsLayer) {
        stormLabelsLayer.style.display = 'none';
        for (let i = 0; i < stormLabelsShownCount; i++) {
          stormLabelNodes[i].style.display = 'none';
          stormLabelNodes[i].__labelShown = false;
        }
        stormLabelsShown = false;
        stormLabelsShownCount = 0;
      }
      return;
    }
    const layer = getStormLabelsLayer();
    if (!stormLabelsShown) {
      layer.style.display = '';
      stormLabelsShown = true;
    }
    const labels = [];
    if (showStorms) {
      for (const cell of activeStormCells) {
        const meta = cell.downMs >= 14
          ? ('↓ ' + Math.round(cell.downMs) + ' m/s')
          : (cell.upMs >= 6 ? ('↑ ' + Math.round(cell.upMs) + ' m/s') : '');
        labels.push({ x : cell.x, row : cell.labelRow, title : cell.kind, meta, badgeClass : cell.badgeClass, isTornado : false });
      }
      for (const mb of activeMicrobursts) {
        const covered = labels.some(l => Math.abs(mod(l.x - mb.x + 0.5, 1.0) - 0.5) * sim_res_x <= 10 &&
                                         l.badgeClass === 'storm-label--microburst');
        if (!covered) {
          labels.push({
            x : mb.x,
            row : mb.cloudBaseRow,
            title : 'MICROBURST',
            meta : '↓ ' + Math.round(mb.downdraftMs) + ' m/s',
            badgeClass : 'storm-label--microburst',
            isTornado : false,
          });
        }
      }
      for (const event of severeEvents) {
        const speedMph = Math.abs(rawVelocityTo_ms(event.strengthRaw)) * 2.2369362920544;
        const isDerecho = event.kind === 'derecho';
        labels.push({
          x : event.x,
          row : Math.min(sim_res_y - 3, Math.round(event.topY * sim_res_y) + 2),
          title : isDerecho ? 'DERECHO' : 'MICROBURST',
          meta : (isDerecho ? (event.strengthRaw < 0 ? '← ' : '→ ') : '↓ ') + Math.round(speedMph) + ' mph',
          badgeClass : isDerecho ? 'storm-label--severe' : 'storm-label--microburst',
          isTornado : false,
        });
      }
    }
    if (showTornadoes) {
      for (const t of tornadoes) {
        labels.push({
          x : t.x,
          row : Math.min(sim_res_y - 6, Math.round(t.topY * sim_res_y) + 4),
          title : (t.isWaterspout ? 'WATERSPOUT ' : 'TORNADO ') + tornadoEfLabel(t.damageMph ?? 0),
          meta : Number.isFinite(t.wind)
            ? ((t.wind < 0 ? '← ' : '→ ') + Math.round(Math.abs(rawVelocityTo_ms(t.wind)) * 2.2369362920544) + ' mph steering')
            : '',
          badgeClass : 'storm-label--tornadic',
          isTornado : true,
        });
      }
    }

    const displayW = getCanvasDisplayWidth();
    const displayH = getCanvasDisplayHeight();
    const positioned = [];
    for (const item of labels) {
      if (positioned.length >= 12)
        break;
      const cellX = item.x * sim_res_x - 0.5;
      let screenX = simToScreenX(cellX);
      if (guiControls.wrapHorizontally) {
        const candidates = [simToScreenX(cellX - sim_res_x), screenX, simToScreenX(cellX + sim_res_x)];
        screenX = candidates.reduce((best, cur) =>
          Math.abs(cur - displayW * 0.5) < Math.abs(best - displayW * 0.5) ? cur : best, candidates[0]);
      }
      if (screenX < -120 || screenX > displayW + 120)
        continue;
      let screenY = clamp(simToScreenY(item.row) - 18, 22, displayH - 36);
      for (const placed of positioned) {
        if (Math.abs(screenX - placed.screenX) < 115 && Math.abs(screenY - placed.screenY) < 26)
          screenY = clamp(placed.screenY - 28, 22, displayH - 36);
      }
      positioned.push({ item, screenX, screenY });
    }
    let idx = 0;
    for (const { item, screenX, screenY } of positioned) {
      let node = stormLabelNodes[idx];
      if (!node) {
        node = document.createElement('div');
        node.className = 'storm-cell-label';
        const titleEl = document.createElement('span');
        titleEl.className = 'storm-cell-label-title';
        const metaEl = document.createElement('span');
        metaEl.className = 'storm-cell-label-meta';
        node.appendChild(titleEl);
        node.appendChild(metaEl);
        layer.appendChild(node);
        stormLabelNodes.push(node);
      }
      if (node.__labelShown !== true) {
        node.__labelShown = true;
        node.style.display = '';
      }
      // Two keys: the readable content (class + title + meta) changes on the
      // seconds timescale, the transform follows the camera every frame. Only
      // the part that changed is written.
      const contentKey = item.badgeClass + '|' + item.title + '|' + (item.meta || '');
      if (node.__labelContentKey !== contentKey) {
        node.__labelContentKey = contentKey;
        node.className = 'storm-cell-label ' + item.badgeClass;
        node.firstChild.textContent = item.title;
        node.lastChild.textContent = item.meta ? ' · ' + item.meta : '';
      }
      const transform = 'translate(' + Math.round(screenX) + 'px,' + Math.round(screenY) + 'px) translate(-50%,-100%)';
      if (node.__labelTransform !== transform) {
        node.__labelTransform = transform;
        node.style.transform = transform;
      }
      idx++;
    }
    for (; idx < stormLabelsShownCount; idx++) {
      stormLabelNodes[idx].style.display = 'none';
      stormLabelNodes[idx].__labelShown = false;
    }
    stormLabelsShownCount = positioned.length;
  }

  // The 1 Hz readout is text for a human: five dat.gui rows, five dataset flips and a
  // 60-sample median. Done in the timer task it could land between two frames and cost the
  // frame that was about to be presented, which is a dropped frame roughly once a second.
  // Idle time is exactly where it belongs; the timeout keeps it live in a busy page.
  let performanceReadoutPending = false;
  function schedulePerformanceReadoutUpdate()
  {
    if (performanceReadoutPending)
      return;
    performanceReadoutPending = true;
    const run = () => { performanceReadoutPending = false; updateCurrentPerformanceDisplay(); };
    if (typeof requestIdleCallback === 'function')
      requestIdleCallback(run, {timeout : 500});
    else
      setTimeout(run, 0);
  }

  function updateCurrentPerformanceDisplay()
  {
    if (!currentPerformanceReadouts)
      return;

    const fps = Math.max(0, FPS);
    const frameTime = fps > 0 ? 1000 / fps : 0;
    currentPerformanceReadouts.fps = Math.round(fps) + ' FPS';
    currentPerformanceReadouts.frameTime = frameTime.toFixed(1) + ' ms';
    currentPerformanceReadouts.simulationRate = measuredSimulationStepsPerSecond + ' steps/s';
    currentPerformanceReadouts.renderQuality = 'HDR ' + guiControls.hdrQuality +
      (zoomHdrFBO && previousZoomSupersampleActive ? ' / Zoom 2x HDR' : '') +
      (guiControls.spatialUpscalingEnabled ? ' / Spatial Upscaling 67%' : '') +
      ' / Bloom ' + (guiControls.bloomEnabled ? guiControls.bloomQuality : 'Off') +
      (guiControls.bloomEnabled && bloomBaseScale < bloomRenderScale ? ' (base ' + Math.round(bloomBaseScale * 100) + '%)' : '') +
      (guiControls.superSharpDetail ? ' / 2x Pixel Ratio' : '') +
      (guiControls.filmicToneMapping ? ' / ACES' : '') +
      (guiControls.fxaaEnabled ? ' / FXAA' : '') +
      (guiControls.temporalAAEnabled ? ' / TAA' : '');

    // How many of the last 60 rendered frames were more than 2x the median, and the
    // worst of them. This is the readout that distinguishes "one hitch" from
    // "constant lag spikes" without asking for ?gpuProfile=1.
    const frameDropSummary = summariseFrameIntervals();
    currentPerformanceReadouts.slowFrames = frameDropSummary
      ? frameDropSummary.over2x + ' slow / ' + Math.round(frameDropSummary.worstMs) + ' ms worst'
      : '--';

    const performanceLevel = fps >= 50 ? 'good' : fps >= 30 ? 'warn' : 'poor';
    const performanceLabel = performanceLevel == 'good' ? 'Good' : performanceLevel == 'warn' ? 'Fair' : 'Low';
    currentPerformanceReadouts.overall = performanceLabel;
    if (currentPerformanceScoreIcon) {
      currentPerformanceScoreIcon.dataset.level = performanceLevel;
      const mouth = currentPerformanceScoreIcon.querySelector('[data-face-mouth]');
      mouth.setAttribute('d', performanceLevel == 'good'
        ? 'M8 13c1.1 1.3 2.4 2 4 2s2.9-.7 4-2'
        : performanceLevel == 'warn' ? 'M8 14h8' : 'M8 16c1.1-1.3 2.4-2 4-2s2.9.7 4 2');
      currentPerformanceScoreIcon.setAttribute('aria-label', performanceLabel + ' performance');
    }

    const timeLevel = frameTime > 0 && frameTime <= 20 ? 'good' : frameTime <= 33.3 && frameTime > 0 ? 'warn' : 'poor';
    currentPerformanceReadoutControllers.fps.domElement.closest('li').dataset.level = performanceLevel;
    currentPerformanceReadoutControllers.frameTime.domElement.closest('li').dataset.level = timeLevel;
    currentPerformanceReadoutControllers.simulationRate.domElement.closest('li').dataset.level = performanceLevel;
    currentPerformanceReadoutControllers.slowFrames.domElement.closest('li').dataset.level =
      !frameDropSummary ? 'good' : frameDropSummary.over3x > 0 ? 'poor' : frameDropSummary.over2x > 0 ? 'warn' : 'good';
    currentPerformanceReadoutControllers.renderQuality.domElement.closest('li').dataset.level =
      guiControls.superSharpDetail ? 'poor' :
      guiControls.hdrQuality == '50%' ? 'good' :
      guiControls.hdrQuality == '75%' ? 'warn' : 'poor';
    currentPerformanceReadoutControllers.overall.domElement.closest('li').dataset.level = performanceLevel;
  }

  // Harvest an in-flight CAPE-column sample. Never waits: when the fence has
  // not signaled yet it returns immediately and the tooltip shows the previous
  // column (indistinguishable — the column drifts on the seconds timescale).
  function pollCapeHoverReadback()
  {
    const batch = capeHoverReadback.batch;
    if (!batch)
      return;
    const status = gl.clientWaitSync(batch.sync, 0, 0);
    if (status === gl.WAIT_FAILED) {
      if (capeHoverReadback.pbo === batch.pbo)
        capeHoverReadback.pbo = null;
      gl.deleteBuffer(batch.pbo);
      gl.deleteSync(batch.sync);
      capeHoverReadback.batch = null;
      capeHoverReadback.syncCapable = false; // fence unusable: fall back to the old synchronous sample
      return;
    }
    if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
      return; // still in flight
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, batch.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, capeHoverValues);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteSync(batch.sync);
    capeHoverReadback.batch = null;
    capeHoverReadback.column = batch.column;
  }

  // Issue the next column sample into one reusable pack buffer behind a fence;
  // never a synchronous read. One sample can be in flight at a time.
  function requestCapeHoverReadback(column)
  {
    let pbo = capeHoverReadback.pbo;
    if (!pbo) {
      pbo = gl.createBuffer();
      if (!pbo) {
        capeHoverReadback.syncCapable = false;
        return false;
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, 16, gl.STREAM_READ);
      capeHoverReadback.pbo = pbo;
    } else {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, capeColumnFBO.frameBuffer);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(column, 0, 1, 1, gl.RGBA, gl.FLOAT, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      gl.deleteBuffer(pbo);
      capeHoverReadback.pbo = null;
      capeHoverReadback.syncCapable = false;
      return false;
    }
    capeHoverReadback.batch = { pbo, sync, column };
    return true;
  }

  // One key for what the legend shows, so the frame loop does not rewrite the
  // same hidden/class state sixty times a second. 'hidden' is the default mode
  // (DISP_REAL), so a steady frame now touches no DOM here at all.
  let lastDiagnosticLegendKey = null;
  // Tracked from the canvas enter/leave events. matches(':hover') resolves style
  // in the animation frame, and it was asked on every frame of the one display
  // mode (CAPE) where a user is actively moving the pointer around.
  let pointerOverCanvas = false;

  function hideCapeHoverTooltip()
  {
    if (capeHoverTooltip && !capeHoverTooltip.hidden)
      capeHoverTooltip.hidden = true;
  }

  function updateDiagnosticOverlays()
  {
    if (!diagnosticLegend || !capeHoverTooltip)
      return;

    pollCapeHoverReadback();

    const capeMode = guiControls.displayMode == 'DISP_CAPE';
    const reflectivityMode = guiControls.displayMode == 'DISP_REFLECTIVITY';
    const legendKey = capeMode ? 'cape' : reflectivityMode ? 'reflectivity' : 'hidden';
    if (legendKey !== lastDiagnosticLegendKey) {
      lastDiagnosticLegendKey = legendKey;
      diagnosticLegend.hidden = legendKey === 'hidden';
      diagnosticLegend.classList.toggle('diagnostic-legend-cape', capeMode);
      diagnosticLegend.classList.toggle('diagnostic-legend-reflectivity', reflectivityMode);
    }

    if (!capeMode || mouseXinSim == null || mouseYinSim == null || SETUP_MODE) {
      hideCapeHoverTooltip();
      return;
    }

    const canvasBounds = getCanvasDisplayRect(); // cached rect: no forced layout
    const displayWidth = Math.max(1, canvasBounds.width);
    const displayHeight = Math.max(1, canvasBounds.height);
    const pointerInside = pointerOverCanvas && mouseX >= 0 && mouseX <= displayWidth &&
      mouseY >= 0 && mouseY <= displayHeight;
    if (!pointerInside) {
      hideCapeHoverTooltip();
      return;
    }

    let column = Math.floor(mouseXinSim * sim_res_x);
    column = guiControls.wrapHorizontally
      ? mod(column, sim_res_x)
      : clamp(column, 0, sim_res_x - 1);
    // Issue a fenced sample at most once per 150 ms; while one is in flight
    // (or the fence has not been harvested) the tooltip rebuilds from the
    // previous column, which is indistinguishable at the drift timescale.
    const now2 = performance.now();
    if (now2 - lastCapeHoverUpdateTime >= 150 && !capeHoverReadback.batch) {
      lastCapeHoverUpdateTime = now2;
      if (capeHoverReadback.syncCapable)
        requestCapeHoverReadback(column);
      else {
        // Synchronous fallback, only when pack buffers or fences cannot allocate.
        gl.bindFramebuffer(gl.FRAMEBUFFER, capeColumnFBO.frameBuffer);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.readPixels(column, 0, 1, 1, gl.RGBA, gl.FLOAT, capeHoverValues);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        capeHoverReadback.column = column;
      }
    }
    column = capeHoverReadback.column;
    if (column < 0) {
      // No column sample has landed yet (first hover after load) — showing
      // placeholder zeros would be a lie, so stay hidden until one does.
      hideCapeHoverTooltip();
      return;
    }

    // The underlying CAPE column drifts slowly; rebuild the tooltip DOM only
    // when the rounded values actually change, not on every 150 ms refresh.
    const hoverKey = column + '|' + Math.round(capeHoverValues[0]) + '|' + Math.round(capeHoverValues[1] * 10) + '|' +
                     Math.round(capeHoverValues[2] * 10) + '|' + Math.round(capeHoverValues[3] / 10);
    if (hoverKey !== lastCapeHoverKey) {
      lastCapeHoverKey = hoverKey;
      capeHoverTooltip.innerHTML =
        '<strong>Surface-parcel CAPE estimate: ' + Math.round(capeHoverValues[0]) + ' J/kg</strong>' +
        '<span>Surface temperature: ' + capeHoverValues[1].toFixed(1) + ' °C</span>' +
        '<span>Surface dew point: ' + capeHoverValues[2].toFixed(1) + ' °C</span>' +
        '<span>LCL: ' + (capeHoverValues[3] / 1000).toFixed(2) + ' km</span>' +
        '<small>Approximate model-derived diagnostic</small>';
    }
    const tooltipLeft = Math.max(0, Math.min(canvasBounds.left + mouseX + 16, window.innerWidth - 270)) + 'px';
    const tooltipTop = Math.max(0, Math.min(canvasBounds.top + mouseY + 16, window.innerHeight - 130)) + 'px';
    if (tooltipLeft !== lastCapeHoverLeft) {
      lastCapeHoverLeft = tooltipLeft;
      capeHoverTooltip.style.left = tooltipLeft;
    }
    if (tooltipTop !== lastCapeHoverTop) {
      lastCapeHoverTop = tooltipTop;
      capeHoverTooltip.style.top = tooltipTop;
    }
    if (capeHoverTooltip.hidden)
      capeHoverTooltip.hidden = false;
  }

  class Camera
  {
    #spring = 0.02;   // 0.02
    #damp = 0.70;     // 0.70
    wrapHorizontally; // bool
    smooth;           // bool
    curXpos;
    curXposLin;
    curYpos;
    curZoom;
    tarXpos;
    tarYpos;
    tarZoom;
    #Xvel;
    #Yvel;
    #Zvel;

    constructor()
    {
      this.curXpos = 0;
      this.curXposLin = 0;
      this.curYpos = -0.5 + sim_res_y / sim_res_x; // viewYpos = -0.5 + sim_res_y / sim_res_x;// match bottem of sim area to bottem of screen
      this.curZoom = 1.0001;
      this.tarXpos = 0;
      this.tarYpos = -0.5 + sim_res_y / sim_res_x;
      this.tarZoom = 1.0001;
      this.wrapHorizontally = true;
      this.smooth = true;
      this.#Xvel = 0;
      this.#Yvel = 0;
      this.#Zvel = 0;
    }

    resetMotion()
    {
      this.#Xvel = 0;
      this.#Yvel = 0;
      this.#Zvel = 0;
    }

    center()
    {
      // Keep the upstream full-width view, but generalize its vertical offset:
      // -0.5 + sim_res_y / sim_res_x only aligns the simulation bottom for a
      // 2:1 canvas. Fit the whole world when an unusually wide/short viewport
      // needs a smaller zoom, then align its bottom without cropping the center.
      const viewportAspect = Number.isFinite(canvas_aspect) && canvas_aspect > 0 ? canvas_aspect : 2.0;
      const simulationAspect = Number.isFinite(sim_aspect) && sim_aspect > 0
        ? sim_aspect : sim_res_x / sim_res_y;
      const fitZoom = clamp(Math.min(1.0001, simulationAspect / viewportAspect), 0.5, 35.0 * simulationAspect);
      const bottomAlignedY = 1.0 / simulationAspect - 1.0 / (fitZoom * viewportAspect);
      this.tarXpos = this.curXpos = this.curXposLin = 0.0;
      this.tarYpos = this.curYpos = clamp(bottomAlignedY, -2.50, 0.50);
      this.tarZoom = this.curZoom = fitZoom;
      this.#Xvel = 0;
      this.#Yvel = 0;
      this.#Zvel = 0;
    }

    changeCurXpos(change)
    {
      this.curXposLin = this.curXposLin + change;
      this.curXpos = mod(this.curXposLin + 1.0, 2.0) - 1.0;
    }

    setPosition(x, y, zoom)
    {
      this.curXpos = this.tarXpos = x;
      this.curYpos = this.tarYpos = y;

      if (zoom)
        this.curZoom = this.tarZoom = zoom;
    }

    move()
    {
      let xDif = this.tarXpos - this.curXposLin;
      let yDif = this.tarYpos - this.curYpos;
      let zoomDif = this.tarZoom - this.curZoom;
      if (this.smooth) {
        this.#Xvel += xDif * this.#spring;
        this.#Xvel *= this.#damp;
        this.changeCurXpos(this.#Xvel);

        this.#Yvel += yDif * this.#spring;
        this.#Yvel *= this.#damp;
        this.curYpos += this.#Yvel;

        this.#Zvel += zoomDif * this.#spring;
        this.#Zvel *= this.#damp;
        this.curZoom += this.#Zvel;
      } else {
        this.changeCurXpos(xDif);
        this.curYpos += yDif;
        this.curZoom += zoomDif;
      }

      if (guiControls.sound && !guiControls.paused) {
        soundSystem.updateAmbientSound(this.curXpos, this.curYpos, this.curZoom);
      }
    }

    changeViewZoom(change)
    {
      this.tarZoom *= 1.0 + change;

      let minZoom = 0.5;
      let maxZoom = 35.0 * sim_aspect;

      if (this.tarZoom > maxZoom) {
        this.tarZoom = maxZoom;
        return false;
      } else if (this.tarZoom < minZoom) {
        this.tarZoom = minZoom;
        return false;
      } else {
        return true;
      }
    }

    changeViewXpos(change)
    {
      this.tarXpos += change;
      if (!this.wrapHorizontally)
        this.tarXpos = clamp(this.tarXpos, -0.99, 0.99);
    }

    changeViewYpos(change)
    {
      // Allow panning to 100 km for upper-atmospheric lightning, even when the
      // simulated weather layer is shallow or the world is very narrow.
      const upperSkyLimit = (1.0 - 2.0 * 100000.0 / guiControls.simHeight) / sim_aspect;
      this.tarYpos = clamp(this.tarYpos + change, Math.min(-2.50, upperSkyLimit), 0.50);
    }

    zoomAtMousePos(delta)
    {
      if (cam.changeViewZoom(delta)) {
        // zoom center at mouse position
        const displayWidth = getCanvasDisplayWidth();
        const displayHeight = getCanvasDisplayHeight();
        var mousePositionZoomCorrectionX = (((mouseX - displayWidth / 2) * delta) / cam.tarZoom / displayWidth) * 2.0;
        var mousePositionZoomCorrectionY = ((((mouseY - displayHeight / 2) * delta) / cam.tarZoom / displayHeight) * 2.0) / canvas_aspect;
        this.changeViewXpos(-mousePositionZoomCorrectionX);
        this.changeViewYpos(mousePositionZoomCorrectionY);
      }
    }
  }

  cam = new Camera();


  /* Jet engine — a real recorded rocket-engine loop (CC0; see
   * resources/sounds/ATTRIBUTION.md), looped and shaped at playback time by
   * gain, stereo pan, playback rate and a lowpass filter, all driven by the
   * engine N1 and the camera distance. No synthesis anywhere: the previous
   * oscillator/noise graph is gone. */
  class JetEngineSound
  {
    constructor(soundSystem)
    {
      this.soundSystem = soundSystem;
      this.ctx = soundSystem.audioCtx;
      this.source = null;
      this.filter = null;
      this.gain = null;
      this.pan = null;
      this.started = false;
      this.starting = false;
    }

    start()
    {
      if (this.started || this.starting)
        return;
      this.starting = true;
      this.soundSystem.loadSound('jet-engine-loop.wav').then(buffer => {
        this.starting = false;
        if (!buffer)
          return;
        this.stop();
        const ctx = this.ctx;
        this.source = ctx.createBufferSource();
        this.source.buffer = buffer;
        this.source.loop = true;
        this.source.playbackRate.value = 0.9;
        this.filter = ctx.createBiquadFilter();
        this.filter.type = 'lowpass';
        this.filter.frequency.value = 400;
        this.filter.Q.value = 0.7;
        this.gain = ctx.createGain();
        this.gain.gain.value = 0;
        this.pan = ctx.createStereoPanner();
        this.pan.pan.value = 0;
        this.source.connect(this.filter).connect(this.gain).connect(this.pan).connect(ctx.destination);
        this.source.start();
        this.started = true;
      }).catch(error => {
        this.starting = false;
        console.error('Unable to start jet engine sound.', error);
      });
    }

    update(N1, dist, horizontalAngle)
    {
      if (!this.started || !this.gain)
        return;
      const soundOn = typeof guiControls === 'undefined' || !guiControls || guiControls.sound !== false;
      const rpm = clamp(Number.isFinite(N1) ? N1 : 0, 0, 1.15);
      const distance = Math.max(Number.isFinite(dist) ? dist : 0, 0);
      const distanceGain = clamp(170.0 / (distance + 1.0), 0, 1);
      // Throttle moves the tone: a low growl when spooled down, a brighter roar at full N1.
      this.filter.frequency.value = 180 + rpm * 780;
      this.source.playbackRate.value = 0.82 + rpm * 0.4;
      this.gain.gain.value = soundOn ? Math.sqrt(rpm) * distanceGain * 0.9 : 0;
      this.pan.pan.value = clamp(-(Number.isFinite(horizontalAngle) ? horizontalAngle : 0) / 90., -1., 1.);
    }

    mute()
    {
      if (this.gain)
        this.gain.gain.value = 0;
    }

    stop()
    {
      if (this.source) {
        try { this.source.stop(); } catch (_) { /* Already stopped. */ }
        try {
          this.source.disconnect();
          this.filter?.disconnect();
          this.gain?.disconnect();
          this.pan?.disconnect();
        } catch (_) { /* Nodes already torn down. */ }
      }
      this.source = null;
      this.filter = null;
      this.gain = null;
      this.pan = null;
      this.started = false;
    }
  }

  class SoundSystem
  {
    audioCtx;
    jetEngineSound;

    #soundBufferPromises = new Map();
    // Buffers that have finished decoding, keyed by file name. A strike reads this map and
    // never starts a decode: see soundThunder.
    #decodedBuffers = new Map();
    #flashCrackleBuffer = null;
    #fireworkLaunchBuffer = null;
    #fireworkBurstBuffer = null;
    #ambientSoundLoads = new Set();
    #ambientSoundLevels = new Map();
    #ambientWallReadbackBuffer = null;
    #ambientWeatherReadbackBuffer = null;
    #ambientReadbackSync = null;
    #ambientReadbackSample = null;
    #ambientReadbackWallValues = new Int8Array(800);
    #ambientReadbackBaseValues = new Float32Array(4);
    #ambientReadbackWaterValues = new Float32Array(4);
    #lastAmbientReadbackRequest = 0;
    #ambientSoundRevision = 0;

    urban_sound;
    forest_sound;
    beach_sound;
    rain_sound;
    wind_sound;


    constructor()
    {
      this.audioCtx = new window.AudioContext();
      this.jetEngineSound = new JetEngineSound(this);
      this.#flashCrackleBuffer = this.#createFlashCrackleBuffer();
      const fireworkBuffers = this.#createFireworkBuffers();
      this.#fireworkLaunchBuffer = fireworkBuffers.launch;
      this.#fireworkBurstBuffer = fireworkBuffers.burst;
      // Fetch the thunder set in the background once startup has settled, so the
      // first strike does not wait on a download and decode before it can sound.
      setTimeout(() => this.preloadThunderSounds(), 3000);
    }

    preloadThunderSounds()
    {
      // One file at a time keeps the download from competing with the simulation.
      (async () => {
        for (let n = 1; n <= 13; n++) {
          await this.loadSound(`cg${n}.mp3`);
          await this.loadSound(`cc${n}.mp3`);
        }
      })();
    }

    loadSound(url)
    {
      if (!this.#soundBufferPromises.has(url)) {
        const soundPromise = (async() => {
          const response = await fetch('resources/sounds/' + url);
          if (!response.ok)
            throw new Error(`Sound request failed with HTTP ${response.status}: ${url}`);
          const arrayBuffer = await response.arrayBuffer();
          const buffer = await this.audioCtx.decodeAudioData(arrayBuffer);
          if (buffer)
            this.#decodedBuffers.set(url, buffer);
          return buffer;
        })().catch(error => {
          console.error(`Unable to load sound "${url}".`, error);
          return null;
        });
        this.#soundBufferPromises.set(url, soundPromise);
      }
      return this.#soundBufferPromises.get(url);
    }

    setAmbientSoundGainAndPan(property, filename, gain, pan = 0.0)
    {
      const level = {
        gain : Number.isFinite(gain) ? gain : 0,
        pan : Number.isFinite(pan) ? pan : 0
      };
      this.#ambientSoundLevels.set(property, level);

      if (this[property]) {
        this.setSoundGainAndPan(this[property], level.gain, level.pan);
        return;
      }

      if (level.gain <= 0 || this.#ambientSoundLoads.has(property))
        return;

      this.#ambientSoundLoads.add(property);
      this.loadSound(filename).then(buffer => {
        if (!buffer)
          return;
        this[property] = this.playLoop(buffer, 0.0);
        const latestLevel = this.#ambientSoundLevels.get(property);
        this.setSoundGainAndPan(this[property], latestLevel.gain, latestLevel.pan);
      });
    }

    setAmbientSoundLeftRight(property, filename, left, right)
    {
      const gain = Math.max(left, right);
      const pan = gain > 0 ? (right - left) / gain : 0;
      this.setAmbientSoundGainAndPan(property, filename, gain, pan);
    }

    #createFlashCrackleBuffer()
    {
      if (!this.audioCtx.createBuffer)
        return null;
      const sampleRate = this.audioCtx.sampleRate || 48000;
      const length = Math.max(1, Math.floor(sampleRate * 0.18));
      const buffer = this.audioCtx.createBuffer(1, length, sampleRate);
      const samples = buffer.getChannelData(0);
      let seed = 0x1f123bb5;
      for (let i = 0; i < length; i++) {
        const t = i / sampleRate;
        // A sharp electrical transient with two small restrikes. It is made once,
        // not on the strike frame, and has no fetch or decode cost.
        const envelope = Math.exp(-t * 28) +
          0.42 * Math.exp(-Math.abs(t - 0.055) * 100) +
          0.20 * Math.exp(-Math.abs(t - 0.115) * 130);
        seed = (seed * 16807) % 2147483647;
        const noise = (seed / 2147483647) * 2 - 1;
        const fadeIn = Math.min(1, i / Math.max(1, sampleRate * 0.002));
        const fadeOut = Math.min(1, (length - 1 - i) / Math.max(1, sampleRate * 0.02));
        samples[i] = noise * envelope * 0.65 * fadeIn * fadeOut;
      }
      return buffer;
    }

    soundLightningFlash(x, y, intensity)
    {
      // The visible flash gets an immediate, quiet crackle. The full thunder
      // remains in soundThunder() with its physically distance-based delay.
      let camXnorm = 1. - (cam.curXpos + 1.0) / 2.0;
      let camDistFromSim = cellHeight * sim_res_x * 0.5 / cam.curZoom;
      let wrappedDx = (x - camXnorm) - Math.round(x - camXnorm);
      let camHorDistFromStrike = wrappedDx * cellHeight * sim_res_x;
      let vecStrikeToCam = new Vec2D(camDistFromSim, camHorDistFromStrike);
      let distance = vecStrikeToCam.mag();
      let leftRightBalance = -vecStrikeToCam.angle();
      const safeIntensity = Number.isFinite(intensity) ? Math.max(0, intensity) : 1;
      const gain = clamp(safeIntensity / Math.max(distance * 0.001, 0.001), 0, 1) * 0.14;
      if (gain > 0 && this.#flashCrackleBuffer)
        this.playOnce(this.#flashCrackleBuffer, gain, leftRightBalance, 0);
    }

    soundThunder(x, y, intensity)
    {
      let camXnorm = 1. - (cam.curXpos + 1.0) / 2.0;

      let camDistFromSim = cellHeight * sim_res_x * 0.5 / cam.curZoom; // asuming 90° HFOV

      let wrappedDx = (x - camXnorm) - Math.round(x - camXnorm);
      let camHorDistFromStrike = wrappedDx * cellHeight * sim_res_x;

      let vecStrikeToCam = new Vec2D(camDistFromSim, camHorDistFromStrike);

      let distance = vecStrikeToCam.mag();

      let leftRightBalance = -vecStrikeToCam.angle();

      // console.log(camDistFromSim, camHorDistFromStrike, distance, leftRightBalance);

      // Speed of sound ≈ 343 m/s
      let soundDelay = distance / 343;                                            // in seconds

      let simTimeMult = timePerIteration * (airplaneMode ? 1 / 17 : guiControls.IterPerFrame) * Math.max(FPS, 1) * 3600; // how much faster sim time is than real time

      soundDelay /= simTimeMult;

      const scheduledTime = this.audioCtx.currentTime + soundDelay;
      const soundType = intensity > 1.0 ? 'cg' : 'cc';
      // A strike must never start a decode. decoding an mp3 is tens of milliseconds on the
      // main thread - Safari decodes audio on the main thread outright - and it used to be
      // started by the strike itself when the randomly chosen variant had not been preloaded
      // yet, i.e. it landed on the frame the bolt was drawn. That is a lightning-only hitch
      // no render-quality setting can touch, on exactly the devices that feel it most.
      // The preloader owns loading; a strike only plays what is already decoded, and picks
      // any decoded variant of the right family when its first choice is not ready - the
      // same thunder, one variant over.
      const buffer = this.#decodedThunder(soundType);
      if (!buffer)
        return;
      // The threshold was fixed when the strike was detected, and the buffer is already
      // decoded, so nothing stacks onto the acoustic delay any more.
      const remainingDelay = Math.max(0, scheduledTime - this.audioCtx.currentTime);
      this.playOnce(buffer, intensity / (distance * 0.001), leftRightBalance, remainingDelay);
    }

    // Pick a decoded thunder buffer of the requested family (cg = cloud-to-ground,
    // cc = cloud-to-cloud). Returns null when nothing of that family has decoded yet, which
    // only happens in the first seconds of a session.
    #decodedThunder(family)
    {
      const candidates = [];
      for (const [url, buffer] of this.#decodedBuffers)
        if (url.startsWith(family))
          candidates.push(buffer);
      if (!candidates.length)
        return null;
      return candidates[Math.floor(Math.random() * candidates.length)];
    }

    #createFireworkBuffers()
    {
      // Original, deterministic synthesis keeps Fireworks asset-free and avoids
      // a download/decode hitch on the launch or burst frame.
      if (!this.audioCtx.createBuffer)
        return { launch : null, burst : null };
      const sampleRate = this.audioCtx.sampleRate || 48000;
      const makeBuffer = seconds => {
        const length = Math.max(1, Math.floor(sampleRate * seconds));
        const buffer = this.audioCtx.createBuffer(1, length, sampleRate);
        if (!buffer || typeof buffer.getChannelData !== 'function')
          return null;
        const samples = buffer.getChannelData(0);
        return samples ? { buffer, samples, length } : null;
      };

      const launch = makeBuffer(0.72);
      if (launch) {
        let seed = 0x51f15e;
        for (let i = 0; i < launch.length; i++) {
          const t = i / sampleRate;
          seed = (seed * 16807) % 2147483647;
          const noise = (seed / 2147483647) * 2 - 1;
          const fade = Math.min(1, t / 0.012) *
            Math.min(1, (launch.length - 1 - i) / (sampleRate * 0.08));
          const chirp = Math.sin(2 * Math.PI * (420 * t + 1050 * t * t));
          const whistle = chirp * Math.exp(-t * 1.7) * 0.55;
          const hiss = noise * Math.exp(-t * 4.0) * 0.18;
          launch.samples[i] = clamp((whistle + hiss) * fade, -1, 1);
        }
      }

      const burst = makeBuffer(2.4);
      if (burst) {
        let seed = 0x2f17a9;
        for (let i = 0; i < burst.length; i++) {
          const t = i / sampleRate;
          seed = (seed * 16807) % 2147483647;
          const noise = (seed / 2147483647) * 2 - 1;
          const fade = Math.min(1, t / 0.004) *
            Math.min(1, (burst.length - 1 - i) / (sampleRate * 0.18));
          const boom = Math.sin(2 * Math.PI * (58 * t - 7 * t * t)) * Math.exp(-t * 3.4) * 0.8;
          const blast = noise * Math.exp(-t * 5.5) * 0.55;
          const crackleGate = Math.max(0, (noise - 0.45) / 0.55);
          const crackle = crackleGate * crackleGate * Math.exp(-t * 1.8) * 0.42;
          const sparkle = Math.sin(2 * Math.PI * (760 * t + 130 * t * t)) *
            crackleGate * Math.exp(-t * 2.4) * 0.16;
          burst.samples[i] = clamp((boom + blast + crackle + sparkle) * fade, -1, 1);
        }
      }
      return { launch : launch?.buffer || null, burst : burst?.buffer || null };
    }

    soundFireworkLaunch(x, y, intensity)
    {
      this.#playFirework(this.#fireworkLaunchBuffer, x, y, intensity);
    }

    soundFireworkBurst(x, y, intensity)
    {
      this.#playFirework(this.#fireworkBurstBuffer, x, y, intensity);
    }

    #playFirework(buffer, x, y, intensity)
    {
      if (!buffer || (typeof guiControls !== 'undefined' && !guiControls.sound))
        return;
      if (this.audioCtx.state === 'suspended' && this.audioCtx.resume) {
        try { Promise.resolve(this.audioCtx.resume()).catch(() => {}); }
        catch (_) { /* A suspended context can still be resumed by the next gesture. */ }
      }
      const camXnorm = 1. - (cam.curXpos + 1.0) / 2.0;
      const camDistFromSim = cellHeight * sim_res_x * 0.5 / Math.max(cam.curZoom, 0.001);
      const wrappedDx = (x - camXnorm) - Math.round(x - camXnorm);
      const horizontalDistance = wrappedDx * cellHeight * sim_res_x;
      const verticalDistance = (y - 0.5) * cellHeight * sim_res_y;
      const distance = Math.max(Math.hypot(camDistFromSim, horizontalDistance, verticalDistance), 1);
      const leftRightBalance = clamp(-horizontalDistance / Math.max(camDistFromSim, 1), -1, 1);
      const safeIntensity = Number.isFinite(intensity) ? Math.max(0, intensity) : 1;
      const gain = clamp(safeIntensity / Math.max(distance * 0.001, 0.001), 0, 1) * 0.32;
      this.playOnce(buffer, gain, leftRightBalance, 0);
    }

    playOnce(buffer, volume = 1, leftRightBalance = 0, delay = 0)
    {
      const src = this.audioCtx.createBufferSource();
      const gain = this.audioCtx.createGain();
      const pan = this.audioCtx.createStereoPanner();
      src.buffer = buffer;
      src.loop = false;
      gain.gain.value = volume;
      pan.pan.value = clamp(leftRightBalance, -1., 1.);
      src.connect(gain).connect(pan).connect(this.audioCtx.destination);
      src.start(this.audioCtx.currentTime + delay);
    }

    playLoop(buffer, volume = 1, leftRightBalance = 0)
    {
      const src = this.audioCtx.createBufferSource();
      const gain = this.audioCtx.createGain();
      const pan = this.audioCtx.createStereoPanner();
      src.buffer = buffer;
      src.loop = true;
      gain.gain.value = volume;
      pan.pan.value = clamp(leftRightBalance, -1., 1.);
      src.connect(gain).connect(pan).connect(this.audioCtx.destination);
      src.start();
      return {gain : gain.gain, pan : pan.pan};
    }

    updateAmbientSound(Xpos, Ypos, zoom)
    {
      this.#pollAmbientSoundReadback();

      const now = performance.now();
      const camDistFromSim = cellHeight * sim_res_x * 0.5 / zoom; // assuming 90° HFOV
      if (!this.#ambientReadbackSync && camDistFromSim < 5000 &&
          now - this.#lastAmbientReadbackRequest >= 500) {
        const sampleWidth = Math.floor(clamp(camDistFromSim / cellHeight * 3, 30, 200));
        const sampleWidth_2 = Math.floor(sampleWidth / 2);
        const simXpos = Math.floor((-Xpos + 1) * 0.5 * sim_res_x);
        const simYpos = clamp(Math.floor((-Ypos * sim_aspect + 1) * 0.5 * sim_res_y), 0, sim_res_y - 1);
        if (!this.#ambientWallReadbackBuffer) {
          this.#ambientWallReadbackBuffer = gl.createBuffer();
          if (!this.#ambientWallReadbackBuffer)
            throw new Error('Unable to allocate ambient-audio surface readback buffer.');
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#ambientWallReadbackBuffer);
          gl.bufferData(gl.PIXEL_PACK_BUFFER, this.#ambientReadbackWallValues.byteLength, gl.STREAM_READ);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, wallFrameBuff);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#ambientWallReadbackBuffer);
        gl.readBuffer(gl.COLOR_ATTACHMENT2);
        gl.readPixels(simXpos - sampleWidth_2, simYpos, sampleWidth, 1, gl.RGBA_INTEGER, gl.BYTE, 0);
        const readbackSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        if (!readbackSync) {
          gl.deleteBuffer(this.#ambientWallReadbackBuffer);
          this.#ambientWallReadbackBuffer = null;
          throw new Error('Unable to synchronize ambient-audio pixel readback.');
        }

        this.#ambientReadbackSync = readbackSync;
        this.#ambientReadbackSample = {
          sampleWidth,
          sampleWidth_2,
          camDistFromSim,
          simXpos,
          simYpos,
          soundRevision : this.#ambientSoundRevision,
          stage : 'wall'
        };
        this.#lastAmbientReadbackRequest = now;
      }

      if (airplaneMode) {
        let camXnorm = 1. - (cam.curXpos + 1.0) / 2.0;
        let camYnorm = 1. - (cam.curYpos * sim_aspect + 1.0) / 2.0;

        //    console.log(camXnorm, airplane.phys.pos.x);

        const vecCamToPlaneOnFlatSimArea = airplane.phys.pos.copy().subtract(new Vec2D(camXnorm * cellHeight * sim_res_x, camYnorm * cellHeight * sim_res_y));

        const distCamToPlane = new Vec2D(vecCamToPlaneOnFlatSimArea.mag(), camDistFromSim).mag();

        const horizontalAngleCamToPlane = new Vec2D(camDistFromSim, vecCamToPlaneOnFlatSimArea.x).angle() * radToDeg;

        this.jetEngineSound.update(airplane.getN1(), distCamToPlane, horizontalAngleCamToPlane);
      }
    }

    #pollAmbientSoundReadback()
    {
      if (!this.#ambientReadbackSync)
        return;
      if (gpuDownloadsDeferred()) // see gpuDownloadsDeferred: a download is a driver flush
        return;

      const status = gl.clientWaitSync(this.#ambientReadbackSync, 0, 0);
      if (status == gl.WAIT_FAILED) {
        this.#cancelAmbientSoundReadback();
        throw new Error('Unable to wait for ambient-audio pixel readback.');
      }
      if (status != gl.ALREADY_SIGNALED && status != gl.CONDITION_SATISFIED)
        return;

      const sample = this.#ambientReadbackSample;
      gl.deleteSync(this.#ambientReadbackSync);
      this.#ambientReadbackSync = null;

      if (sample.stage == 'wall') {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#ambientWallReadbackBuffer);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.#ambientReadbackWallValues);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        sample.justAboveSurfaceCellY = clamp(
          sample.simYpos - this.#ambientReadbackWallValues[sample.sampleWidth_2 * 4 + 2] + 3,
          0,
          sim_res_y - 1
        );
        if (!this.#ambientWeatherReadbackBuffer) {
          this.#ambientWeatherReadbackBuffer = gl.createBuffer();
          if (!this.#ambientWeatherReadbackBuffer)
            throw new Error('Unable to allocate ambient-audio weather readback buffer.');
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#ambientWeatherReadbackBuffer);
          gl.bufferData(gl.PIXEL_PACK_BUFFER, Float32Array.BYTES_PER_ELEMENT * 8, gl.STREAM_READ);
        } else {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#ambientWeatherReadbackBuffer);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.readPixels(sample.simXpos, sample.justAboveSurfaceCellY, 1, 1, gl.RGBA, gl.FLOAT, 0);
        gl.readBuffer(gl.COLOR_ATTACHMENT1);
        gl.readPixels(sample.simXpos, sample.justAboveSurfaceCellY, 1, 1, gl.RGBA, gl.FLOAT, 16);
        this.#ambientReadbackSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        if (!this.#ambientReadbackSync) {
          gl.deleteBuffer(this.#ambientWeatherReadbackBuffer);
          this.#ambientWeatherReadbackBuffer = null;
          throw new Error('Unable to synchronize ambient-audio weather readback.');
        }
        sample.stage = 'weather';
        return;
      }

      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#ambientWeatherReadbackBuffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.#ambientReadbackBaseValues);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 16, this.#ambientReadbackWaterValues);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.#ambientReadbackSample = null;
      this.#applyAmbientSoundSample(sample);
    }

    resetAmbientReadback()
    {
      // A reset invalidates the atmosphere, not the decoded audio assets. Drop
      // only the in-flight wall/weather samples and their staging buffers.
      this.#ambientSoundRevision++;
      this.#lastAmbientReadbackRequest = 0;
      this.#cancelAmbientSoundReadback();
    }

    #cancelAmbientSoundReadback()
    {
      if (this.#ambientReadbackSync)
        gl.deleteSync(this.#ambientReadbackSync);
      if (this.#ambientWallReadbackBuffer)
        gl.deleteBuffer(this.#ambientWallReadbackBuffer);
      if (this.#ambientWeatherReadbackBuffer)
        gl.deleteBuffer(this.#ambientWeatherReadbackBuffer);
      this.#ambientReadbackSync = null;
      this.#ambientWallReadbackBuffer = null;
      this.#ambientWeatherReadbackBuffer = null;
      this.#ambientReadbackSample = null;
    }

    #applyAmbientSoundSample(sample)
    {
      if (sample.soundRevision != this.#ambientSoundRevision || !guiControls.sound || guiControls.paused)
        return;

      const {sampleWidth, sampleWidth_2, camDistFromSim, justAboveSurfaceCellY} = sample;
      const cellsAboveSurface = this.#ambientReadbackWallValues[sampleWidth_2 * 4 + 2];
      const camHeightAboveSurface = cellsAboveSurface * cellHeight;
      const distanceToSurface = new Vec2D(camDistFromSim, camHeightAboveSurface).mag();
      const distVolumeMult = map_range_C(
        1.0 / (clamp(distanceToSurface, 1000, 5000) / 1000.0), 0.2, 1.0, 0.0, 1.0
      );
      const sampleWidth_3 = Math.floor(sampleWidth / 3);
      // Left/right gain sums as plain numbers: this loop allocates up to two
      // Vec2D objects per sampled column (400 at the widest sample) every time a
      // sample lands, i.e. twice a second while the camera is low. The sums are
      // the same to the last bit — Vec2D.mult/add only ever accumulated them.
      let forestX = 0, forestY = 0, beachX = 0, beachY = 0, urbanX = 0, urbanY = 0;
      const wallValues = this.#ambientReadbackWallValues;

      for (let i = 0; i < sampleWidth; i++) {
        const leftGain = clamp((sampleWidth_3 - Math.abs(i - sampleWidth_3)) / (sampleWidth_3 * sampleWidth_3), 0., 1.);
        const rightGain = clamp((sampleWidth_3 - Math.abs(i - sampleWidth_3 * 2)) / (sampleWidth_3 * sampleWidth_3), 0., 1.);
        const wallType = wallValues[i * 4];

        if (wallType == 1) {
          const vegetationNorm = wallValues[i * 4 + 3] / 127.0;
          forestX += leftGain * vegetationNorm;
          forestY += rightGain * vegetationNorm;
        } else if (wallType == 2) {
          beachX += leftGain;
          beachY += rightGain;
        } else if (wallType == 4 || wallType == 6) {
          urbanX += leftGain;
          urbanY += rightGain;
        }
      }

      const forestMult = distVolumeMult * 0.15;
      this.setAmbientSoundLeftRight('forest_sound', 'forest.mp3', forestX * forestMult, forestY * forestMult);
      this.setAmbientSoundLeftRight('beach_sound', 'beach.mp3', beachX * distVolumeMult, beachY * distVolumeMult);
      this.setAmbientSoundLeftRight('urban_sound', 'urban.mp3', urbanX * distVolumeMult, urbanY * distVolumeMult);

      const baseTextureValues = this.#ambientReadbackBaseValues;
      const windVolume = Math.abs(baseTextureValues[0]) * 10.0 * distVolumeMult;
      this.setAmbientSoundGainAndPan('wind_sound', 'wind.mp3', windVolume);

      const tempC = KtoC(potentialToRealT(baseTextureValues[3], justAboveSurfaceCellY));
      let rainVolume = 0;
      if (tempC > 0) {
        rainVolume = Math.pow(this.#ambientReadbackWaterValues[2] * 0.5, 0.5);
        rainVolume *= map_range_C(tempC, 0., 3., 0., 1.);
        rainVolume *= distVolumeMult;
      }
      this.setAmbientSoundGainAndPan('rain_sound', 'rain.mp3', rainVolume);
    }

    setSoundGainAndPan(sound, gain, pan = 0.0)
    {
      if (!sound)
        return;

      sound.gain.value = Number.isFinite(gain) ? gain : 0;
      sound.pan.value = Number.isFinite(pan) ? pan : 0;
    }

    mute()
    {
      this.#ambientSoundRevision++;
      this.#cancelAmbientSoundReadback();
      this.setAmbientSoundGainAndPan('forest_sound', 'forest.mp3', 0);
      this.setAmbientSoundGainAndPan('beach_sound', 'beach.mp3', 0);
      this.setAmbientSoundGainAndPan('urban_sound', 'urban.mp3', 0);
      this.setAmbientSoundGainAndPan('rain_sound', 'rain.mp3', 0);
      this.setAmbientSoundGainAndPan('wind_sound', 'wind.mp3', 0);
      this.jetEngineSound.mute();
    }
  }

  // AIRPLANE

  class PIDController
  {
    #previousValue;
    #previousError;
    integral;

    constructor(kp, ki, kd, iThreshold)
    {
      this.kp = kp; // Proportional gain
      this.ki = ki; // Integral gain
      this.kd = kd; // Derivative gain
      this.iThreshold = iThreshold;
      this.resetState();
    }

    resetState()
    {
      this.#previousValue = 0;
      this.#previousError = 0;
      this.integral = 0;
    }

    update(setpoint, measuredValue)
    {
      const error = setpoint - measuredValue;

      const derivative = error - this.#previousError;

      let integralActive =
        this.iThreshold == null || (Math.abs(error) < this.iThreshold && Math.abs(derivative) < this.iThreshold / 100.); // only adjust integral if already close and stable to target

      if (integralActive)
        this.integral += error;
      else
        this.integral = 0;

      this.#previousError = error;
      this.#previousValue = measuredValue;

      let totalOutput = this.kp * error + this.kd * derivative;

      if (integralActive) {
        totalOutput += this.ki * this.integral;
      }

      return totalOutput;
    }
  }

  class Autopilot
  {
    mode;
    autoThrottleEnabled;
    targetPitch;
    targetAltitude;
    targetIAS;
    targetGlideslope;

    // dependencies:
    #instrumentPanel;
    #airplane;

    constructor(airplane)
    {
      this.#airplane = airplane;
      // PID for altitude to pitch
      this.altitudePID = new PIDController(0.04, 0.00003, 20.0, 100.0);
      // PID for pitch to elevator
      this.pitchPID = new PIDController(0.4, 0.001, 20.0, 5.0, true); // 0.5, 0.001, 100.0

      this.speedPID = new PIDController(0.05, 0.00005, 1.0, 10.0);

      // PID for glideslope to pitch
      this.glideslopePID = new PIDController(2.0, 0.0015, 5.0, 3.0);

      this.targetPitch = 0.0;
      this.targetAltitude = 5000.0;
      this.targetIAS = 0.0;
      this.mode = 'ALTITUDE';

      this.autoThrottleEnabled = false;

      this.targetGlideslope = -3.0;
    }

    bindInstrumentPanel(instrumentPanel) { this.#instrumentPanel = instrumentPanel; }

    setMode(mode) { this.mode = mode; }

    setAutoThrottle(ATHR_state) { this.autoThrottleEnabled = ATHR_state; }

    resetState()
    {
      this.altitudePID.resetState();
      this.pitchPID.resetState();
      this.speedPID.resetState();
      this.glideslopePID.resetState();
    }

    update(pitchAttitude, altitude, trueVel, IAS, vecToRunway, gearOnGround)
    {
      let targetIAS = this.targetIAS;

      switch (this.mode) {

      case 'ALTITUDE':
        this.targetPitch = clamp(this.altitudePID.update(this.targetAltitude, altitude) + 3.0, -6.0, 10.0); // add 3.0 degree pitch bias

        this.targetPitch *= 1.0 - Math.abs(trueVel.y) * 0.03;                                               // limit vertical speed

        break;
      case 'AUTOLAND':

        if (vecToRunway.x <= 4000) {
          this.#airplane.setGear(true);
        }

        let currentGlideslope = trueVel.angle() * radToDeg;
        let adjustedTargetGlideslope = 0.0;

        if (vecToRunway.x <= 200) {
          adjustedTargetGlideslope = Math.max((vecToRunway.y - 10) * -0.08, -2.0); // flare
          // targetGlideslope = Math.max(targetGlideslope, currentGlideslope); // prevent acelerating down when entering at shallow angle
          targetIAS = 0.0;

        } else {

          let slopeToRunway = vecToRunway.angle() * radToDeg;

          adjustedTargetGlideslope = this.targetGlideslope + clamp((slopeToRunway - this.targetGlideslope) * 3.0, -5.0, 3.0); // move towards ideal glideslope

          targetIAS = map_range_C(vecToRunway.x, 2000, 15000, 95, 128);                                                       // target speed depend on distance to runway
          this.#instrumentPanel.setTargetIAS(msToKnots(targetIAS));
        }

        this.targetPitch = clamp(this.glideslopePID.update(adjustedTargetGlideslope, currentGlideslope) + 0.0, -6.0, 10.0);

        break;
      }


      let throttle = clamp(this.speedPID.update(targetIAS, IAS) + 0.60, 0.0, 1.0); // add 60% thrust bias

      // console.log(this.targetAltitude, altitude, this.targetPitch);

      let elevator = clamp(this.pitchPID.update(this.targetPitch, pitchAttitude) + 0.2, -1.0, 1.0);


      if (gearOnGround) {
        elevator = 0.40;
        throttle = -1.0;
      }

      //  console.log(this.#desiredPitch, pitchAttitude, elevator);

      return [ elevator, throttle ];
    }
  }

  class N1Indicator
  {
    container;
    percentText;
    fillArc;
    arcLength;

    constructor(parentElement)
    {
      this.container = document.createElement('div');
      this.container.innerHTML += `
          <svg class="gauge" viewBox="0 90 320 90" aria-hidden="true">
            <path class="bg-arc" d="M40 140 A120 120 0 0 1 280 140" />
            <path id="fillArc" class="fill-arc" d="M40 140 A120 120 0 0 1 280 140" />
            <text id="percentText" x="160" y="140" class="value">0%</text>
          </svg>
      `;

      this.percentText = this.container.querySelector('#percentText');
      this.fillArc = this.container.querySelector('#fillArc');

      this.arcLength = this.fillArc.getTotalLength();
      this.fillArc.style.strokeDasharray = this.arcLength + ' ' + this.arcLength;
      this.fillArc.style.strokeDashoffset = this.arcLength;

      parentElement.appendChild(this.container);
    }

    getColor(p)
    {
      if (p < 80) {
        const ratio = p / 80;
        const r = Math.round(0 + ratio * 255);
        const g = 255;
        return `rgb(${r},${g},0)`;
      } else if (p < 100) {
        const ratio = (p - 90) / 10;
        const r = 255;
        const g = Math.round(255 - ratio * 155);
        return `rgb(${r},${g},0)`;
      } else {
        return `rgb(255,0,0)`;
      }
    }

    update(N1)
    {
      const p = N1 * 100.;
      this.percentText.textContent = p.toFixed(1) + '%';
      this.fillArc.style.stroke = this.getColor(p);
      const offset = this.arcLength * (1 - p / 100);
      this.fillArc.style.strokeDashoffset = offset;
    }
  }

  class InstrumentPanel
  {
    #instrumentCanvas;
    #panelImg;
    #targetAltInput;
    #targetIASInput;
    #targetGlideslopeInput;
    #autolandButton;
    #autoThrottleButton;
    #altHoldButton;
    #panelDiv;
    #N1Indicator;

    // dependencies:
    #autopilot

    constructor(autopilot)
    {
      this.#autopilot = autopilot;
      this.#panelDiv = document.createElement('div');
      this.#instrumentCanvas = document.createElement('canvas');
      this.#instrumentCanvas.width = 800;
      this.#instrumentCanvas.height = 660;
      this.#panelDiv.style.opacity = 0.7;
      this.#panelDiv.style.position = 'absolute';
      this.#panelDiv.style.bottom = 0;
      this.#panelDiv.style.right = 0;
      this.#panelDiv.style.left = 'auto';
      this.loadImages().catch(error => console.error('Autopilot panel image could not be loaded.', error));
      this.genAutopilotBar(this.#panelDiv);
      this.#panelDiv.appendChild(this.#instrumentCanvas);
      body.appendChild(this.#panelDiv);
    }

    setDisplaySideRight(right)
    {
      if (right) {
        this.#panelDiv.style.right = 0;
        this.#panelDiv.style.left = 'auto';
      } else { // left
        this.#panelDiv.style.right = 'auto';
        this.#panelDiv.style.left = 0;
      }
    }

    setMode_AUTOLAND(on)
    {
      if (on) {
        this.#autopilot.setMode('AUTOLAND');
        this.#altHoldButton.checked = false;
      } else {
        this.#autopilot.setMode('NONE');
      }
    }

    setMode_ALTITUDE(on)
    {
      if (on) {
        this.#autopilot.setMode('ALTITUDE');
        this.#autolandButton.checked = false;
      } else {
        this.#autopilot.setMode('NONE');
      }
    }

    setAutoThrottle(ATHR_state) { this.#autopilot.setAutoThrottle(ATHR_state); }

    genAutopilotBar(panelDiv)
    {
      const container = document.createElement('div');

      const speedLabel = document.createElement('label');
      speedLabel.style = 'position: absolute; left: 10px;';

      this.#targetIASInput = document.createElement('input');
      this.#targetIASInput.type = 'number';
      this.#targetIASInput.id = 'speed';
      this.#targetIASInput.className = 'autopilotNumberInput';
      this.#targetIASInput.min = '0';
      this.#targetIASInput.max = '330';
      this.#targetIASInput.step = '5';
      this.#targetIASInput.value = '220';
      this.#targetIASInput.style = 'width: 150px;';
      this.#targetIASInput.addEventListener('wheel', (e) => { e.stopPropagation(); });
      this.#targetIASInput.addEventListener('keydown', (e) => { e.stopPropagation(); });
      speedLabel.appendChild(this.#targetIASInput);

      const speedSpan = document.createElement('span');
      speedSpan.textContent = 'KT';
      speedSpan.style = 'position: absolute; right: 100px;';
      speedLabel.appendChild(speedSpan);
      container.appendChild(speedLabel);

      this.#autoThrottleButton = document.createElement('input');
      this.#autoThrottleButton.type = 'checkbox';
      this.#autoThrottleButton.id = 'athr';
      this.#autoThrottleButton.className = 'airbus-switch';
      this.#autoThrottleButton.addEventListener('change', () => this.setAutoThrottle(this.#autoThrottleButton.checked));
      container.appendChild(this.#autoThrottleButton);

      let athrLabel = document.createElement('label');
      athrLabel.htmlFor = 'athr';
      athrLabel.className = 'airbus-label';
      athrLabel.innerHTML = 'A/THR';
      athrLabel.style = 'position: absolute; left: 200px;';
      container.appendChild(athrLabel);

      this.#N1Indicator = new N1Indicator(container);

      const glideSlopeLabel = document.createElement('label');
      glideSlopeLabel.style = 'position: absolute; left: 420px;';

      this.#targetGlideslopeInput = document.createElement('input');
      this.#targetGlideslopeInput.type = 'number';
      this.#targetGlideslopeInput.id = 'targetGlideSlopeInput';
      this.#targetGlideslopeInput.className = 'autopilotNumberInput';
      this.#targetGlideslopeInput.name = 'altitude';
      this.#targetGlideslopeInput.min = '2';
      this.#targetGlideslopeInput.max = '6';
      this.#targetGlideslopeInput.step = '1';
      this.#targetGlideslopeInput.value = '3';
      this.#targetGlideslopeInput.style.width = '55px';
      this.#targetGlideslopeInput.addEventListener('wheel', (e) => { e.stopPropagation(); });
      this.#targetGlideslopeInput.addEventListener('keydown', (e) => { e.stopPropagation(); });
      glideSlopeLabel.appendChild(this.#targetGlideslopeInput);

      const glidSlopeSpan = document.createElement('span');
      glidSlopeSpan.textContent = '°';
      glidSlopeSpan.style = 'position: absolute; right: 20px;';
      glideSlopeLabel.appendChild(glidSlopeSpan);
      container.appendChild(glideSlopeLabel);

      this.#autolandButton = document.createElement('input');
      this.#autolandButton.type = 'checkbox';
      this.#autolandButton.id = 'autoland';
      this.#autolandButton.className = 'airbus-switch';
      this.#autolandButton.addEventListener('change', e => {this.setMode_AUTOLAND(e.target.checked)});
      container.appendChild(this.#autolandButton);

      let autolandLabel = document.createElement('label');
      autolandLabel.htmlFor = 'autoland';
      autolandLabel.className = 'airbus-label';
      autolandLabel.innerHTML = 'LAND';
      autolandLabel.style = 'position: absolute; left: 500px;';
      container.appendChild(autolandLabel);

      this.#altHoldButton = document.createElement('input');
      this.#altHoldButton.type = 'checkbox';
      this.#altHoldButton.id = 'althold';
      this.#altHoldButton.className = 'airbus-switch';
      this.#altHoldButton.addEventListener('change', e => {this.setMode_ALTITUDE(e.target.checked)});
      container.appendChild(this.#altHoldButton);

      let altLabel = document.createElement('label');
      altLabel.htmlFor = 'althold';
      altLabel.className = 'airbus-label';
      altLabel.innerHTML = 'ALT';
      altLabel.style = 'position: absolute; left: 600px;';
      container.appendChild(altLabel);


      const targetAltitudeLabel = document.createElement('label');

      this.#targetAltInput = document.createElement('input');
      this.#targetAltInput.type = 'number';
      this.#targetAltInput.id = 'altitude';
      this.#targetAltInput.className = 'autopilotNumberInput';
      this.#targetAltInput.name = 'altitude';
      this.#targetAltInput.min = '0';
      this.#targetAltInput.max = '40000';
      this.#targetAltInput.step = '100';
      this.#targetAltInput.value = '10000';
      this.#targetAltInput.style.width = '55px';
      this.#targetAltInput.style = 'position: absolute; left: 670px;';
      this.#targetAltInput.addEventListener('wheel', (e) => { e.stopPropagation(); });
      this.#targetAltInput.addEventListener('keydown', (e) => { e.stopPropagation(); });
      targetAltitudeLabel.appendChild(this.#targetAltInput);

      const targetAltSpan = document.createElement('span');
      targetAltSpan.textContent = 'ft';
      targetAltSpan.style = 'position: absolute; right: 70px;';
      targetAltitudeLabel.appendChild(targetAltSpan);

      container.appendChild(targetAltitudeLabel);


      container.style = 'height: 60px; display: flex; justify-content: space-between; align-items: center; background-color: #222222; color: white';

      panelDiv.appendChild(container);

      this.setMode_ALTITUDE();
    }

    setTargetIAS(targetIAS) { this.#targetIASInput.value = targetIAS.toFixed(0); }


    getTargetAlt() { return this.#targetAltInput.value / mToFt; }
    getTargetIAS() { return knotsToMs(this.#targetIASInput.value); }
    getTargetGlideslope() { return -this.#targetGlideslopeInput.value; }

    remove()
    {
      this.#instrumentCanvas.remove();
      this.#panelDiv.remove()
    }

    async loadImages() { this.#panelImg = await loadImage('resources/img/Panel.png'); }

    async display(pitchAngle, airAngle, altitude, radarAltitude, IAS, trueVel, OAT_C, throttle, N1, elevator, targetPitch, autopilotEn, gearStatus, runwayPointer, vecToRunway, brake, hazardText = '')
    {
      let ctx = this.#instrumentCanvas.getContext('2d');
      let width = this.#instrumentCanvas.width - 50;
      let height = this.#instrumentCanvas.height;
      const topBarHeight = 50;
      let mainHeight = height - topBarHeight; // height of virtual horizon part

      let targetAltitude = this.getTargetAlt();
      let targetIAS = this.getTargetIAS();

      // ATTITUDE INDICATOR / VIRTUAL HORIZON:

      const pixPerDeg = 15.0;

      let y0 = mainHeight / 2 + topBarHeight + pitchAngle * pixPerDeg; // y pos of 0 deg pitch line

      ctx.beginPath();
      ctx.rect(0, -1000, width, 1000 + y0);
      ctx.fillStyle = '#05A3ED'; // blue
      ctx.fill();
      ctx.beginPath();
      ctx.rect(0, y0, width, 1500);
      ctx.fillStyle = '#F0843C'; // brown
      ctx.fill();


      ctx.strokeStyle = 'white';
      ctx.fillStyle = 'white';
      ctx.beginPath();
      for (let i = Math.round((pitchAngle) / 10) * 10 - 50; i < pitchAngle + 50; i += 2.5) {
        let y = y0 - i * pixPerDeg;
        if (i % 10 == 0) {
          ctx.moveTo(width / 2 - width * 0.15, y);
          ctx.lineTo(width / 2 + width * 0.15, y);
          if (i != 0) {
            ctx.fillText(i, width / 2 - width * 0.25, y + 12);
            ctx.fillText(i, width / 2 + width * 0.21, y + 12);
          }
        } else if (i % 5 == 0) {
          ctx.moveTo(width / 2 - width * 0.075, y);
          ctx.lineTo(width / 2 + width * 0.075, y);
        } else { // 2.5 deg
          ctx.moveTo(width / 2 - width * 0.0375, y);
          ctx.lineTo(width / 2 + width * 0.0375, y);
        }
      }
      ctx.stroke();
      ctx.strokeStyle = 'yellow';
      ctx.beginPath();
      let moveIndY = mainHeight / 2 + topBarHeight + (pitchAngle - trueVel.angle() * radToDeg) * pixPerDeg; // airAngle
      ctx.moveTo(width / 2 - width * 0.15, moveIndY);
      ctx.lineTo(width / 2 + width * 0.15, moveIndY);
      ctx.stroke();

      ctx.strokeStyle = 'green';
      ctx.beginPath();
      let targIndY = mainHeight / 2 + topBarHeight + (pitchAngle - targetPitch) * pixPerDeg;
      ctx.moveTo(width / 2 - width * 0.15, targIndY);
      ctx.lineTo(width / 2 + width * 0.15, targIndY);
      ctx.stroke();

      if (vecToRunway.x < 150000) {
        ctx.strokeStyle = 'blue';
        ctx.beginPath();
        let runwayIndY = mainHeight / 2 + topBarHeight + (pitchAngle - runwayPointer) * pixPerDeg;
        ctx.moveTo(width / 2 - width * 0.15, runwayIndY);
        ctx.lineTo(width / 2 + width * 0.15, runwayIndY);
        ctx.stroke();
        ctx.fillStyle = 'blue';
        ctx.font = '20px "Segoe UI", Tahoma, sans-serif';
        ctx.fillText(printDistance(vecToRunway.x), width / 2 - width * 0.15 - 70, runwayIndY - 5);
        ctx.fillText(printDistance(vecToRunway.y + 7.5), width / 2 + width * 0.15, runwayIndY - 5);
        ctx.fillText((vecToRunway.angle() * radToDeg).toFixed(1) + ' °', width / 2 + width * 0.23, runwayIndY - 5);
      }

      if (this.#panelImg)
        ctx.drawImage(this.#panelImg, 0, topBarHeight, width, mainHeight);

      // ALTITUDE INDICATOR:

      const altIndXpos = 640; // pos of vertical line

      ctx.beginPath();
      ctx.moveTo(altIndXpos, topBarHeight);
      ctx.lineTo(altIndXpos, height);
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'white';
      ctx.fillStyle = 'white';
      ctx.stroke();
      ctx.font = '30px "Segoe UI", Tahoma, sans-serif';

      let unit = ' m'

      if (guiControls.lengthUnit == 'LENGTH_UNIT_IMPERIAL')
      {
        altitude *= mToFt;
        radarAltitude *= mToFt;
        targetAltitude *= mToFt;
        unit = ' ft'
      }

      const pxPerAlt = 0.65;
      const altRange = 500; // + and -

      ctx.beginPath();
      for (let i = Math.round((altitude - altRange) / 100) * 100; i < altitude + altRange; i += 50) {
        let y = mainHeight / 2 + topBarHeight - (i - altitude) * pxPerAlt;
        if (i % 100 == 0) {
          ctx.moveTo(altIndXpos, y);
          ctx.lineTo(altIndXpos + 20, y);
          ctx.fillText(i, altIndXpos + 25, y + 12);
        } else {
          ctx.moveTo(altIndXpos, y);
          ctx.lineTo(altIndXpos + 10, y);
        }
      }
      ctx.stroke();
      ctx.fillStyle = 'black';
      ctx.fillRect(altIndXpos - 3, mainHeight / 2 + topBarHeight - 25, 113, 50);
      ctx.fillStyle = 'white';
      ctx.fillText(altitude.toFixed(0) + unit, altIndXpos, mainHeight / 2 + topBarHeight + 10);

      // Show ground level
      ctx.beginPath();
      ctx.fillStyle = '#aa0000aa';
      ctx.fillRect(altIndXpos - 3, mainHeight / 2 + topBarHeight + radarAltitude * pxPerAlt, 100, 500);

      // Show target altitude
      ctx.beginPath();
      let targetAltY = mainHeight / 2 + topBarHeight + (altitude - targetAltitude) * pxPerAlt;
      ctx.moveTo(altIndXpos, targetAltY);
      ctx.lineTo(altIndXpos + 100, targetAltY);
      ctx.strokeStyle = 'green';
      ctx.stroke();

      // VELOCITY INDICATOR:
      const velIndXpos = 110;
      ctx.beginPath();
      ctx.moveTo(velIndXpos, topBarHeight);
      ctx.lineTo(velIndXpos, height);
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'white';
      ctx.fillStyle = 'white';
      ctx.stroke();
      ctx.font = '30px "Segoe UI", Tahoma, sans-serif';

      let stallSpeed = 70.0; // m/s
      let overSpeed = 173.0; // m/s

      if (guiControls.speedUnit == 'SPEED_UNIT_KT') {
        IAS = msToKnots(IAS);
        targetIAS = msToKnots(targetIAS);
        stallSpeed = msToKnots(stallSpeed);
        overSpeed = msToKnots(overSpeed);
        unit = ' kt'
      } else {
        unit = ' km/h'
        IAS *= 3.6; // convert m/s to km/h
        targetIAS *= 3.6;
        stallSpeed *= 3.6;
        overSpeed *= 3.6;
      }

      const pxPerVel = 10.0;
      const velRange = 35; // + and -

      ctx.beginPath();
      for (let i = Math.max(Math.round((IAS) / 10) * 10 - velRange, 0); i < IAS + velRange; i += 5) {
        let y = mainHeight / 2 + topBarHeight - (i - IAS) * pxPerVel;
        if (i % 10 == 0) {
          ctx.moveTo(velIndXpos - 20, y);
          ctx.lineTo(velIndXpos, y);
          ctx.fillText(i, 0, y + 12);
        } else {
          ctx.moveTo(velIndXpos - 10, y);
          ctx.lineTo(velIndXpos, y);
        }
      }
      ctx.stroke();
      ctx.fillStyle = 'black';
      ctx.fillRect(0, mainHeight / 2 + topBarHeight - 25, velIndXpos + 3, 50);
      ctx.fillStyle = 'white';
      ctx.fillText(IAS.toFixed(0) + unit, 0, mainHeight / 2 + topBarHeight + 10);

      // Show stall speed
      ctx.beginPath();
      ctx.fillStyle = '#aa0000aa';
      ctx.fillRect(0, mainHeight / 2 + topBarHeight + (IAS - stallSpeed) * pxPerVel, velIndXpos + 3, 5000);

      // Show over speed
      ctx.beginPath();
      ctx.fillStyle = '#aa0000aa';
      ctx.fillRect(0, mainHeight / 2 + topBarHeight + (IAS - overSpeed) * pxPerVel - 5000, velIndXpos + 3, 5000);

      // Show target IAS
      ctx.beginPath();
      let targetIasY = mainHeight / 2 + topBarHeight + (IAS - targetIAS) * pxPerVel;
      ctx.moveTo(0, targetIasY);
      ctx.lineTo(velIndXpos + 3, targetIasY);
      ctx.strokeStyle = 'green';
      ctx.stroke();

      // VERTICAL VElOCITY INDICATOR
      ctx.fillStyle = 'black';
      ctx.fillRect(width, topBarHeight, 50, mainHeight);
      let hue = clamp(120.0 + trueVel.y * 10.0, 0.0, 200.0);
      ctx.fillStyle = `hsl(${hue}, 100%, 50%)`;

      let verticalSpeedIndicatorVal = trueVel.y < 0 ? Math.sqrt(-trueVel.y) : -Math.sqrt(trueVel.y);
      ctx.fillRect(width + 10, mainHeight / 2 + topBarHeight, 30, verticalSpeedIndicatorVal * 40.);

      ctx.fillStyle = 'black';
      ctx.fillRect(width, mainHeight / 2 + topBarHeight - 13, 50, 26);

      const [veloStr, unitStr] = printVerticalVelocity(trueVel.y);

      ctx.font = '20px "Segoe UI", Tahoma, sans-serif';
      ctx.fillStyle = 'white';
      ctx.fillText(veloStr, width, mainHeight / 2 + topBarHeight + 6);
      ctx.fillText(unitStr, width + 10, mainHeight / 2 + topBarHeight + 22);

      // OVERHEAD
      ctx.fillStyle = '#222222';
      ctx.fillRect(0, 0, this.#instrumentCanvas.width, topBarHeight);

      ctx.fillStyle = '#00FFFF';
      ctx.font = '30px "Segoe UI", Tahoma, sans-serif';
      ctx.fillText('🌡 ' + printTemp(OAT_C), 0, 40);

      ctx.fillStyle = '#FFFF00';
      ctx.fillText('🎚️ ' + throttle.toFixed() + ' %', 140, 40);

      this.#N1Indicator.update(N1);

      let gearStatusIndicator = '';
      if (gearStatus == 'UP') {
        gearStatusIndicator = 'UP';
        ctx.fillStyle = '#444444';
      } else if (gearStatus == 'EXTENDING' || gearStatus == 'RETRACTING') {
        gearStatusIndicator = 'UNLK';
        ctx.fillStyle = '#FF0000';
      } else if (gearStatus == 'DOWN') {
        gearStatusIndicator = '▽▽▽';
        ctx.fillStyle = '#00FF00';
      }
      ctx.fillText(gearStatusIndicator, 290, 40);


      let AOA = pitchAngle - airAngle;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText('∠ ' + AOA.toFixed(1) + '°', 410, 40);

      if (AOA > 14.0) {
        ctx.fillStyle = '#FF0000';
        ctx.fillText('STALL!', 605, 40);
      }

      if (autopilotEn) {
        ctx.fillStyle = '#00FF00';
        ctx.fillText('AP', 540, 40);
      }

      if (IAS > overSpeed) {
        ctx.fillStyle = '#FF0000';
        ctx.fillText('Overspeed!', 605, 40);
      }

      // BELOW VIRTUAL HORIZON

      ctx.fillStyle = '#AAA';
      ctx.fillText('GS: ' + printVelocity(trueVel.mag()), 130, 640);

      if (brake) {
        ctx.fillStyle = '#F00';
        ctx.fillText('BRAKE', 340, 640);
      }

      if (hazardText) {
        ctx.fillStyle = /STRIKE|TORNADO|WINDSHEAR/.test(hazardText) ? '#FF3B30' : '#FFCC00';
        ctx.fillText(hazardText, 220, 595);
      }

      ctx.fillStyle = '#AAA';
      ctx.fillText('ELE: ' + elevator.toFixed(2), 500, 640);
    }
  }


  const dt = 1. / FPS;

  class PhysicsObject
  {        // 2D PhysicsObject
    m;     // mass in kg
    I;     // moment of inertia
    pos;   // in meters
    vel;   // in m/s
    angle; // radians
    aVel;  // angular velocity in rad/s

    constructor(m, I, x, y, vx, vy)
    {
      this.m = m;
      this.I = I;
      this.pos = new Vec2D(x, y);
      this.vel = new Vec2D(vx, vy);
      this.angle = 0.0;
      this.aVel = 0.0;
    }

    applyAcceleration(a) { this.vel.add(a.mult(dt)); }

    applyForce(F, pos) // position relative to center
    {
      F.mult(dt);
      this.vel.add(F.copy().div(this.m)); // simply apply force at center of mass
      if (pos != null) {                  // apply torque if force not applied at the center of mass

        let angleToCm = pos.angle();      // angle to center of mass

                                          // console.log(F);
        F.rotate(-angleToCm); // make force vector perpendicular to vector to center off mass

                              // console.log('After rotating ', F, angleToCm * radToDeg);

        let torque = -F.y * pos.mag(); // if force perpendicular to vector from center, mult by dist from center
        this.aVel += torque / this.I;
      }
    }

    move(directionIsLeft)
    {
      let movementPerFrame = this.vel.copy();
      movementPerFrame.mult(dt);
      if (!directionIsLeft)
        movementPerFrame.x = -movementPerFrame.x;
      this.pos.add(movementPerFrame);
      this.pos.x = mod(this.pos.x, sim_res_x * cellHeight); // make sure airplane position stays within sim area
      this.angle += this.aVel * dt;                         // rotate
    }
  }

  class JetEngine
  {
    N1;     // 0. to 1.
    thrust; // 0. to 1.
    starting;
    started;

    constructor()
    {
      this.N1 = 0.186;
      this.starting = false;
      this.started = true;
    }

    toggle()
    {
      if (this.started) {
        this.stop();
      } else {
        this.start();
      }
    }

    start()
    {
      if (!this.started) {
        this.starting = true;
      }
    }

    stop()
    {
      this.started = false;
      this.starting = false;
    }

    update(throttle)
    {
      if (this.starting) {
        this.N1 += 0.00008;
        this.N1 *= 1.006;
        if (this.N1 >= 0.15) {
          this.starting = false;
          this.started = true;
        }
      } else if (this.started)
        this.N1 += (Math.abs(throttle) + 0.223) * 0.0042;

      this.N1 *= 0.995; // drag

      this.thrust = Math.pow(this.N1, 2.0);

      return throttle < 0. ? this.thrust * -0.7 : this.thrust;
    }
  }

  let cachedPlanePos = [0.0, -10.0, 0.0];
  let cachedPlaneDirGear = [0.0, 0.0];
  let cachedAirplaneValues = [0.0, -10.0, 0.0, 0.0];
  let hasFireOrBuiltWalls = false;
  // Per-frame fire/built-wall demand (lightning, crashes, fault arcs, smoke brush).
  // Cleared after the bloom gate reads it each frame, so it cannot latch on.
  let fireOrBuiltTransient = false;
  let hasUrbanIndusWalls = false;
  let hasRunwayWalls = false;

  class Airplane
  {
    #instrumentPanel;
    #autopilot;

    directionIsLeft; // false means right

    #relVelAngle;    // angle of velocity relative to air
    #airspeed;       // true airspeed, m/s
    #groundSpeed;
    #IAS;            // indicated airspeed, m/s
    #camFollow;
    #OAT;            // outdoor air temperature

    #radarAltitude;  // meters above ground
    #framesSinceCrash;
    #gearExtPos;     // down: 0.0  up: 7.0
    #gearOnGround;   // if the wheels are touching the ground
    #braking;

    #runwayThresholdPos;

    // Controls
    elevator;
    throttle;
    prevThrottle;

    #gearStatus; // UP EXTENDING DOWN RETRACTING
    #autopilotEnabled;
    #baseSample = new Float32Array(4 * 2 * 2);
    #waterSample = new Float32Array(4);
    #wallSample = new Int8Array(4 * 3 * 1);
    #aircraftSamplePbos = null;
    #aircraftSampleSync = null;
    #aircraftSampleReady = false;
    #aircraftRequestCell = null; // cell the pending readback is from
    #aircraftSampleCell = null;  // cell the current samples are from
    #runwayWallSample = null;
    #icingLoad = 0.0;
    #hazardAlert = '';
    #hazardAlertUntil = -1;

    jetEngine;

    phys; // physics object, containing all physical properties including position and velocity

    getClosestRunwayPos()
    {
      let Xpos = Math.floor(mod(this.phys.pos.x / cellHeight, sim_res_x));
      // let Ypos = Math.floor(clamp(this.phys.pos.y / cellHeight + 1.0, 100, sim_res_y - 1));

      let Ypos = 90;

      // console.log(Ypos);

      gl.bindFramebuffer(gl.FRAMEBUFFER, wallFrameBuff);
      gl.readBuffer(gl.COLOR_ATTACHMENT2); // walltexture
      if (!this.#runwayWallSample || this.#runwayWallSample.length !== sim_res_x * 4)
        this.#runwayWallSample = new Int8Array(sim_res_x * 4);
      var wallTextureValues = this.#runwayWallSample;
      gl.readPixels(0, Ypos, sim_res_x, 1, gl.RGBA_INTEGER, gl.BYTE, wallTextureValues);

      if (this.directionIsLeft) {
        let x = Xpos - 1;
        while (x != Xpos) {
          if (x < 0)
            x = sim_res_x - 1;

          if (wallTextureValues[x * 4 + 0] == 5) // found runway
          {
            return new Vec2D(x * cellHeight, (Ypos - wallTextureValues[x * 4 + 2]) * cellHeight + 15);
          }
          x--;
        }
      } else { // direction is right
        let x = Xpos + 1;
        while (x != Xpos) {
          if (x > sim_res_x - 1)
            x = 0;

          if (wallTextureValues[x * 4 + 0] == 5) // found runway
          {
            return new Vec2D(x * cellHeight, (Ypos - wallTextureValues[x * 4 + 2]) * cellHeight + 15);
          }
          x++;
        }
      }
      return new Vec2D(0, 0);
    }

    constructor()
    {
      this.#camFollow = true;
      this.phys = new PhysicsObject(1, 1, 0, 0);
      this.phys.pos.x = -99.0;
      this.phys.pos.y = -99.0;
      this.#IAS = 0.0;
      this.#OAT = 0.0;
      this.#airspeed = 0.0;
      this.#groundSpeed = 0.0;
      this.#autopilotEnabled = false;
      this.#gearOnGround = false;
      this.#braking = false;
      this.#runwayThresholdPos = new Vec2D(0, 0);
    }

    toggleCamFollow()
    {
      if (airplaneMode)
        this.#camFollow = !this.#camFollow;
    }

    enableAirplaneMode(autopilotEn)
    {
      this.#autopilot = new Autopilot(this);
      this.setAutopilot(autopilotEn);
      this.#instrumentPanel = new InstrumentPanel(this.#autopilot);
      this.#autopilot.bindInstrumentPanel(this.#instrumentPanel);
      airplaneMode = true;
      this.directionIsLeft = true; // left
      this.#camFollow = true;
      let M = 400 * 1000;          // mass: 400 tons
      let L = 50.0;                // effective length in meters
      let I = 1 / 12 * M * L * L;  // moment of inertia

      let simXpos = Math.floor(mouseXinSim * sim_res_x);
      let simYpos = findSimYposAboveSurfaceAtMouseX();

      let startsOnSurface = simYpos > (mouseYinSim * sim_res_y); // It is placed above the mouse position

      let planePosX = simXpos * cellHeight;
      let planePosY = Math.min(simYpos * cellHeight - (startsOnSurface ? 32.0 : 0.0), 15000.0);

      let velX = startsOnSurface ? 0.0 : map_range_C(mouseYinSim, 0.0, 1.0, -100.0, -200);

      this.phys = new PhysicsObject(M, I, planePosX, planePosY, velX, 0.0);
      this.phys.angle = startsOnSurface ? 0.0 : 5.0 * degToRad;
      this.throttle = startsOnSurface ? 0.00 : 0.40; // %

      if (startsOnSurface) {
        this.#gearStatus = 'DOWN';
        this.#gearExtPos = 0.0;
      } else {
        this.#gearStatus = 'UP';
        this.#gearExtPos = 7.0;

        this.#runwayThresholdPos = this.getClosestRunwayPos();
      }

      cam.tarZoom = 100.0;

      this.jetEngine = new JetEngine();
      this.#icingLoad = 0.0;
      this.#hazardAlert = '';
      this.#hazardAlertUntil = -1;
      // Samples left from an earlier flight are from somewhere else: wait for fresh ones.
      if (this.#aircraftSampleSync)
        gl.deleteSync(this.#aircraftSampleSync);
      this.#aircraftSampleSync = null;
      this.#aircraftSampleReady = false;
      soundSystem?.jetEngineSound.start();
    }

    changeDirection()
    {
      if (this.directionIsLeft) {
        if (!confirm('Do you want to change the flight direction to Right?'))
          return;
      } else {
        if (!confirm('Do you want to change the flight direction to Left?'))
          return;
      }
      this.directionIsLeft = !this.directionIsLeft;
      this.#instrumentPanel.setDisplaySideRight(this.directionIsLeft);
      this.#runwayThresholdPos = this.getClosestRunwayPos();
    }

    disableAirplaneMode()
    {
      airplaneMode = false;
      this.#framesSinceCrash = -1;
      this.#icingLoad = 0.0;
      this.#hazardAlert = '';
      this.#hazardAlertUntil = -1;
      this.phys.pos.x = -99.0;
      this.phys.pos.y = -99.0;
      this.#camFollow = false;
      this.display(); // run display function one more time to update uniforms
      cachedPlanePos = [0.0, -10.0, 0.0];
      cachedAirplaneValues = [0.0, -10.0, 0.0, 0.0];
      gl.useProgram(skyBackgroundDisplayProgram);
      gl.uniform3f(getUniformLoc(skyBackgroundDisplayProgram, 'planePos'), 0.0, -10.0, 0.0);
      this.#instrumentPanel.remove();
      document.body.style.cursor = 'default';
      soundSystem?.jetEngineSound.stop();
    }

    getN1() { return this.jetEngine ? this.jetEngine.N1 : 0.0; }

    onUpPressed()
    {
      if (this.throttle == 0.) {
        this.throttle = +0.01;
      }
    }

    onDownPressed()
    {
      if (this.throttle == 0.) {
        this.throttle = -0.01;
      }
    }

    setBrakes(enabled) { this.#braking = enabled; }

    toggleEngine() { this.jetEngine.toggle(); }

    toggleGear() { this.setGear(this.#gearStatus == 'UP'); }

    setGear(boolDown)
    {
      if (boolDown) {
        if (this.#gearStatus == 'UP')
          this.#gearStatus = 'EXTENDING';

      } else {
        if (this.#gearStatus == 'DOWN')
          this.#gearStatus = 'RETRACTING';
      }
    }

    // https://aviation.stackexchange.com/questions/64490/is-there-a-simple-relationship-between-angle-of-attack-and-lift-coefficient/97747#97747?newreg=547ea95b1d784abf993b7d1850dcc938
    Cl(AOA) // lift coefficient https://www.desmos.com/calculator/aeeizqvarp
    {
      let lift = 0.0;
      if ((AOA > 0. && AOA < PI / 7.23) || (AOA > 7. / 8.124 * PI && AOA < PI)) {
        lift = Math.sin(6. * AOA);
      } else {
        lift = Math.sin(2. * AOA);
      }
      return lift;
    }

    Cd(AOA) // drag coefficient
    {
      return 1.0 - Math.cos(2 * AOA);
    }

    #updateAirSamples(Xpos, Ypos)
    {
      // Aircraft telemetry used to issue four synchronous readPixels calls on
      // every simulation frame. Stage base/water/wall samples in reusable PBOs
      // and consume the previous frame's result only after its fence signals.
      if (!gl.fenceSync || !gl.getBufferSubData || !gl.PIXEL_PACK_BUFFER)
        return false;
      // A deferred download keeps the (already signalled) fence for the next frame; the
      // instrument then holds its previous reading for a frame instead of stalling this one.
      if (this.#aircraftSampleSync && !gpuDownloadsDeferred()) {
        const status = gl.clientWaitSync(this.#aircraftSampleSync, 0, 0);
        if (status === gl.WAIT_FAILED)
          return false;
        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
          gl.deleteSync(this.#aircraftSampleSync);
          this.#aircraftSampleSync = null;
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#aircraftSamplePbos[0]);
          gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.#baseSample);
          gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 64, this.#waterSample);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#aircraftSamplePbos[1]);
          gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.#wallSample);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          this.#aircraftSampleCell = this.#aircraftRequestCell;
          this.#aircraftSampleReady = true;
        }
      }
      if (!this.#aircraftSamplePbos) {
        this.#aircraftSamplePbos = [gl.createBuffer(), gl.createBuffer()];
        if (!this.#aircraftSamplePbos[0] || !this.#aircraftSamplePbos[1]) {
          this.#aircraftSamplePbos = null;
          return false;
        }
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#aircraftSamplePbos[0]);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, 80, gl.STREAM_READ);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#aircraftSamplePbos[1]);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, 12, gl.STREAM_READ);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      }
      if (!this.#aircraftSampleSync) {
        const oldFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
        const oldReadBuffer = gl.getParameter(gl.READ_BUFFER);
        const oldPackBuffer = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
        gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#aircraftSamplePbos[0]);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.readPixels(Xpos, Ypos, 2, 2, gl.RGBA, gl.FLOAT, 0);
        gl.readBuffer(gl.COLOR_ATTACHMENT1);
        gl.readPixels(Xpos, Ypos, 1, 1, gl.RGBA, gl.FLOAT, 64);
        gl.bindFramebuffer(gl.FRAMEBUFFER, wallFrameBuff);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.#aircraftSamplePbos[1]);
        gl.readBuffer(gl.COLOR_ATTACHMENT2);
        gl.readPixels(Xpos, Ypos, 3, 1, gl.RGBA_INTEGER, gl.BYTE, 0);
        if (Xpos === sim_res_x - 2)
          gl.readPixels(0, Ypos, 1, 1, gl.RGBA_INTEGER, gl.BYTE, 8);
        else if (Xpos === sim_res_x - 1)
          gl.readPixels(0, Ypos, 2, 1, gl.RGBA_INTEGER, gl.BYTE, 4);
        this.#aircraftSampleSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        this.#aircraftRequestCell = {x : Xpos, y : Ypos};
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, oldPackBuffer);
        gl.bindFramebuffer(gl.FRAMEBUFFER, oldFramebuffer);
        gl.readBuffer(oldReadBuffer);
      }
      return this.#aircraftSampleReady;
    }

    move()
    {
      if (this.#framesSinceCrash >= 0) {
        this.#framesSinceCrash++;
        if (this.#framesSinceCrash > 30)
          this.disableAirplaneMode();
        return;
      }

      let Xpos = mod(this.phys.pos.x / cellHeight - 1., sim_res_x);
      let Ypos = Math.min(this.phys.pos.y / cellHeight + 1.0, sim_res_y - 1);

      let fractX = fract(Xpos);
      let fractY = fract(Ypos);

      Xpos = Math.floor(Xpos);
      Ypos = Math.floor(Ypos);
      if (!this.#updateAirSamples(Xpos, Ypos))
        return; // hold position for a frame while the first asynchronous sample arrives

      var baseTextureValues = this.#baseSample;

      // The samples are a frame or more old: measure from the cell they were read at. Using
      // the current cell, a climb into the next row read a radar altitude of about zero and
      // crashed the plane just after takeoff.
      const sampled = this.#aircraftSampleCell;
      const sampleU = fractX + mod(Xpos - sampled.x + sim_res_x / 2, sim_res_x) - sim_res_x / 2;
      const sampleV = fractY + Ypos - sampled.y;

      let temperature = KtoC(potentialToRealT(baseTextureValues[3], sampled.y));

      function fract(f) { return f % 1.; }
      function mix(x, y, a) { return x * (1. - a) + y * a; }

      function bilerp(array, ind, fractX, fractY) // ind: index of value in array to get
      {
        let top = mix(array[2 * 4 + ind], array[3 * 4 + ind], fractX);
        let bottem = mix(array[0 * 4 + ind], array[1 * 4 + ind], fractX);
        return mix(bottem, top, fractY);
      }


      // Linearly interpolatate velocity
      let Vx = bilerp(baseTextureValues, 0, sampleU, sampleV);
      let Vy = bilerp(baseTextureValues, 1, sampleU, sampleV);

      let airVel = new Vec2D(this.directionIsLeft ? Vx : -Vx, Vy);

      if (this.phys.pos.y > guiControls.simHeight) {
        airVel.mult(0.0);              // still air above sim area
      } else {
        airVel.mult(cellHeight * 3.6); // convert to m/s
      }

      this.#OAT = temperature;

      var waterTextureValues = this.#waterSample;
      var wallTextureValues = this.#wallSample;

      let radarAltL = (wallTextureValues[0 * 4 + 2] + sampleV - 1.) * cellHeight;
      let radarAltM = (wallTextureValues[1 * 4 + 2] + sampleV - 1.) * cellHeight;
      let radarAltR = (wallTextureValues[2 * 4 + 2] + sampleV - 1.) * cellHeight;


      let radarAltFrontGear = this.directionIsLeft ? mix(radarAltL, radarAltM, Math.min(sampleU + 0.14, 1.)) : mix(radarAltM, radarAltR, Math.min(sampleU, 1.));

      this.#radarAltitude = Math.min(mix(radarAltL, radarAltM, sampleU), mix(radarAltM, radarAltR, sampleU));

      // console.log(Xpos, Ypos, radarAltL.toFixed(1), radarAltM.toFixed(1), radarAltR.toFixed(1), fractX);

      if (this.#gearStatus == 'EXTENDING') {
        this.#gearExtPos = Math.max(this.#gearExtPos - 0.01, 0.0);
        if (this.#gearExtPos == 0.0)
          this.#gearStatus = 'DOWN';
      } else if (this.#gearStatus == 'RETRACTING') {
        this.#gearExtPos = Math.min(this.#gearExtPos + 0.01, 7.0);
        if (this.#gearExtPos == 7.0)
          this.#gearStatus = 'UP';
      }

      let heightAboveGround = this.#radarAltitude;

      let heightAboveObstacles = radarAltM;

      let gearTouchAlt = 8.0 - this.#gearExtPos;

      let bounceForceMult = 100000.0;

      if (wallTextureValues[1 * 4 + 0] == 1) { // over land

        let treeHeight = map_range_C(wallTextureValues[1 * 4 + 3], 80, 127, 0., 15.);
        heightAboveObstacles -= treeHeight;

      } else if (wallTextureValues[1 * 4 + 0] == 2) { // over water
        heightAboveObstacles += 20.;
        gearTouchAlt = -5.0;                          // + (7.0 - this.#gearExtPos) * 0.2;
        bounceForceMult = 9000.0 + Math.abs(this.phys.vel.x) * 600.0;

        let draught = gearTouchAlt - heightAboveGround;
        if (draught > 0.0) {
          let waterDragForce = this.phys.vel.x * -50000.0 * draught;
          // console.log(waterDragForce);
          if (waterDragForce > 3000000 || this.#gearExtPos < 7.0) { // crash on water
            guiControls.IterPerFrame = 1;
            guiControls.auto_IterPerFrame = false;
            this.#framesSinceCrash = 0;
            soundSystem?.jetEngineSound.stop();
          }

          this.phys.applyForce(new Vec2D(waterDragForce, 0.));

          this.jetEngine.stop();
        }

      } else if (wallTextureValues[1 * 4 + 0] == 4) { // over urban
        heightAboveObstacles -= 80.0;
      }

      let mainGearForce = Math.max(gearTouchAlt - heightAboveGround, 0.0) * bounceForceMult * 100.0;

      if (mainGearForce > 0.0) {
        this.#gearOnGround = true;
        mainGearForce -= this.phys.vel.y * 500000; // damping
      } else {
        this.#gearOnGround = false;
      }

      this.phys.applyForce(new Vec2D(0.0, mainGearForce), new Vec2D(1., 0.));

      let frontGearPosX = 36.0;                                                         // m

      let frontGearAlt = radarAltFrontGear + Math.sin(this.phys.angle) * frontGearPosX; // front gear altitude is not completely acurate yet

      let frontGearForce = Math.max(gearTouchAlt - frontGearAlt, 0.0) * bounceForceMult * 5.0;

      if (frontGearForce > 0.0)
        frontGearForce -= this.phys.aVel * 5000000; // damping

      this.phys.applyForce(new Vec2D(0.0, -frontGearForce), new Vec2D(-frontGearPosX, 0.));

      let gearPos = clamp(-(heightAboveGround - gearTouchAlt), 0.0, 5.0) + this.#gearExtPos; // 0 is all the way down, positive is up into the airplane

      cachedPlaneDirGear = [this.directionIsLeft ? 1 : 0, gearPos];
      gl.useProgram(skyBackgroundDisplayProgram);
      gl.uniform2f(getUniformLoc(skyBackgroundDisplayProgram, 'planeDirectionAndGearPos'), this.directionIsLeft, gearPos);

      if (wallTextureValues[0] != 2 && (heightAboveObstacles < 6.0 || radarAltL < 6.0 || (heightAboveObstacles < 10.0 && Math.abs(this.phys.angle) > 0.25))) { // crash into the surface
        guiControls.IterPerFrame = 1;
        guiControls.auto_IterPerFrame = false;
        this.#framesSinceCrash = 0;
        fireOrBuiltTransient = true;
        soundSystem?.jetEngineSound.stop();
      }

      this.#groundSpeed = this.phys.vel.mag();

      let relVel = this.phys.vel.copy().subtract(airVel);           // velocity relative to air
      this.#airspeed = relVel.mag();                                // true airspeed in m/s
      let relAlt = this.phys.pos.y / 12000.0;                       // 12000 m = 1.0
      let relAirDensity = Math.pow(1. - relAlt * 0.47, 2.0);        // 1.0 is sea level, 0.28 is 12000 meters
      let relIndVel = relVel.copy().mult(Math.sqrt(relAirDensity)); // convert velocity relative to air to indicated, wich is also what the airplane feels

      this.#IAS = relIndVel.mag();

      // this.phys.angle += this.elevator * 0.001; // simple pitch control for testing

      // this.#relVelAngle = this.phys.vel.angle(); // ignore air movement for testing
      this.#relVelAngle = Math.atan2(relVel.y, -relVel.x); // full circle: a tailwind can put the airflow behind


      let AOA = this.phys.angle - this.#relVelAngle;
      let dynamicPressMult = relIndVel.magSq(); // dynamic pressure
      let liftForce = this.Cl(AOA) * dynamicPressMult * 800.0;
      let dragForce = this.Cd(AOA) * dynamicPressMult * 800.0;

      // Atmospheric weather & infrastructure hazards: airframe icing, hail, windshear/tornado turbulence, lightning & wire strikes
      const simXNorm = mod((Xpos + fractX) / sim_res_x, 1.0);
      const simYNorm = clamp((Ypos + fractY) / sim_res_y, 0.0, 0.999999);
      const cloudWater = Number.isFinite(waterTextureValues[1]) ? waterTextureValues[1] : 0.0;
      const precipWater = Number.isFinite(waterTextureValues[2]) ? waterTextureValues[2] : 0.0;
      if (this.#OAT >= -22.0 && this.#OAT <= 1.0 && cloudWater > 0.15) {
        this.#icingLoad = Math.min(1.0, this.#icingLoad + 0.0025 * cloudWater);
      } else {
        this.#icingLoad = Math.max(0.0, this.#icingLoad - (this.#OAT > 2.0 ? 0.008 : 0.001));
      }
      liftForce *= (1.0 - 0.35 * this.#icingLoad);
      dragForce *= (1.0 + 0.55 * this.#icingLoad);

      let frameHazard = '';
      if (this.#icingLoad >= 0.30)
        frameHazard = 'ICING';

      // Heavy precipitation / subfreezing hail turbulence
      if (precipWater > 0.35 && this.#OAT < 3.0) {
        const hailSeverity = Math.min(1.0, (precipWater - 0.35) * 1.4);
        this.phys.aVel += (Math.random() - 0.5) * 0.025 * hailSeverity;
        dragForce *= 1.0 + 0.25 * hailSeverity;
        frameHazard = 'HAIL';
      }

      // Vertical wind shear / microburst downdraft turbulence in flight
      const vyRaw = Math.abs(Vy);
      if (!this.#gearOnGround && vyRaw > 0.085) {
        this.phys.aVel += (Math.random() - 0.5) * 0.03 * Math.min(vyRaw / 0.15, 1.5);
        frameHazard = 'WINDSHEAR';
      }

      // Tornado vortex encounter
      for (const t of tornadoes) {
        const dxCells = (guiControls.wrapHorizontally
          ? Math.abs(mod(simXNorm - t.x + 0.5, 1.0) - 0.5)
          : Math.abs(simXNorm - t.x)) * sim_res_x;
        if (dxCells <= 9.0 && simYNorm >= t.baseY - 0.02 && simYNorm <= t.topY + 0.04) {
          const proximity = (1.0 - dxCells / 9.0) * clamp(t.strength, 0.15, 1.0);
          this.phys.applyForce(new Vec2D((Math.random() - 0.5) * 2800000.0 * proximity, (Math.random() - 0.35) * 2400000.0 * proximity));
          this.phys.aVel += (Math.random() - 0.5) * 0.09 * proximity;
          frameHazard = 'TORNADO';
          break;
        }
      }

      // Direct lightning proximity flash
      for (let slot = 0; slot < numLightningSlots; slot++) {
        const startIter = lightningDataValues[slot * 4 + 2];
        if (startIter <= 0 || iterNum - startIter > 25 || iterNum < startIter)
          continue;
        const strikeX = lightningDataValues[slot * 4];
        const dxCells = (guiControls.wrapHorizontally
          ? Math.abs(mod(simXNorm - strikeX + 0.5, 1.0) - 0.5)
          : Math.abs(simXNorm - strikeX)) * sim_res_x;
        if (dxCells < 3.5 && simYNorm <= lightningDataValues[slot * 4 + 1]) {
          this.throttle = Math.max(0.0, this.throttle * 0.96);
          frameHazard = 'LIGHTNING';
          break;
        }
      }

      // Power-line wire / pylon strike at low altitude
      if (powerLines.length > 0 && heightAboveGround < 250.0) {
        for (const p of powerLines) {
          const pylonDx = (guiControls.wrapHorizontally
            ? Math.abs(mod(simXNorm - p.x1 + 0.5, 1.0) - 0.5)
            : Math.abs(simXNorm - p.x1)) * sim_res_x;
          let hitWire = pylonDx < 1.3 && simYNorm >= p.y1 && simYNorm <= p.y1 + p.pylonH;
          if (!hitWire && p.y2 >= 0.0 && p.state < 1.5) {
            const spanDx = guiControls.wrapHorizontally ? (mod(p.x2 - p.x1 + 0.5, 1.0) - 0.5) : (p.x2 - p.x1);
            if (Math.abs(spanDx) > 1e-5) {
              const midX = guiControls.wrapHorizontally ? mod(p.x1 + 0.5 * spanDx, 1.0) : (p.x1 + 0.5 * spanDx);
              const dxMid = guiControls.wrapHorizontally ? (mod(simXNorm - midX + 0.5, 1.0) - 0.5) : (simXNorm - midX);
              if (Math.abs(dxMid) <= Math.abs(0.5 * spanDx)) {
                const u = 0.5 + dxMid / spanDx;
                const wireTop = p.y1 + p.pylonH * 1.00 + (p.y2 - p.y1) * u - p.sag * 3.0 * u * (1.0 - u);
                const wireLow = p.y1 + p.pylonH * 0.68 + (p.y2 - p.y1) * u - p.sag * 4.0 * u * (1.0 - u);
                if (simYNorm >= wireLow - 0.6 / sim_res_y && simYNorm <= wireTop + 0.6 / sim_res_y)
                  hitWire = true;
              }
            }
          }
          if (hitWire) {
            p.state = 2;
            p.arcGlow = 1.0;
            p.arcUntilIter = iterNum + 65;
            fireOrBuiltTransient = true;
            powerLinesVersion++;
            updatePowerLineStatus();
            frameHazard = 'WIRE STRIKE';
            guiControls.IterPerFrame = 1;
            guiControls.auto_IterPerFrame = false;
            this.#framesSinceCrash = 0;
            soundSystem?.jetEngineSound.stop();
            break;
          }
        }
      }

      if (frameHazard) {
        this.#hazardAlert = frameHazard;
        this.#hazardAlertUntil = iterNum + 45;
      } else if (iterNum > this.#hazardAlertUntil) {
        this.#hazardAlert = '';
      }

      // console.log(Math.round(liftForce, 1), Math.round(dragForce, 1));
      // console.log((liftForce / dragForce).toFixed(1));
      // console.log(Math.abs(this.phys.vel.x));

      let mainWingForce = new Vec2D(dragForce, liftForce);
      mainWingForce.rotate(this.#relVelAngle);
      this.phys.applyForce(mainWingForce); // Apply Main wing force at center off mass

      // console.log('this.elevator ' + this.elevator);

      let vertStabilAOA = AOA - (this.elevator * 15.0 + 3.0) * degToRad; // angled at -12 to 18 degrees relative to main wing with 3 deg center position

      // console.log('vertStabilAOA ', vertStabilAOA * radToDeg);

      let vertStabilPos = new Vec2D(35., 0.); // 35 meters to the right of the center of mass
      vertStabilPos.rotate(this.phys.angle);
      // console.log('vertStabilPos ', vertStabilPos);
      let vertStabilForce = new Vec2D(this.Cd(vertStabilAOA) * dynamicPressMult * 40.0, this.Cl(vertStabilAOA) * dynamicPressMult * 40.0);
      vertStabilForce.rotate(this.#relVelAngle);

      // console.log((vertStabilAOA * radToDeg).toFixed(2), vertStabilForce.copy().div(10000));

      let thrust = this.jetEngine.update(this.throttle);

      let thrustAltMult = 0.5 + relAirDensity * 0.5;

      this.phys.applyForce(vertStabilForce, vertStabilPos);                                        // apply vertical stabiliser force
      this.phys.applyForce(Vec2D.fromAngle(this.phys.angle, thrust * thrustAltMult * 311000 * 4)); // Thrust 4 X 311 kN
      this.phys.applyAcceleration(new Vec2D(0.0, -9.81));                                          // gravity

      let normRelVel = new Vec2D(Math.cos(this.#relVelAngle), Math.sin(this.#relVelAngle));
      let dragMult = (this.#gearStatus == 'UP' ? 25.0 : 35.0) + Math.abs(Math.sin(AOA) * 150.0);
      let dragMag = dynamicPressMult * dragMult;

      this.phys.applyForce(new Vec2D(normRelVel.x * dragMag, -normRelVel.y * dragMag));

      if (this.#gearOnGround) {
        let gearDragForce = (this.#braking ? 1100000.0 : 50000.0); // braking and wheel friction

        this.phys.applyForce(new Vec2D(this.phys.vel.x > 0.0 ? -gearDragForce : gearDragForce, 0.));
      }

      this.phys.aVel *= 1. - 0.15 * dt; // angular velocity drag

      this.phys.move(this.directionIsLeft);
    }

    hasCrashed() { return this.#framesSinceCrash >= 0; }

    setAutopilot(enabledIn)
    {
      document.body.style.cursor = enabledIn ? 'default' : 'crosshair';
      this.#autopilotEnabled = enabledIn;

      if (enabledIn == true) {
        this.#runwayThresholdPos = this.getClosestRunwayPos();
        this.#autopilot.resetState();
        this.#autopilot.targetPitch = this.phys.angle * radToDeg;
      }
    }

    calcVecToRunway()
    {
      if (this.directionIsLeft) {
        let distToRunwayY = this.phys.pos.y - this.#runwayThresholdPos.y;
        let distToRunwayX = 0;
        if (this.phys.pos.x > this.#runwayThresholdPos.x) {               // to the right of runway
          distToRunwayX = this.phys.pos.x - this.#runwayThresholdPos.x;
        } else if (this.phys.pos.x > this.#runwayThresholdPos.x - 3000) { // above runway
          distToRunwayX = 0;
        } else {                                                          // to the left of runway, wrap around map
          distToRunwayX = sim_res_x * cellHeight + (this.phys.pos.x - this.#runwayThresholdPos.x);
        }
        let vecToRunway = new Vec2D(distToRunwayX, distToRunwayY);
        return vecToRunway;
      } else {
        let distToRunwayY = this.phys.pos.y - this.#runwayThresholdPos.y;
        let distToRunwayX = 0;
        if (this.phys.pos.x < this.#runwayThresholdPos.x) {               // to the left of runway
          distToRunwayX = this.#runwayThresholdPos.x - this.phys.pos.x;
        } else if (this.phys.pos.x < this.#runwayThresholdPos.x + 3000) { // above runway
          distToRunwayX = 0;
        } else {                                                          // to the left of runway, wrap around map
          distToRunwayX = sim_res_x * cellHeight + (this.phys.pos.x - this.#runwayThresholdPos.x);
        }
        let vecToRunway = new Vec2D(distToRunwayX, distToRunwayY);
        return vecToRunway;
      }
    }

    takeUserInput()
    {
      this.prevThrottle = this.throttle;

      if (upPressed) {
        this.throttle += 0.01;
      } else if (downPressed) {
        this.throttle -= 0.01;
      }

      const [autopilotElevator, autopilotThrottle] = this.#autopilot.update(this.phys.angle * radToDeg, this.phys.pos.y, this.phys.vel, this.#IAS, this.calcVecToRunway(), this.#gearOnGround);

      this.#autopilot.targetAltitude = this.#instrumentPanel.getTargetAlt();
      this.#autopilot.targetIAS = this.#instrumentPanel.getTargetIAS();
      this.#autopilot.targetGlideslope = this.#instrumentPanel.getTargetGlideslope();

      if (this.#autopilot.autoThrottleEnabled) {
        this.throttle = autopilotThrottle;

        if (this.throttle < 0.0)
          this.#braking = true;
      }

      const gp = navigator.getGamepads()[0];

      if (this.#autopilotEnabled) {

        this.elevator = autopilotElevator;
      } else if (gp) {
        this.elevator = -gp.axes[1];
      } else {                                                              // manual elevator control
        const displayHeight = getCanvasDisplayHeight();
        this.elevator = (mouseY - displayHeight / 2) / displayHeight * 2.0; // pitch input -1.0 to +1.0
      }

      // this.elevator /= 1.0 + Math.max(this.#airspeed - 80, 0.) * 0.01;          // limit elevator throw at higher airspeed
      this.elevator += Math.max(-this.phys.angle * radToDeg - 50.0, 0.) * 0.03; // limit elevator to prevent going down steeper than vertical
      this.elevator -= Math.max(this.phys.angle * radToDeg - 50.0, 0.) * 0.03;  // limit elevator to prevent going up steeper than vertical

      // console.log(this.phys.angle * radToDeg, this.elevator);

      if (gp) {
        if (!this.#autopilot.autoThrottleEnabled) {
          this.throttle = (gp.axes[2] + 1.) / 2.;
          this.throttle *= -gp.axes[4]; // reverse thrust
        }
        this.#braking = gp.buttons[0].pressed;

        this.setGear(gp.axes[7] > 0.)
      }

      this.throttle = clamp(this.throttle, (this.#gearOnGround && (this.prevThrottle < 0. || this.#autopilot.autoThrottleEnabled || gp)) ? -0.3 : 0.0,
                            (this.prevThrottle > 0. || this.#autopilot.autoThrottleEnabled || gp) ? 1.0 : 0.0);
    }

    display()
    {
      let normXpos = this.phys.pos.x / cellHeight / sim_res_x;
      let normYpos = (this.phys.pos.y / cellHeight + 1.0) / sim_res_y;

      // console.log(normXpos, normYpos);
      const planeYaw = this.directionIsLeft ? this.phys.angle : -this.phys.angle;
      const planeAction = this.#framesSinceCrash > 0 ? 1.0 : (zPressed ? -1.0 : 0.0);
      cachedPlanePos = [normXpos, normYpos, planeYaw];
      cachedAirplaneValues = [normXpos, normYpos, this.throttle, planeAction];
      if (this.#framesSinceCrash > 0)
        fireOrBuiltTransient = true;
      gl.useProgram(skyBackgroundDisplayProgram);
      gl.uniform3f(getUniformLoc(skyBackgroundDisplayProgram, 'planePos'), normXpos, normYpos, planeYaw);
      gl.useProgram(advectionProgram);
      gl.uniform4f(getUniformLoc(advectionProgram, 'airplaneValues'), normXpos, normYpos, this.throttle, planeAction);
      gl.useProgram(skyBackgroundDisplayProgram);

      if (this.#camFollow) {
        cam.tarXpos = -normXpos * 2.0 + 1.0;
        cam.tarYpos = -normYpos * 2.0 * (sim_res_y / sim_res_x) + (sim_res_y / sim_res_x);
      }

      let vecToRunway = this.calcVecToRunway();

      this.#instrumentPanel.display(this.phys.angle * radToDeg, this.#relVelAngle * radToDeg, this.phys.pos.y, this.#radarAltitude, this.#IAS, this.phys.vel, this.#OAT, this.throttle * 100.0,
                                    this.jetEngine.N1, this.elevator, this.#autopilot.targetPitch, this.#autopilotEnabled, this.#gearStatus, vecToRunway.angle() * radToDeg, vecToRunway,
                                    this.#braking, this.#hazardAlert);
    }
  }

  var airplane = new Airplane();

  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden'; // prevent scrolling bar from apearing

  canvas = document.getElementById('mainCanvas');

  var contextAttributes = {
    alpha : false,
    // desynchronized lets the compositor sample the canvas without blocking on
    // the default vsync fence (Windows Chrome/Edge); it cuts compositor latency,
    // never changes what is drawn. Firefox ignores the hint.
    desynchronized : true,
    // Everything the app draws into the default framebuffer is a fullscreen
    // triangle, and AA is done in the post pass (FXAA / optional supersampling),
    // so MSAA on the default framebuffer is pure fill cost with no visible
    // difference — and on tile-based GPUs it forces an extra store/resolve.
    antialias : false,
    depth : false,
    failIfMajorPerformanceCaveat : false,
    powerPreference : 'high-performance',
    premultipliedAlpha : true, // true
    preserveDrawingBuffer : false,
    stencil : false,
  };
  gl = canvas.getContext('webgl2', contextAttributes);
  // console.log(gl.getContextAttributes());

  if (!gl) {
    alert('Your browser does not support WebGL2, Download a new browser.');
    throw new Error('Your browser does not support WebGL2.');
  }

  const gpuProfileMode = typeof location !== 'undefined' && typeof URLSearchParams !== 'undefined' ?
                         new URLSearchParams(location.search).get('gpuProfile') : null;
  const gpuProfilerEnabled = ['1', 'scene', 'simulation'].includes(gpuProfileMode);
  const gpuProfiler = createGpuPerformanceProfiler(gl, gpuProfilerEnabled, gpuProfileMode === '1' ? null : gpuProfileMode);
  // Command counts only while profiling: the wrappers are cheap, but they are not free,
  // and nothing else reads them.
  const gpuCommands = gpuProfilerEnabled ? createGpuCommandCounters(gl) : null;
  if (gpuProfilerEnabled) {
    sceneContrastProfiler = gpuProfiler;
    window.weatherPerformanceReport = () => ({...gpuProfiler.report(),
      gpuCommands: gpuCommands ? gpuCommands.report() : null,
      build: APP_BUILD, simulation: [sim_res_x, sim_res_y], canvas: [canvas.width, canvas.height],
      wrapHorizontally: guiControls.wrapHorizontally,
      iterationsPerFrame: guiControls.IterPerFrame, zoom: cam.curZoom,
      profileMode: gpuProfileMode, hdrQuality: guiControls.hdrQuality,
      hdrTarget: hdrFBO ? [hdrFBO.width, hdrFBO.height] : null,
      sceneTarget: previousZoomSupersampleActive && zoomHdrFBO ? [zoomHdrFBO.width, zoomHdrFBO.height] : (hdrFBO ? [hdrFBO.width, hdrFBO.height] : null),
      zoomSupersample: previousZoomSupersampleActive, spatialUpscaling: guiControls.spatialUpscalingEnabled,
      superSharpDetail: guiControls.superSharpDetail, motionBlur: guiControls.motionBlurEnabled,
      motionBlurStrength: guiControls.motionBlurIntensity, fxaa: guiControls.fxaaEnabled, taa: guiControls.temporalAAEnabled,
      bloom: guiControls.bloomEnabled, bloomQuality: guiControls.bloomQuality,
      precipitation: guiControls.enablePrecipitation, sound: guiControls.sound,
      stationCount: weatherStations.length, rodCount: lightningRods.length, paused: guiControls.paused,
      // Where the missing frames are. A report with frameInterval median 43 ms, cpuFrame
      // 1.7 ms and GPU stages totalling 16 ms could not say which side was dropping the
      // difference; these fields do: `rafTicksPerSecond` is what the browser delivered,
      // `renderedFramesPerSecond` what the app drew, `gpuWindow.skipsPerSecond` how many
      // ticks the fence gate declined, and `frameRateCap` what the cap allowed.
      frameRateCap: guiControls.maxFrameRate,
      animationFrameCeiling,
      rafTicksPerSecond,
      renderedFramesPerSecond: FPS,
      frameCapGate: {active : frameCappingActive, skipsPerSecond : frameCapSkipsLastSecond,
                     skipsTotal : frameCapSkipsTotal},
      // Bloom is the one effect here with state that survives a frame: the bright-pass
      // target is reused, the pyramid can be skipped, and lightning frames can reuse a
      // complete pyramid. These totals say which of those happened, so a report can tell
      // "the glow was skipped" from "the glow was built from a stale base".
      // Bloom's own base resolution, and whether it is following a smaller HDR target.
      bloomScale: {qualityScale : bloomRenderScale, baseScale : Math.round(bloomBaseScale * 100) / 100,
                   tracksHdr : bloomBaseScale < bloomRenderScale},
      bloomGate: {forced : bloomGateFrames.forced, gated : bloomGateFrames.gated,
                  skippedNoBloom : bloomGateFrames.skippedNoBloom,
                  reusedPyramid : bloomGateFrames.reusedPyramid,
                  heldPyramid : bloomGateFrames.heldPyramid,
                  holdFrames : BLOOM_PYRAMID_HOLD_FRAMES},
      // The two answers that decide an expensive pass - is a strike animating, is anything
      // bright - are collected on the frame after they are asked whenever the GPU queue had
      // drained, instead of waiting up to three more frames for their rotation slot. A low
      // count here means the queue was busy on those frames, which is itself the signal.
      eventProbes: {lightningActiveEarly : earlyProbeAnswers.lightningActive,
                    bloomBrightEarly : earlyProbeAnswers.bloomBright,
                    rotationFrames : GPU_PROBE_SLOTS},
      gpuWindow: {limit : gpuFrameWindow, skipsPerSecond : gpuWindowSkipsLastSecond,
                  skipsTotal : gpuFrameWindowSkipsTotal,
                  min : MAX_IN_FLIGHT_GPU_FRAMES, max : MAX_IN_FLIGHT_GPU_FRAMES_CEILING},
      // Downloads are driver pipeline flushes (measured up to 74 ms on a phone), so they
      // are only issued on a frame whose GPU queue has drained. These counts say how often
      // that held: deferralsTotal is the number of frames that skipped a download, and
      // forcedTotal the number that had to let one through anyway (see the starve guard).
      gpuDownloads: {deferralsTotal : gpuDownloadDeferralsTotal,
                     forcedTotal : gpuDownloadForcedTotal,
                     starveFrames : GPU_DOWNLOAD_STARVE_FRAMES},
      // Lightning gets its own accounting, because "a strike freezes for a moment" is a
      // single 250 ms frame in a session average and is invisible in one:
      //   worstStrikeFrameMs      - the slowest presented frame within 10 frames of a strike
      //   coverageTransitions     - 1-in and 1-out per strike is unavoidable; more is flapping
      //   coverageAllocMs         - time in the coverage-target bookkeeping (allocation is
      //                             done with the HDR target, so this should stay near zero)
      lightningStrikes: {strikes : strikeFrameStats.strikes,
                         strikeFramesMeasured : strikeFrameStats.frames,
                         worstStrikeFrameMs : Math.round(strikeFrameStats.frameIntervalMaxMs * 10) / 10,
                         coverageTransitions : strikeFrameStats.coverageTransitions,
                         coverageAllocMs : Math.round(strikeFrameStats.coverageAllocMs * 10) / 10,
                         coverageHoldFrames : LIGHTNING_COVERAGE_HOLD_FRAMES}});
    // A text report works on phones too, where browser developer tools are
    // often unavailable. No clipboard permission or server upload is needed.
    const diagnosticButton = document.createElement('button');
    diagnosticButton.textContent = 'Performance report';
    diagnosticButton.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:100000;padding:8px;background:#202833;color:white;border:1px solid white;border-radius:4px';
    diagnosticButton.addEventListener('click', () => {
      let panel = document.getElementById('performanceReportPanel');
      if (!panel) {
        panel = document.createElement('div');
        panel.id = 'performanceReportPanel';
        panel.style.cssText = 'position:fixed;inset:10%;z-index:100001;background:#202833;color:white;padding:12px;display:flex;flex-direction:column;gap:8px';
        const instructions = document.createElement('div');
        instructions.textContent = 'Copy this report and share it. Close this panel to resume viewing.';
        const text = document.createElement('textarea');
        text.setAttribute('aria-label', 'Performance report');
        text.readOnly = true;
        text.style.cssText = 'width:100%;flex:1;box-sizing:border-box';
        const close = document.createElement('button');
        close.textContent = 'Close';
        close.addEventListener('click', () => panel.remove());
        panel.append(instructions, text, close);
        document.body.appendChild(panel);
      }
      panel.querySelector('textarea').value = JSON.stringify(window.weatherPerformanceReport(), null, 2);
      panel.querySelector('textarea').select();
    });
    document.body.appendChild(diagnosticButton);
    console.info('GPU profiling enabled. Use the Performance report button or weatherPerformanceReport() in the console.');
  }

  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (sim_res_x > maxTextureSize || sim_res_y > maxTextureSize) {
    const message = `This device supports simulation textures up to ${maxTextureSize} cells per side. Reduce the resolution and try again.`;
    await loadingBar.showError(message);
    throw new Error(message);
  }

  if (!gl.getExtension('EXT_color_buffer_float')) {
    const message = 'This browser or graphics device cannot render the floating-point textures required by the simulation.';
    await loadingBar.showError(message);
    throw new Error(message);
  }

  /*
   * A lost graphics context is what a crash looks like from the outside: the frame
   * goes black, the sound keeps playing and nothing responds. It is normally the
   * device reclaiming graphics memory (or a driver reset), not a bug in the page,
   * and the page can at least say so instead of sitting there dead.
   *
   * Carrying on in place would mean rebuilding every framebuffer, VAO and texture
   * this app owns by hand, so the honest recovery is a reload - offered, rather
   * than leaving a black tab behind. preventDefault() keeps the door open for a
   * browser that restores the context on its own.
   */
  function clearGpuFrameFences()
  {
    for (let i = 0; i < gpuFrameFences.length; i++)
      gl.deleteSync(gpuFrameFences[i]);
    gpuFrameFences.length = 0;
  }

  let graphicsContextLost = false;
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    if (graphicsContextLost)
      return;
    graphicsContextLost = true;
    clearGpuFrameFences();
    pendingLightningUpload = null; // a banded artwork upload cannot continue into a dead context
    resetWeatherBalloonReadback();
    resetTerrainColumnReadbacks();
    soundSystem?.resetAmbientReadback?.();
    if (dropletFollowReadback) dropletFollowReadback.reset();
    if (tornadoGate) tornadoGate.dispose();
    if (typeof resetTornadoScanPool === 'function') resetTornadoScanPool();
    if (typeof resetTornadoSteerPool === 'function') resetTornadoSteerPool();
    if (typeof resetStationReadbackPool === 'function') resetStationReadbackPool();
    if (typeof resetGeneratorRodReadback === 'function') resetGeneratorRodReadback();
    if (typeof soundingGraph !== 'undefined' && soundingGraph && typeof soundingGraph.reset === 'function')
      soundingGraph.reset();
  if (typeof resetDrawGateQueries === 'function') resetDrawGateQueries();
    if (capeHoverReadback.pbo) {
      gl.deleteBuffer(capeHoverReadback.pbo);
      capeHoverReadback.pbo = null;
    }
    // The budget was exceeded. Remember it, so the next load asks for one bolt
    // tile instead of two (see numLightningTextures in app.js).
    try {
      localStorage.setItem('lightningTileBudget', '1');
      // ... and that the next session should start light: a smaller default
      // simulation resolution, which is the only allocation large enough to matter
      // (see the memory table in the README).
      localStorage.setItem('lowGraphicsMemory', '1');
    } catch (error) { /* storage disabled: the default stands */ }
    const note = document.createElement('div');
    note.id = 'graphicsContextLost';
    note.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;' +
      'background:rgba(6,9,12,0.92);color:#e8eef6;font:16px/1.5 Arial,sans-serif;text-align:center;padding:24px;';
    note.innerHTML = '<div style="max-width:560px">' +
      '<h2 style="margin:0 0 12px;font-size:20px">The graphics device was reset</h2>' +
      '<p style="margin:0 0 18px;color:#b9c6d4">The browser took the WebGL context back, which usually means the ' +
      'device ran out of graphics memory. Reload to continue. If it happens again, lower the HDR and bloom ' +
      'resolution in the Performance folder, or use a smaller simulation resolution.</p>' +
      '<button id="graphicsContextReload" style="padding:10px 18px;border-radius:8px;border:1px solid #3a4a5c;' +
      'background:#182430;color:#e8eef6;font:inherit;cursor:pointer">Reload</button></div>';
    document.body.appendChild(note);
    const button = note.querySelector('#graphicsContextReload');
    if (button)
      button.addEventListener('click', () => location.reload());
  });

  // SETUP GUI

  if (guiControlsFromSaveFile == null) { // use default settings
    setupDatGui(JSON.stringify(guiControls_default));
    guiControls.simHeight = sim_height;
    guiControls.globalEffectsEndAlt = sim_height;

    if (startDate) {
      guiControls.month = startDate.getMonth() + 1 + startDate.getDate() / 30.5;
    }

    if (startLatitude) {
      guiControls.latitude = startLatitude;
    }

  } else {
    setupDatGui(guiControlsFromSaveFile);                     // use settings from save file

    for (const [key, value] of Object.entries(guiControls)) { // set numerical values that could not be loaded from the savefile to their defaults.
      if (value === -1) {
        guiControls[key] = guiControls_default[key];
      }
    }
  }

  function setGuiUniforms()
  { // set all uniforms to new values
    gl.useProgram(boundaryProgram);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'vorticity'), guiControls.vorticity);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'landEvaporation'), guiControls.landEvaporation);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'waterEvaporation'), guiControls.waterEvaporation);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'dynamicWaterTemperature'), guiControls.dynamicWaterTemperature ? 1.0 : 0.0);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'evapHeat'), guiControls.evapHeat);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'waterWeight'), guiControls.waterWeight);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'vaporIntensity01'), clamp(guiControls.vaporIntensity, 0.0, 100.0) / 100.0);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'vaporTipRadiusCells'), vaporTipRadiusCells());
    gl.useProgram(velocityProgram);
    gl.uniform1f(getUniformLoc(velocityProgram, 'dragMultiplier'), guiControls.dragMultiplier);
    gl.uniform1f(getUniformLoc(velocityProgram, 'wind'), guiControls.wind);
    gl.useProgram(lightingProgram);
    gl.uniform1f(getUniformLoc(lightingProgram, 'waterTemperature'), CtoK(guiControls.waterTemperature));
    gl.uniform1f(getUniformLoc(lightingProgram, 'greenhouseGases'), guiControls.greenhouseGases);
    gl.uniform1f(getUniformLoc(lightingProgram, 'waterGreenHouseEffect'), guiControls.waterGreenHouseEffect);
    gl.uniform1f(getUniformLoc(lightingProgram, 'IR_rate'), guiControls.IR_rate);
    gl.useProgram(advectionProgram);
    gl.uniform1f(getUniformLoc(advectionProgram, 'evapHeat'), guiControls.evapHeat);
    gl.uniform1f(getUniformLoc(advectionProgram, 'meltingHeat'), guiControls.meltingHeat);
    gl.uniform1f(getUniformLoc(advectionProgram, 'condensationRate'), guiControls.condensationRate);
    gl.uniform1f(getUniformLoc(advectionProgram, 'globalDrying'), guiControls.globalDrying);
    gl.uniform1f(getUniformLoc(advectionProgram, 'globalHeating'), guiControls.globalHeating);
    gl.uniform1f(getUniformLoc(advectionProgram, 'soundingForcing'), effectiveSoundingForcing());
    gl.uniform1f(getUniformLoc(advectionProgram, 'globalEffectsStartAlt'), guiControls.globalEffectsStartAlt / guiControls.simHeight);
    gl.uniform1f(getUniformLoc(advectionProgram, 'globalEffectsEndAlt'), guiControls.globalEffectsEndAlt / guiControls.simHeight);
    gl.uniform1f(getUniformLoc(advectionProgram, 'waterTemperature'), CtoK(guiControls.waterTemperature));
    gl.useProgram(precipitationProgram);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'evapHeat'), guiControls.evapHeat);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'meltingHeat'), guiControls.meltingHeat);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'aboveZeroThreshold'), guiControls.aboveZeroThreshold);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'subZeroThreshold'), guiControls.subZeroThreshold);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'spawnChanceMult'), guiControls.spawnChance);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'snowDensity'), guiControls.snowDensity);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'fallSpeed'), guiControls.fallSpeed);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'simHeightM'), guiControls.simHeight);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'secondsPerIteration'), 0.288);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'growthRate0C'), guiControls.growthRate0C);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'growthRate_30C'), guiControls.growthRate_30C);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'freezingRate'), guiControls.freezingRate);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'meltingRate'), guiControls.meltingRate);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'evapRate'), guiControls.evapRate);
    gl.useProgram(postProcessingProgram);
    gl.uniform1f(getUniformLoc(postProcessingProgram, 'exposure'), guiControls.exposure);
  }

  /*
   * dat.gui's .listen() is a per-frame DOM writer.
   *
   * listen() pushes a controller into that GUI's list, and dat.gui then runs its own
   * requestAnimationFrame loop that calls updateDisplay() on every controller in the
   * list, every frame, forever - unconditionally writing input.value (and, for
   * sliders, the fill's style) whether or not the value moved. This app listens to 37
   * controllers, most of them status labels and settings that change a handful of
   * times per session, so that loop was 37-odd DOM writes and the style recalculation
   * that follows, on every single frame. It never appears in an app profile because
   * it is dat.gui's own animation-frame task, not draw()'s.
   *
   * So listen() is patched once, here, to wrap the controller's updateDisplay with a
   * value memo: dat.gui asks, this answers "unchanged", and nothing touches the DOM.
   * The DOM still updates on the first frame after a value actually changes, which is
   * the same frame the unpatched loop would have updated it.
   */
  function installDatGuiListenMemo(library)
  {
    const prototype = library && library.GUI && library.GUI.prototype;
    if (!prototype || typeof prototype.listen !== 'function' || prototype.__listenMemoInstalled)
      return false;
    const originalListen = prototype.listen;
    prototype.listen = function (controller) {
      if (controller && typeof controller.updateDisplay === 'function' &&
          typeof controller.getValue === 'function' && !controller.__listenMemoInstalled) {
        controller.__listenMemoInstalled = true;
        const originalUpdateDisplay = controller.updateDisplay;
        let lastValue;
        let haveValue = false;
        controller.updateDisplay = function () {
          const value = controller.getValue();
          if (haveValue && value === lastValue)
            return controller;
          haveValue = true;
          lastValue = value;
          return originalUpdateDisplay.call(controller);
        };
      }
      return originalListen.call(this, controller);
    };
    prototype.__listenMemoInstalled = true;
    return true;
  }

  function setupDatGui(strGuiControls)
  {
    installDatGuiListenMemo(dat);
    datGui = new dat.GUI();
    let parsedGuiControls = {};
    try {
      const parsed = JSON.parse(strGuiControls);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        parsedGuiControls = parsed;
    } catch (error) {
      console.error('The saved settings could not be parsed; falling back to the default settings.', error);
    }
    // Ignore retired charge settings in old saves rather than carrying them forward.
    delete parsedGuiControls.complexChargeSeparation;
    delete parsedGuiControls.chargeParticleLightning;
    delete parsedGuiControls.showChargeParticles;
    if (Array.isArray(parsedGuiControls._powerLines)) {
      powerLines = parsedGuiControls._powerLines
        .filter(p => p && Number.isFinite(p.x1) && Number.isFinite(p.y1))
        .slice(0, MAX_POWER_LINES)
        .map(p => ({
          x1 : clamp(Number(p.x1), 0, 0.999999),
          y1 : clamp(Number(p.y1), 0, 0.999999),
          x2 : Number.isFinite(p.x2) ? clamp(Number(p.x2), 0, 0.999999) : null,
          y2 : (Number.isFinite(p.y2) && Number(p.y2) >= 0 && Number.isFinite(p.x2)) ? clamp(Number(p.y2), 0, 0.999999) : -1.0,
          sag : Number.isFinite(p.sag) ? Math.max(0.0, Number(p.sag)) : 0.008,
          pylonH : Number.isFinite(p.pylonH) ? clamp(Number(p.pylonH), 0.01, 0.25) : 0.055,
          state : Number.isFinite(p.state) ? clamp(Number(p.state), 0, 2) : 0,
          arcGlow : 0.0,
          arcUntilIter : -1,
          lastStrikeIter : -1,
          lastFaultBurstIter : -1,
        }));
      lastPowerLineTip = null;
      for (let i = powerLines.length - 1; i >= 0; i--) {
        if (powerLines[i].y2 < 0) {
          lastPowerLineTip = powerLines[i];
          break;
        }
      }
      powerLinesVersion++;
      updatePowerLineStatus();
    }
    delete parsedGuiControls._powerLines;
    delete parsedGuiControls.performancePreset; // the Quality Preset feature is gone
    guiControls = { ...guiControls_default, ...parsedGuiControls }; // load settings object
    const renderQualityScales = RENDER_QUALITY_SCALES;
    if (!Object.prototype.hasOwnProperty.call(renderQualityScales, guiControls.hdrQuality))
      guiControls.hdrQuality = guiControls_default.hdrQuality;
    if (!Object.prototype.hasOwnProperty.call(renderQualityScales, guiControls.bloomQuality))
      guiControls.bloomQuality = guiControls_default.bloomQuality;
    if (!['right', 'left'].includes(guiControls.windPushDirection))
      guiControls.windPushDirection = 'right';
    if (guiControls.fallSpeed > 0.05 || !Number.isFinite(guiControls.fallSpeed) || guiControls.fallSpeed <= 0.0)
      guiControls.fallSpeed = guiControls_default.fallSpeed; // migrate legacy 0.4..2.0 drag-multiplier saves
    guiControls.windPushSetTemperature = guiControls.windPushSetTemperature === true;
    guiControls.windPushAirTemperatureC = clamp(Number(guiControls.windPushAirTemperatureC) || 0, -40, 50);
    guiControls.windPushSetHumidity = guiControls.windPushSetHumidity === true;
    guiControls.windPushRelativeHumidity = clamp(Number(guiControls.windPushRelativeHumidity) || 0, 0, 100);
    guiControls.windPushVerticalStrengthMph = clamp(Number(guiControls.windPushVerticalStrengthMph) || 0, -100, 100);
    guiControls.windPushVapor = clamp(Number(guiControls.windPushVapor) || 0, 0, 100);
    guiControls.derechoStrengthMph = clamp(Number(guiControls.derechoStrengthMph) || 120, 40, 240);
    guiControls.microburstStrengthMph = clamp(Number(guiControls.microburstStrengthMph) || 80, 20, 160);
    if (!Object.prototype.hasOwnProperty.call(artificialVariantUniforms, guiControls.artificialLightningVariant))
      guiControls.artificialLightningVariant = 'ordinary_cg';
    guiControls.fireworkIntensity = clamp(Number(guiControls.fireworkIntensity) || guiControls_default.fireworkIntensity, 1, 12);
    guiControls.fireworkDuration = clamp(Number(guiControls.fireworkDuration) || guiControls_default.fireworkDuration, 0.5, 5);
    if (!['SPEED_UNIT_KMH', 'SPEED_UNIT_MS', 'SPEED_UNIT_MPH', 'SPEED_UNIT_KT'].includes(guiControls.speedUnit))
      guiControls.speedUnit = 'SPEED_UNIT_KMH';
    hdrRenderScale = renderQualityScales[guiControls.hdrQuality];
    bloomRenderScale = renderQualityScales[guiControls.bloomQuality];
    for (const setting of ['filmicToneMapping', 'fxaaEnabled', 'temporalAAEnabled', 'superSharpDetail', 'realTimeCycle', 'motionBlurEnabled'])
      guiControls[setting] = guiControls[setting] === true;
    guiControls.spatialUpscalingEnabled = guiControls.spatialUpscalingEnabled === true;
    guiControls.zoomSupersampleEnabled = guiControls.zoomSupersampleEnabled === true;
    guiControls.anisotropicFiltering = guiControls.anisotropicFiltering === true;
    guiControls.showStormLabels = guiControls.showStormLabels === true;
    guiControls.showTornadoLabels = guiControls.showTornadoLabels !== false;
    const hasSavedMotionBlur = Object.prototype.hasOwnProperty.call(parsedGuiControls, 'motionBlurIntensity');
    const legacyMotionBlurPercentage = hasSavedMotionBlur && parsedGuiControls.motionBlurIntensityUnits !== 'multiplier';
    let motionBlurValue = Number(guiControls.motionBlurIntensity);
    const validMotionBlurValue = Number.isFinite(motionBlurValue);
    if (!validMotionBlurValue)
      motionBlurValue = legacyMotionBlurPercentage ? 0 : guiControls_default.motionBlurIntensity;
    // Before the multiplier control, the saved number was a percentage: 100
    // meant 1× and 350 meant 3.5×. New saves carry an explicit units marker.
    if (legacyMotionBlurPercentage && validMotionBlurValue)
      motionBlurValue /= 100;
    guiControls.motionBlurIntensity = clamp(motionBlurValue, 0, 12);
    guiControls.motionBlurIntensityUnits = 'multiplier';
    guiControls.fullscreenMode = isDocumentFullscreen();
    if (!['Unlocked', '30', '60', '90', '120', '144', '165', '240'].includes(guiControls.autoFpsTarget))
      guiControls.autoFpsTarget = '60';
    if (!['Display refresh', '30', '45', '60', '90', '120', '144', '165', '240'].includes(guiControls.maxFrameRate))
      guiControls.maxFrameRate = '60';

    guiControls.tool = 'TOOL_NONE';

    cam.wrapHorizontally = guiControls.wrapHorizontally;
    cam.smooth = guiControls.SmoothCam;

    if (guiControls.wrapHorizontally)
      horizontalDisplayMult = 3.0;
    else
      horizontalDisplayMult = 1.0;


    if (frameNum == 0) {
      // only hide during initial setup. When resetting settings and
      // reinitializing datGui, H key no longer works to unhide it
      datGui.hide();
    }
    // add functions to guicontrols object
    guiControls.download = function() { prepareDownload(); };
    guiControls.resetAtmosphere = function() {
      if (!confirm('Reset the air and clouds to their initial conditions while keeping the current terrain?'))
        return;
      atmosphereResetRequested = true;
    };

    guiControls.resetSettings = function() {
      if (confirm('Are you sure you want to reset all settings to default?')) {
        if (isDocumentFullscreen())
          void setFullscreenMode(false);
        datGui.destroy();                                 // remove datGui completely
        setupDatGui(JSON.stringify(guiControls_default)); // generate new one with new settings
        setGuiUniforms();
        hideOrShowGraph();
        updateSunlight();
        applySuperSharpDetail();
        clearBackgroundMedia();
      }
    };

    var fluidParams_folder = datGui.addFolder('Fluid');

    const vorticityController = fluidParams_folder.add(guiControls, 'vorticity', 0.0, 0.020, 0.001)
      .onChange(function() {
        gl.useProgram(boundaryProgram);
        gl.uniform1f(getUniformLoc(boundaryProgram, 'vorticity'), guiControls.vorticity);
        for (const prog of boundaryVariants) {
          if (prog) {
            gl.useProgram(prog);
            syncBoundaryDynamicUniforms(prog);
          }
        }
      })
      .name('Vorticity');
    if (vorticityController.domElement)
      vorticityController.domElement.title = 'Vorticity force in the fluid solver (0.000 to 0.020, factory default 0.005). Also scales tornado formation, lifespan, strength, and condensation funnel growth.';

    fluidParams_folder.add(guiControls, 'dragMultiplier', 0.0, 1.0, 0.01)
      .onChange(function() {
        gl.useProgram(velocityProgram);
        gl.uniform1f(getUniformLoc(velocityProgram, 'dragMultiplier'), guiControls.dragMultiplier);
      })
      .name('Drag');

    fluidParams_folder.add(guiControls, 'wind', -1.0, 1.0, 0.01)
      .onChange(function() {
        gl.useProgram(velocityProgram);
        gl.uniform1f(getUniformLoc(velocityProgram, 'wind'), guiControls.wind);
      })
      .name('Wind');

    fluidParams_folder.add(guiControls, 'globalDrying', 0.0, 0.0001, 0.000001)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        gl.uniform1f(getUniformLoc(advectionProgram, 'globalDrying'), guiControls.globalDrying);
      })
      .name('Global Drying');

    fluidParams_folder.add(guiControls, 'globalHeating', -0.001, 0.001, 0.00001)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        gl.uniform1f(getUniformLoc(advectionProgram, 'globalHeating'), guiControls.globalHeating);
      })
      .name('Global Heating');

    // , 0, 1.0, 0.01
    fluidParams_folder.add(guiControls, 'soundingForcing', 0, 1.0, 0.01)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        gl.uniform1f(getUniformLoc(advectionProgram, 'soundingForcing'), effectiveSoundingForcing());
      })
      .name('Sounding Forcing');

    fluidParams_folder.add(guiControls, 'globalEffectsEndAlt', 0, guiControls.simHeight, 10)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        if (guiControls.globalEffectsEndAlt < guiControls.globalEffectsStartAlt) {
          guiControls.globalEffectsStartAlt = guiControls.globalEffectsEndAlt;
          gl.uniform1f(getUniformLoc(advectionProgram, 'globalEffectsStartAlt'), guiControls.globalEffectsStartAlt / guiControls.simHeight);
        }
        gl.uniform1f(getUniformLoc(advectionProgram, 'globalEffectsEndAlt'), guiControls.globalEffectsEndAlt / guiControls.simHeight);
      })
      .listen()
      .name('Apply below altitude');

    fluidParams_folder.add(guiControls, 'globalEffectsStartAlt', 0, guiControls.simHeight, 10)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        if (guiControls.globalEffectsStartAlt > guiControls.globalEffectsEndAlt) {
          guiControls.globalEffectsEndAlt = guiControls.globalEffectsStartAlt;
          gl.uniform1f(getUniformLoc(advectionProgram, 'globalEffectsEndAlt'), guiControls.globalEffectsEndAlt / guiControls.simHeight);
        }

        gl.uniform1f(getUniformLoc(advectionProgram, 'globalEffectsStartAlt'), guiControls.globalEffectsStartAlt / guiControls.simHeight);
      })
      .listen()
      .name('Apply above altitude');


    var UI_folder = datGui.addFolder('User Interaction');

    const toolController = UI_folder
      .add(guiControls, 'tool', {
        'Flashlight' : 'TOOL_NONE',
        'Temperature' : 'TOOL_TEMPERATURE',
        'Water Vapor / Cloud' : 'TOOL_WATER',
        'Land' : 'TOOL_WALL_LAND',
        'Lake / Sea' : 'TOOL_WALL_SEA',
        'Super Lake' : 'TOOL_SUPER_LAKE',
        'Super Land' : 'TOOL_SUPER_LAND',
        'Urban' : 'TOOL_WALL_URBAN',
        'Runway' : 'TOOL_WALL_RUNWAY',
        'Industrial' : 'TOOL_WALL_INDUSTRIAL',
        'Fire' : 'TOOL_WALL_FIRE',
        'Smoke / Dust' : 'TOOL_SMOKE',
        'Soil Moisture' : 'TOOL_WALL_MOIST',
        'Vegetation' : 'TOOL_VEGETATION',
        'Snow' : 'TOOL_WALL_SNOW',
        'Wind' : 'TOOL_WIND',
        'Wind Push' : 'TOOL_WIND_PUSH',
        'Derecho' : 'TOOL_DERECHO',
        'Microburst' : 'TOOL_MICROBURST',
        'Precipitation' : 'TOOL_PRECIPITATION',
        'Weather Station' : 'TOOL_STATION',
        'Weather Balloon' : 'TOOL_BALLOON',
        'Lightning Rod' : 'TOOL_LIGHTNING_ROD',
        'Super Lightning Rod' : 'TOOL_SUPER_LIGHTNING_ROD',
        'Lightning Generator' : 'TOOL_LIGHTNING_GENERATOR',
        'Vapor Generator' : 'TOOL_VAPOR_GENERATOR',
        'Power Line' : 'TOOL_POWER_LINE',
        'Tornado / Waterspout' : 'TOOL_TORNADO',
        'Artificial Lightning' : 'TOOL_ARTIFICIAL_LIGHTNING',
        'Fireworks' : 'TOOL_FIREWORKS',
      })
      .name('Tool')
      .listen();

    // Fireworks are display-only events: the sky click chooses a launch point,
    // and the rocket/burst animation finishes on its own wall-clock schedule.
    UI_folder.add(guiControls, 'fireworkIntensity', 1, 12, 1).name('Firework Intensity');
    UI_folder.add(guiControls, 'fireworkDuration', 0.5, 5, 0.1).name('Firework Duration (s)');

    UI_folder.add(guiControls, 'derechoStrengthMph', 40, 240, 5).name('Derecho Jet (mph)');
    UI_folder.add(guiControls, 'microburstStrengthMph', 20, 160, 5).name('Microburst Downdraft (mph)');
    updateSevereWeatherStatus();
    const severeWeatherController = UI_folder.add(severeWeatherStatus, 'placed')
      .name('Severe Weather').listen();
    const severeWeatherInput = severeWeatherController.domElement.querySelector('input');
    if (severeWeatherInput) {
      severeWeatherInput.readOnly = true;
      severeWeatherInput.title = 'Pick Derecho or Microburst and click the sky or terrain. Shift-click or right-click an event to remove it. Events persist and inject velocity into the simulation.';
    }
    UI_folder.add({ clearSevereWeather : function() {
      severeWeatherEvents = [];
      severeWeatherVersion++;
      updateSevereWeatherStatus();
    } }, 'clearSevereWeather').name('Clear Severe Weather');

    // Lightning rods: pick the Lightning Rod tool and click the terrain to
    // plant one. The counter and the clear button make it obvious what the
    // clicks are doing.
    updateLightningRodStatus();
    const lightningRodController = UI_folder.add(lightningRodStatus, 'placed')
      .name('Lightning Rods')
      .listen();
    const lightningRodInput = lightningRodController.domElement.querySelector('input');
    if (lightningRodInput) {
      lightningRodInput.readOnly = true;
      lightningRodInput.title = 'Pick Lightning Rod or Super Lightning Rod and click ground; Shift-click or right-click either type to remove it. Super rods have greater reach; the preview is approximate and varies with strike intensity.';
    }
    UI_folder.add({ clearLightningRods : function() {
                      let removed = 0;
                      lightningRods = lightningRods.filter(rod => {
                        if (rod.isVapor) return true;
                        removed++;
                        return false;
                      });
                      lightningRodsVersion++;
                      lightningRodCaptures = 0;
                      updateLightningRodStatus();
                    } }, 'clearLightningRods')
      .name('Clear Lightning Rods');
    // Vapor generators share the mast pipeline with the rods but are their own
    // device: a vent stack that emits water vapour from its tip.
    updateLightningRodStatus();
    const vaporGeneratorController = UI_folder.add(vaporGeneratorStatus, 'placed')
      .name('Vapor Generators')
      .listen();
    const vaporGeneratorInput = vaporGeneratorController.domElement.querySelector('input');
    if (vaporGeneratorInput) {
      vaporGeneratorInput.readOnly = true;
      vaporGeneratorInput.title = 'Pick Vapor Generator and click ground; Shift-click or right-click to remove one. Emits water vapour from the tip; production radius is about 12 px.';
    }
    UI_folder.add(guiControls, 'vaporIntensity', 0, 100, 1)
      .onChange(function() {
        gl.useProgram(boundaryProgram);
        gl.uniform1f(getUniformLoc(boundaryProgram, 'vaporIntensity01'), clamp(guiControls.vaporIntensity, 0.0, 100.0) / 100.0);
      })
      .name('Vapor Intensity (%)')
      .listen();
    UI_folder.add({ clearVaporGenerators : function() {
                      lightningRods = lightningRods.filter(rod => !rod.isVapor);
                      lightningRodsVersion++;
                      updateLightningRodStatus();
                    } }, 'clearVaporGenerators')
      .name('Clear Vapor Generators');
    // Tornadoes: vortices spun up by deep convection, boundary-layer wind shear
    // and low-level rotation (see the formation scan), or poked in with the
    // Tornado tool. The counter shows active funnels and the strongest EF rating.
    updateTornadoStatus();
    const tornadoController = UI_folder.add(tornadoStatus, 'placed')
      .name('Tornadoes')
      .listen();
    const tornadoInput = tornadoController.domElement.querySelector('input');
    if (tornadoInput) {
      tornadoInput.readOnly = true;
      tornadoInput.title = 'Funnel width and EF wind rating vary independently: narrow funnels can spin up to high wind speeds while wide wedges often have slower (or occasionally even faster) winds. Place one on land for a tornado or water for a waterspout. Both create a broad, smoothly fading wind field without emitting dust, smoke, or spray. Shift-click or right-click removes it.';
    }
    UI_folder.add({ clearTornadoes : function() {
                      tornadoes = [];
                      updateTornadoStatus();
                    } }, 'clearTornadoes')
      .name('Clear Tornadoes');
    UI_folder.add(guiControls, 'tornadoFormation')
      .name('Tornado Formation (Wind + Shear)')
      .listen();
    updatePowerLineStatus();
    const powerLineController = UI_folder.add(powerLineStatus, 'placed')
      .name('Power Lines')
      .listen();
    const powerLineInput = powerLineController.domElement.querySelector('input');
    if (powerLineInput) {
      powerLineInput.readOnly = true;
      powerLineInput.title = 'Pick Power Line and click ground to plant transmission pylons and string sagging catenary wires between consecutive pylons. Shift-click or right-click removes the nearest pylon.';
    }
    UI_folder.add({ clearPowerLines : function() {
                      powerLines = [];
                      lastPowerLineTip = null;
                      powerLinesVersion++;
                      updatePowerLineStatus();
                    } }, 'clearPowerLines')
      .name('Clear Power Lines');
    const artificialStatusController = UI_folder.add(artificialLightningStatus, 'status')
      .name('Artificial Lightning').listen();
    const artificialStatusInput = artificialStatusController.domElement.querySelector('input');
    if (artificialStatusInput) {
      artificialStatusInput.readOnly = true;
      artificialStatusInput.title = 'Select Artificial Lightning and click in the simulation. Requests wait for a free slot and while paused.';
    }
    const artificialVariantController = UI_folder
      .add(guiControls, 'artificialLightningVariant', artificialVariantOptions)
      .name('Artificial Lightning Variant')
      .listen();
    const artificialVariantSelect = artificialVariantController.domElement.querySelector('select');
    if (artificialVariantSelect)
      artificialVariantSelect.title = 'Which kind of event the Artificial Lightning tool queues. Ordinary cloud-to-ground behaves as before; the other variants take the slot the moment it is free.';
    UI_folder.add(fixedLightningDemo, 'enabled')
      .name('Fixed Strike Schedule (Demo)')
      .onChange(value => value ? startFixedLightningSchedule() : stopFixedLightningSchedule())
      .listen();
    UI_folder.add(fixedLightningDemo, 'play').name('Play Fixed Schedule');
    UI_folder.add(fixedLightningDemo, 'stop').name('Stop Fixed Schedule');
    const fixedScheduleStatusController = UI_folder.add(fixedLightningDemo, 'status')
      .name('Schedule Status').listen();
    const fixedScheduleStatusInput = fixedScheduleStatusController.domElement.querySelector('input');
    if (fixedScheduleStatusInput)
      fixedScheduleStatusInput.readOnly = true;
    const windPushControllers = [
      UI_folder.add(guiControls, 'windPushStrengthMph', 0, 300, 1).name('Wind Push Strength (mph)'),
      UI_folder.add(guiControls, 'windPushDirection', {
        'Toward Right' : 'right',
        'Toward Left' : 'left'
      }).name('Wind Push Direction')
    ];
    const windPushRows = windPushControllers.map(controller => {
      const row = controller.domElement.closest('li');
      row.classList.add('wind-push-strength-row', 'wind-push-strength-collapsed');
      return row;
    });
    for (const controller of [
      UI_folder.add(guiControls, 'windPushVerticalStrengthMph', -100, 100, 1).name('Vertical Wind (mph; + up)'),
      UI_folder.add(guiControls, 'windPushVapor', 0, 100, 1).name('Vapor Injection (%)')
    ]) {
      const row = controller.domElement.closest('li');
      row.classList.add('wind-push-strength-row', 'wind-push-strength-collapsed');
      windPushRows.push(row);
    }

    const windPushExtrasFolder = UI_folder.addFolder('Wind Push Extras');
    windPushExtrasFolder.open();
    const windPushExtrasRow = windPushExtrasFolder.domElement.closest('li');
    windPushExtrasRow.classList.add('wind-push-extras-row');
    const windPushTemperatureToggle = windPushExtrasFolder.add(guiControls, 'windPushSetTemperature').name('Set Wind Push Temperature');
    const windPushTemperatureController = windPushExtrasFolder.add(guiControls, 'windPushAirTemperatureC', -40, 50, 1)
      .name('Wind Push Air Temperature (°C)');
    const windPushHumidityToggle = windPushExtrasFolder.add(guiControls, 'windPushSetHumidity').name('Set Wind Push Humidity');
    const windPushHumidityController = windPushExtrasFolder.add(guiControls, 'windPushRelativeHumidity', 0, 100, 1)
      .name('Wind Push Humidity (% RH)');
    const windPushExtraValueRows = [
      windPushTemperatureController.domElement.closest('li'),
      windPushHumidityController.domElement.closest('li')
    ];
    windPushExtraValueRows.forEach(row => row.classList.add('wind-push-strength-row', 'wind-push-strength-collapsed'));

    let previousWindPushControlsVisibility;
    let previousWindPushTemperatureVisibility;
    let previousWindPushHumidityVisibility;
    function setWindPushExtrasVisibility(visible)
    {
      windPushExtrasRow.style.height = visible ? 'auto' : '0px';
    }

    function updateWindPushControlsVisibility()
    {
      const visible = guiControls.tool == 'TOOL_WIND_PUSH';
      if (visible != previousWindPushControlsVisibility) {
        previousWindPushControlsVisibility = visible;
        windPushRows.forEach(row => row.classList.toggle('wind-push-strength-collapsed', !visible));
        setWindPushExtrasVisibility(visible);
      }

      const temperatureVisible = visible && guiControls.windPushSetTemperature;
      if (temperatureVisible != previousWindPushTemperatureVisibility) {
        previousWindPushTemperatureVisibility = temperatureVisible;
        windPushExtraValueRows[0].classList.toggle('wind-push-strength-collapsed', !temperatureVisible);
      }

      const humidityVisible = visible && guiControls.windPushSetHumidity;
      if (humidityVisible != previousWindPushHumidityVisibility) {
        previousWindPushHumidityVisibility = humidityVisible;
        windPushExtraValueRows[1].classList.toggle('wind-push-strength-collapsed', !humidityVisible);
      }
    }

    windPushControlsVisibilityUpdater = updateWindPushControlsVisibility;
    toolController.onChange(updateWindPushControlsVisibility);
    windPushTemperatureToggle.onChange(updateWindPushControlsVisibility);
    windPushHumidityToggle.onChange(updateWindPushControlsVisibility);
    setWindPushExtrasVisibility(false);
    updateWindPushControlsVisibility();
    UI_folder.add(guiControls, 'brushSize', 1, 200, 1).name('Brush Diameter / Band Height').listen();
    UI_folder.add(guiControls, 'wholeWidth').name('Whole Width Brush').listen();
    UI_folder.add(guiControls, 'wholeWidthBrushWidth', 1, 100, 1).name('Whole Width Brush Width (%)').listen();
    UI_folder.add(guiControls, 'brushIntensity', 0.005, 0.05, 0.001).name('Brush Intensity');
    UI_folder.add(guiControls, 'allowCaves')
      .onChange(function() {
        gl.useProgram(boundaryProgram);
        gl.uniform1i(getUniformLoc(boundaryProgram, 'allowCaves'), guiControls.allowCaves ? 1 : 0);
      })
      .name('Allow Caves');

    var radiation_folder = datGui.addFolder('Radiation');

    radiation_folder.add(guiControls, 'timeOfDay', 0.0, 23.96, 0.01).onChange(onUpdateTimeOfDaySlider).name('Time of day').listen();

    radiation_folder.add(guiControls, 'dayNightCycle').onChange(updateClockDisplay).name('Day/Night Cycle').listen();

    radiation_folder.add(guiControls, 'realTimeCycle')
      .onChange(function() {
        lastRealTimeCycleFrameMs = -1;
        updateClockDisplay();
      })
      .name('Real Time Cycle')
      .listen();

    radiation_folder.add(guiControls, 'accelerateNight').name('Accelerate Night').listen();

    radiation_folder.add(guiControls, 'latitude', -90.0, 90.0, 0.1).onChange(function() { updateSunlight(); }).name('Latitude').listen();

    radiation_folder.add(guiControls, 'month', 1.0, 12.99, 0.01).onChange(onUpdateMonthSlider).name('Month').listen();

    radiation_folder.add(guiControls, 'sunAngle', -10.0, 190.0, 0.1)
      .onChange(function() {
        updateSunlight('MANUAL_ANGLE');
        guiControls.dayNightCycle = false;
      })
      .name('Sun Angle')
      .listen();

    radiation_folder.add(guiControls, 'sunIntensity', 0.0, 2.0, 0.01).onChange(function() { updateSunlight('MANUAL_ANGLE'); }).name('Sun Intensity');

    radiation_folder.add(guiControls, 'greenhouseGases', 0.0, 0.01, 0.0001)
      .onChange(function() {
        gl.useProgram(lightingProgram);
        gl.uniform1f(getUniformLoc(lightingProgram, 'greenhouseGases'), guiControls.greenhouseGases);
      })
      .name('Greenhouse Gases');

    radiation_folder.add(guiControls, 'waterGreenHouseEffect', 0.0, 0.01, 0.0001)
      .onChange(function() {
        gl.useProgram(lightingProgram);
        gl.uniform1f(getUniformLoc(lightingProgram, 'waterGreenHouseEffect'), guiControls.waterGreenHouseEffect);
      })
      .name('Water Vapor Greenhouse Effect');

    radiation_folder
      .add(guiControls, 'IR_rate', 0.0, 10.0, 0.1)
      /*.onChange(function() {
        gl.useProgram(lightingProgram);
        gl.uniform1f(getUniformLoc(lightingProgram, 'IR_rate'), guiControls.IR_rate);
      })*/
      .name('IR Multiplier');

    var water_folder = datGui.addFolder('Water');

    water_folder.add(guiControls, 'waterTemperature', 0.0, 40.0, 0.1)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        gl.uniform1f(getUniformLoc(advectionProgram, 'waterTemperature'), CtoK(guiControls.waterTemperature));
        gl.useProgram(lightingProgram);
        gl.uniform1f(getUniformLoc(lightingProgram, 'waterTemperature'), CtoK(guiControls.waterTemperature));
      })
      .name('Lake / Sea Temperature (°C)');

    water_folder.add(guiControls, 'dynamicWaterTemperature').name('Dynamic Water Temperature').onChange(function() {
      gl.useProgram(boundaryProgram);
      gl.uniform1f(getUniformLoc(boundaryProgram, 'dynamicWaterTemperature'), guiControls.dynamicWaterTemperature ? 1.0 : 0.0);
    });

    water_folder.add(guiControls, 'landEvaporation', 0.0, 0.0002, 0.00001)
      .onChange(function() {
        gl.useProgram(boundaryProgram);
        gl.uniform1f(getUniformLoc(boundaryProgram, 'landEvaporation'), guiControls.landEvaporation);
      })
      .name('Land Evaporation');
    water_folder.add(guiControls, 'waterEvaporation', 0.0, 0.0004, 0.00001)
      .onChange(function() {
        gl.useProgram(boundaryProgram);
        gl.uniform1f(getUniformLoc(boundaryProgram, 'waterEvaporation'), guiControls.waterEvaporation);
      })
      .name('Lake / Sea Evaporation');
    water_folder.add(guiControls, 'evapHeat', 0.0, 5.0, 0.1)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        gl.uniform1f(getUniformLoc(advectionProgram, 'evapHeat'), guiControls.evapHeat);
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'evapHeat'), guiControls.evapHeat);
        gl.useProgram(boundaryProgram);
        gl.uniform1f(getUniformLoc(boundaryProgram, 'evapHeat'), guiControls.evapHeat);
      })
      .name('Evaporation Heat');
    water_folder.add(guiControls, 'meltingHeat', 0.0, 5.0, 0.1)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        gl.uniform1f(getUniformLoc(advectionProgram, 'meltingHeat'), guiControls.meltingHeat);
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'meltingHeat'), guiControls.meltingHeat);
      })
      .name('Melting Heat');
    water_folder.add(guiControls, 'condensationRate', 0.001, 0.020, 0.001)
      .onChange(function() {
        gl.useProgram(advectionProgram);
        gl.uniform1f(getUniformLoc(advectionProgram, 'condensationRate'), guiControls.condensationRate);
      })
      .listen()
      .name('Condensation Rate');
    water_folder.add(guiControls, 'waterWeight', 0.0, 2.0, 0.01)
      .onChange(function() {
        gl.useProgram(boundaryProgram);
        gl.uniform1f(getUniformLoc(boundaryProgram, 'waterWeight'), guiControls.waterWeight);
      })
      .name('Water Weight');

    var precipitation_folder = datGui.addFolder('Precipitation');

    precipitation_folder.add(guiControls, 'aboveZeroThreshold', 0.1, 2.0, 0.001)
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'aboveZeroThreshold'), guiControls.aboveZeroThreshold);
      })
      .name('Precipitation Threshold +°C');

    precipitation_folder.add(guiControls, 'subZeroThreshold', 0.0, 1.0, 0.001)
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'subZeroThreshold'), guiControls.subZeroThreshold);
      })
      .name('Precipitation Threshold -°C');

    precipitation_folder.add(guiControls, 'spawnChance', 0.00001, 0.0001, 0.00001)
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'spawnChanceMult'), guiControls.spawnChance);
      })
      .name('Spawn Rate')
      .listen();

    precipitation_folder.add(guiControls, 'snowDensity', 0.1, 0.9, 0.01)
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'snowDensity'), guiControls.snowDensity);
      })
      .name('Snow Density');

    precipitation_folder.add(guiControls, 'fallSpeed', 0.0001, 0.002, 0.0001)
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'fallSpeed'), guiControls.fallSpeed);
      })
      .name('Fall Speed');

    precipitation_folder.add(guiControls, 'growthRate0C', 0.0001, 0.005, 0.0001)
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'growthRate0C'), guiControls.growthRate0C);
      })
      .name('Growth Rate 0°C');

    precipitation_folder.add(guiControls, 'growthRate_30C', 0.0001, 0.005, 0.0001)
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'growthRate_30C'), guiControls.growthRate_30C);
      })
      .name('Growth Rate -30°C');

    precipitation_folder
      .add(guiControls, 'freezingRate', 0.0005, 0.01, 0.0001) // 0.0035
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'freezingRate'), guiControls.freezingRate);
      })
      .name('Freezing Rate');

    precipitation_folder
      .add(guiControls, 'meltingRate', 0.0005, 0.01, 0.0001) // 0.0035
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'meltingRate'), guiControls.meltingRate);
      })
      .name('Melting Rate');

    precipitation_folder.add(guiControls, 'evapRate', 0.0001, 0.005, 0.0001)
      .onChange(function() {
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'evapRate'), guiControls.evapRate);
      })
      .name('Evaporation Rate');

    precipitation_folder.add(guiControls, 'inactiveDroplets', 0, NUM_DROPLETS).listen().name('Inactive Droplets');


    var display_folder = datGui.addFolder('Display');

    displayModeController = display_folder
      .add(guiControls, 'displayMode', {
        '1 Temperature -26°C to 30°C' : 'DISP_TEMPERATURE',
        '2 Water Vapor' : 'DISP_WATER',
        '3 Realistic' : 'DISP_REAL',
        '4 Horizontal Velocity' : 'DISP_HORIVEL',
        '5 Vertical Velocity' : 'DISP_VERTVEL',
        '6 Wind Speed' : 'DISP_WINDSPEED',
        '7 Wind Direction' : 'DISP_WINDDIRECTION',
        '8 IR Heating / Cooling' : 'DISP_IRHEATING',
        '9 IR Down -60°C to 26°C' : 'DISP_IRDOWNTEMP',
        '10 IR Up -26°C to 30°C' : 'DISP_IRUPTEMP',
        '11 Precipitation Mass' : 'DISP_PRECIPFEEDBACK_MASS',
        'Precipitation Heating/Cooling' : 'DISP_PRECIPFEEDBACK_HEAT',
        'Precipitation Condensation/Evaporation' : 'DISP_PRECIPFEEDBACK_VAPOR',
        'Rain Deposition' : 'DISP_PRECIPFEEDBACK_RAIN',
        'Snow Deposition' : 'DISP_PRECIPFEEDBACK_SNOW',
        'Precipitation/Soil Moisture' : 'DISP_SOIL_MOISTURE',
        'Curl' : 'DISP_CURL',
        'Relative Humidity / Cloud Density' : 'DISP_HUMD',
        'Air Quality' : 'DISP_AIRQUALITY',
        'Reflectivity Estimate' : 'DISP_REFLECTIVITY',
        'CAPE Estimate' : 'DISP_CAPE'
      })
      .name('Display Mode')
      .listen()
      .onChange(showDisplayModeTransition);
    previousDisplayMode = guiControls.displayMode;
    display_folder.add(guiControls, 'exposure', 0.5, 5.0, 0.01)
      .onChange(function() {
        gl.useProgram(postProcessingProgram);
        gl.uniform1f(getUniformLoc(postProcessingProgram, 'exposure'), guiControls.exposure);
      })
      .name('Exposure');

    display_folder.add(guiControls, 'camSpeed', 0.001, 0.050, 0.001).name('Camera Pan Speed');


    display_folder.add(guiControls, 'wrapHorizontally')
      .onChange(function() {
        cam.wrapHorizontally = guiControls.wrapHorizontally;
        cam.center();
        if (guiControls.wrapHorizontally)
          horizontalDisplayMult = 3.0;
        else
          horizontalDisplayMult = 1.0;
      })
      .name('Wrap Horizontally');

    display_folder.add(guiControls, 'SmoothCam').onChange(function() { cam.smooth = guiControls.SmoothCam; }).name('Smooth Camera');

    fullscreenModeController = display_folder.add(guiControls, 'fullscreenMode')
      .name('Fullscreen Mode')
      .listen()
      .onChange(function(enabled) {
        void setFullscreenMode(enabled);
      });

    display_folder.add(guiControls, 'showGraph').onChange(hideOrShowGraph).name('Show Sounding Graph').listen();
    display_folder.add(guiControls, 'realDewPoint').name('Show Real Dew Point');

    guiControls.uploadBackgroundMedia = chooseBackgroundMedia;
    guiControls.useProceduralSky = clearBackgroundMedia;

    const cameraFolder = datGui.addFolder('Camera');
    cameraFolder.add(guiControls, 'cameraShakeEnabled').name('Camera Shake');
    cameraFolder.add(guiControls, 'motionBlurEnabled')
      .name('Motion Blur')
      .onChange(() => { motionBlurHistoryValid = false; });
    let motionBlurWarningElement = null;
    function updateMotionBlurWarning()
    {
      const show = guiControls.motionBlurIntensity > 5;
      if (!motionBlurWarningElement) {
        motionBlurWarningElement = document.createElement('div');
        motionBlurWarningElement.id = 'motionBlurWarning';
        motionBlurWarningElement.setAttribute('role', 'alert');
        motionBlurWarningElement.style.cssText = 'padding:6px 8px;color:#ffd98a;font:12px/1.4 Arial,sans-serif;';
        cameraFolder.domElement.appendChild(motionBlurWarningElement);
      }
      motionBlurWarningElement.textContent = show ? MOTION_BLUR_WARNING : '';
      motionBlurWarningElement.hidden = !show;
      motionBlurWarningElement.style.display = show ? 'block' : 'none';
      if (show) cameraFolder.open();
    }
    cameraFolder.add(guiControls, 'motionBlurIntensity', 0, 12, 0.1)
      .name('Motion Blur Multiplier')
      .onChange(updateMotionBlurWarning)
      .listen();
    updateMotionBlurWarning();

    const backgroundFolder = datGui.addFolder('Background');
    backgroundFolder.add(guiControls, 'uploadBackgroundMedia').name('Upload Image or Video…');
    backgroundFolder.add(guiControls, 'useProceduralSky').name('Use Procedural Sky');
    backgroundMediaStatusElement = document.createElement('div');
    backgroundMediaStatusElement.id = 'backgroundMediaStatus';
    backgroundMediaStatusElement.setAttribute('role', 'status');
    backgroundMediaStatusElement.style.cssText = 'padding:6px 8px;color:#b9c6d4;font:12px/1.4 Arial,sans-serif;overflow-wrap:anywhere;';
    backgroundFolder.domElement.appendChild(backgroundMediaStatusElement);
    setBackgroundMediaStatus(backgroundMedia && backgroundMedia.ready ? backgroundMedia.name : 'Procedural sky');

    const performanceFolder = datGui.addFolder('Performance');
    function applyRenderQuality()
    {
      hdrRenderScale = renderQualityScales[guiControls.hdrQuality];
      bloomRenderScale = renderQualityScales[guiControls.bloomQuality];
      if (hdrFBO)
        createHdrFBO();
      if (bloomFBOs.length)
        createBloomFBOs();
    }

    // A quality change re-sizes the HDR target, so the reprojection history - captured at
    // the old resolution - is dropped with it.
    function markRenderQualityChange()
    {
      temporalHistoryValid = false;
      applyRenderQuality();
    }

    performanceFolder.add(guiControls, 'hdrQuality', ['25%', '35%', '50%', '60%', '75%', '85%', '100%', '150%', '200%'])
      .name('HDR Render Scale')
      .onChange(markRenderQualityChange);
    performanceFolder.add(guiControls, 'spatialUpscalingEnabled')
      .name('Spatial Upscaling (67%)')
      .onChange(() => { temporalHistoryValid = false; motionBlurHistoryValid = false; applyRenderQuality(); });
    const zoomSupersampleController = performanceFolder.add(guiControls, 'zoomSupersampleEnabled')
      .name('Zoomed-Out 2x HDR (Lightning Detail)')
      .onChange(() => { temporalHistoryValid = false; motionBlurHistoryValid = false; });
    const zoomSupersampleToggleElement = zoomSupersampleController.domElement;
    if (zoomSupersampleToggleElement)
      zoomSupersampleToggleElement.title = 'Render the scene at 2x canvas size (4x the pixels, plus a 2x lightning-coverage re-render) whenever the camera is zoomed out below ~0.75. Sharper distant lightning, but a large GPU load — this was the main cause of zoomed-out lag. Off by default.';
    performanceFolder.add(guiControls, 'anisotropicFiltering')
      .name('Anisotropic Filtering (4x)')
      .onChange(() => applyAnisotropicFiltering())
      .listen();
    performanceFolder.add(guiControls, 'bloomQuality', ['25%', '35%', '50%', '60%', '75%', '85%', '100%'])
      .name('Bloom Quality')
      .onChange(markRenderQualityChange);
    performanceFolder.add(guiControls, 'bloomEnabled')
      .name('Bloom Effects')
      .onChange(markRenderQualityChange);
    const renderTechnologySettings = [
      ['filmicToneMapping', 'Filmic ACES Tone Mapping'],
      ['fxaaEnabled', 'FXAA Anti-Aliasing'],
      ['temporalAAEnabled', 'Temporal Anti-Aliasing']
    ];
    renderTechnologySettings.forEach(([setting, label]) =>
      performanceFolder.add(guiControls, setting).name(label).onChange(function() { temporalHistoryValid = false; }));
    const superSharpDetailWarning =
      'Warning: Super Sharp Detail Mode increases the rendering pixel ratio by 2x (4x more total pixels rendered in HDR, bloom, and post-processing).\n\n' +
      'This substantially increases GPU load and graphics memory usage, which may lower frame rates or cause instability on weaker GPUs.\n\n' +
      'Turn on Super Sharp Detail Mode?';
    const superSharpDetailController = performanceFolder.add(guiControls, 'superSharpDetail')
      .name('Super Sharp Detail Mode')
      .onChange(function(enabled) {
        if (enabled && !confirm(superSharpDetailWarning)) {
          guiControls.superSharpDetail = false;
          superSharpDetailController.updateDisplay();
          return;
        }
        temporalHistoryValid = false;
        applySuperSharpDetail();
      });
    performanceFolder.add(guiControls, 'showDrops')
      .name('Render Precipitation Particles')
      .listen();
    weatherStationsVisibilityController = performanceFolder.add(guiControls, 'showWeatherStations')
      .name('Weather Station Overlays')
      .onChange(setWeatherStationsVisible)
      .listen();
    setWeatherStationsVisible(guiControls.showWeatherStations);
    stormLabelsVisibilityController = performanceFolder.add(guiControls, 'showStormLabels')
      .name('Storm Cell Labels')
      .onChange(setStormLabelsVisible)
      .listen();
    setStormLabelsVisible(guiControls.showStormLabels);
    tornadoLabelsVisibilityController = performanceFolder.add(guiControls, 'showTornadoLabels')
      .name('Tornado Labels')
      .onChange(setTornadoLabelsVisible)
      .listen();
    setTornadoLabelsVisible(guiControls.showTornadoLabels);
    performanceFolder.add(guiControls, 'IterPerFrame', 1, 50, 1)
      .onChange(function() { guiControls.auto_IterPerFrame = false; })
      .name('Iterations / Frame')
      .listen();
    performanceFolder.add(guiControls, 'auto_IterPerFrame').name('Auto Adjust').listen();
    performanceFolder.add(guiControls, 'maxFrameRate', ['Display refresh', '30', '45', '60', '90', '120', '144', '165', '240'])
      .name('Maximum Frame Rate')
      .onChange(() => { nextRenderFrameAt = 0; });
    performanceFolder.add(guiControls, 'autoFpsTarget', ['Unlocked', '30', '60', '90', '120', '144', '165', '240'])
      .name('Auto FPS Target');
    applyRenderQuality();

    const currentPerformanceFolder = performanceFolder.addFolder('Current Performance');
    currentPerformanceReadouts = {
      fps: '--',
      frameTime: '--',
      simulationRate: '--',
      renderQuality: '--',
      slowFrames: '--',
      overall: '--',
    };
    currentPerformanceReadoutControllers = {};
    const currentPerformanceLabels = {
      fps: 'Frame Rate',
      frameTime: 'Frame Time',
      simulationRate: 'Simulation Rate',
      renderQuality: 'Render Quality',
      slowFrames: 'Slow Frames (60)',
      overall: 'Overall',
    };
    for (const [key, label] of Object.entries(currentPerformanceLabels)) {
      const controller = currentPerformanceFolder.add(currentPerformanceReadouts, key).name(label).listen();
      currentPerformanceReadoutControllers[key] = controller;
      const input = controller.domElement;
      if (input)
        input.readOnly = true;
      if (key == 'overall') {
        const labelElement = controller.domElement.closest('li').querySelector('.property-name');
        labelElement.insertAdjacentHTML('beforeend',
          ' <svg class="performance-score-face" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-label="Performance score">' +
          '<circle cx="12" cy="12" r="9"/><circle cx="9" cy="10" r=".7" fill="currentColor"/><circle cx="15" cy="10" r=".7" fill="currentColor"/>' +
          '<path data-face-mouth d="M8 13c1.1 1.3 2.4 2 4 2s2.9-.7 4-2"/></svg>');
        currentPerformanceScoreIcon = labelElement.querySelector('.performance-score-face');
      }
    }

    const performanceHelp = {
      'Motion Blur': ['Adds a stronger eight-tap velocity shutter using the current frame. It needs no extra capture pass or recursive history; precipitation particles are not included.', 'High', 'high'],
      'Motion Blur Multiplier': ['Controls the shutter trail length from 0× to 12×. Zero disables the visible effect; above 5× shows a frame-drop warning.', 'High', 'high'],
      'Spatial Upscaling (67%)': ['Opt in: renders the scene at 67% of the selected HDR scale per axis and reconstructs it at full canvas resolution. Can soften or lose fine detail. Zoomed-out lightning supersampling takes priority.', 'Variable', 'low'],
      'HDR Render Scale': ['Sets the resolution used to render the HDR scene before it is upscaled. Lower values can improve rendering speed but make details softer.', 'Low', 'low'],
      'Bloom Quality': ['Controls the resolution used for bloom lighting. Lower settings reduce post-processing work and produce softer, less detailed glow.', 'Low', 'low'],
      'Bloom Effects': ['Turns the bloom post-processing passes on or off. Disabling bloom reduces GPU post-processing work and removes the soft glow around bright areas.', 'Medium', 'medium'],
      'Filmic ACES Tone Mapping': ['Applies ACES filmic tone mapping to compress bright HDR colors into the display range while preserving more highlight detail. This adds a small post-processing cost.', 'Low', 'low'],
      'FXAA Anti-Aliasing': ['Smooths jagged edges in the final image with a screen-space filter. It adds a small post-processing cost and can slightly soften fine details.', 'Low', 'low'],
      'Temporal Anti-Aliasing': ['Blends a small amount of the previous frame into the current frame to reduce flicker and jagged edges. History is neighborhood-clamped and reset on camera or display-mode changes; this is screen-space smoothing, not motion-reprojected TAA.', 'Low to medium', 'medium'],
      'Super Sharp Detail Mode': ['Increases the rendering pixel ratio by 2x (4x total rendered pixels across HDR, bloom, and post-processing) for razor-sharp details. Shows a warning before turning on.', 'Very high (4x pixel load & VRAM)', 'high'],
      'Render Precipitation Particles': ['Shows or hides individual falling-particle markers. Hiding them skips their display draw; precipitation simulation and deposition continue.', 'Low to medium', 'medium'],
      'Weather Station Overlays': ['Hides or updates station cards and charts. Hiding them can reduce browser rendering overhead; weather station measurements continue.', 'Low to medium', 'low'],
      'Storm Cell Labels': ['Shows floating classification badges above deep convective storms, supercells, microbursts, and tornadoes detected in the simulation.', 'Very low', 'low'],
      'Tornado Labels': ['Shows floating EF/status badges above active tornadoes and waterspouts.', 'Very low', 'low'],
      'Iterations / Frame': ['Controls how many weather simulation steps run per rendered frame. Fewer steps reduce GPU work per frame but slow simulated-time progress; higher values can reduce frame rate.', 'High, with simulation-speed tradeoff', 'high'],
      'Auto Adjust': ['Automatically changes simulation steps per frame to meet the selected Auto FPS Target. This changes simulation-time throughput, not the result of an individual step. Unlocked leaves the iteration count unchanged and lets the browser run at the display refresh rate.', 'Medium, with simulation-speed tradeoff', 'medium'],
      'Maximum Frame Rate': ['Caps rendered frames to reduce GPU load, heat, and battery use. Display refresh leaves the browser uncapped. Missed deadlines are dropped instead of rendered as catch-up bursts.', 'Low to medium', 'low'],
      'Auto FPS Target': ['Sets the frame-rate goal for Auto Adjust. Unlocked disables iteration auto-adjustment. Numeric targets tune simulation steps per frame and are clamped to the display ceiling and Maximum Frame Rate setting.', 'Medium, with simulation-speed tradeoff', 'medium'],
    };
    let performanceHelpHideTimer;
    let performanceTooltip = document.querySelector('.performance-tooltip');
    if (!performanceTooltip) {
      performanceTooltip = document.createElement('div');
      performanceTooltip.className = 'performance-tooltip';
      performanceTooltip.setAttribute('role', 'tooltip');
      performanceTooltip.innerHTML = '<div class="performance-tooltip-description"></div><div class="performance-tooltip-impact"></div>';
      document.body.appendChild(performanceTooltip);
    }
    const performanceDescription = performanceTooltip.querySelector('.performance-tooltip-description');
    const performanceImpact = performanceTooltip.querySelector('.performance-tooltip-impact');
    const performanceRows = [
      ...performanceFolder.domElement.querySelectorAll('.cr'),
      ...cameraFolder.domElement.querySelectorAll('.cr')
    ];
    performanceRows.forEach(function(row) {
      const settingName = row.querySelector('.property-name')?.textContent.trim();
      const help = performanceHelp[settingName];
      if (!help)
        return;
      row.addEventListener('mouseenter', function() {
        clearTimeout(performanceHelpHideTimer);
        performanceDescription.textContent = help[0];
        performanceImpact.textContent = 'Performance impact: ' + help[1];
        performanceImpact.dataset.level = help[2];
        const rect = row.getBoundingClientRect();
        performanceTooltip.style.top = Math.max(8, Math.min(rect.top, window.innerHeight - 100)) + 'px';
        performanceTooltip.style.left = rect.left > 300 ? (rect.left - 280) + 'px' : Math.min(rect.right + 12, window.innerWidth - 272) + 'px';
        performanceTooltip.classList.add('is-visible');
      });
      row.addEventListener('mouseleave', function() {
        performanceHelpHideTimer = setTimeout(function() {
          performanceTooltip.classList.remove('is-visible');
        }, 120);
      });
    });

    display_folder.add(guiControls, 'twelveHourClock').name('12-hour clock');

    display_folder
      .add(guiControls, 'lengthUnit', {
        'km / meters / cm / mm' : 'LENGTH_UNIT_METRIC',
        'miles / ft / inch' : 'LENGTH_UNIT_IMPERIAL',
      })
      .name('Length Unit')
      .onChange(function() {
        for (let i = 0; i < weatherStations.length; i++) {
          weatherStations[i].clearChart();
        }
      });

    display_folder
      .add(guiControls, 'speedUnit', {
        'km/h' : 'SPEED_UNIT_KMH',
        'm/s' : 'SPEED_UNIT_MS',
        'mph' : 'SPEED_UNIT_MPH',
        'kt' : 'SPEED_UNIT_KT',
      })
      .name('Speed Unit')
      .onChange(function() {
        for (let i = 0; i < weatherStations.length; i++) {
          weatherStations[i].clearChart();
        }
      });

    display_folder
      .add(guiControls, 'tempUnit', {
        '°C' : 'TEMP_UNIT_C',
        '°F' : 'TEMP_UNIT_F',
        'K' : 'TEMP_UNIT_K',
      })
      .name('Temperature Unit')
      .onChange(function() {
        for (let i = 0; i < weatherStations.length; i++) {
          weatherStations[i].clearChart();
        }
      });


    var advanced_folder = datGui.addFolder('Advanced');

    advanced_folder.add(guiControls, 'enablePrecipitation')
      .onChange(function() {
        initRainDrops();
        setupPrecipitationBuffers();
        guiControls.inactiveDroplets = NUM_DROPLETS;
        gl.useProgram(precipitationProgram);
        gl.uniform1f(getUniformLoc(precipitationProgram, 'inactiveDroplets'), NUM_DROPLETS);
      })
      .name('Enable Precipitation');

    advanced_folder.add(guiControls, 'sound').name('Enable Sound').onChange(function() {
      if (guiControls.sound) {
        if (soundSystem == null) {
          soundSystem = new SoundSystem();
        }
      } else {
        soundSystem?.mute();
      }
    });

    advanced_folder.add(guiControls, 'resetAtmosphere').name('Reset atmosphere (keep terrain)');
    advanced_folder.add(guiControls, 'resetSettings').name('Reset all settings');

    pauseController = datGui.add(guiControls, 'paused').onChange(handlePause).name('Paused').listen();
    datGui.add(guiControls, 'download').name('Save Simulation to File');

    datGui.width = 400;
  }

  // guiControls.paused = true; // pause before first iteration for debugging

  await loadingBar.set(6, 'Initializing Sounding Graph');
  // END OF GUI

  function startSimulation()
  {
    SETUP_MODE = false;
    // A setup tap may have queued the generic pointer path as well as the
    // immediate preview path. Neither may be consumed after the transition:
    // doing so would reapply the tap to the newly live terrain/tool state.
    pendingPointerClientX = null;
    pendingPointerClientY = null;
    pendingPointerForcesY = false;
    setupMousePress = null;
    setupTouchPress = null;
    setupMouseMoved = false;
    setupTouchMoved = false;
    setupStartPending = false;
    document.body.classList.add('simulation-started');
    gl.useProgram(postProcessingProgram);
    gl.uniform1f(getUniformLoc(postProcessingProgram, 'exposure'), guiControls.exposure);
    datGui.show(); // unhide

    clockEl = document.createElement('div');
    clockEl.className = 'simulation-clock';
    document.body.appendChild(clockEl);
    lastClockTextKey = '';

    diagnosticLegend = document.createElement('div');
    diagnosticLegend.className = 'diagnostic-legend';
    diagnosticLegend.hidden = true;
    diagnosticLegend.innerHTML = `
      <strong class="diagnostic-legend-title diagnostic-legend-reflectivity-title">Estimated Reflectivity</strong>
      <strong class="diagnostic-legend-title diagnostic-legend-cape-title">Surface-parcel CAPE estimate (J/kg)</strong>
      <div class="diagnostic-legend-scale diagnostic-legend-reflectivity-scale"></div>
      <div class="diagnostic-legend-labels diagnostic-legend-reflectivity-labels"><span>Light</span><span>Moderate</span><span>Heavy</span><span>Extreme</span></div>
      <div class="diagnostic-legend-scale diagnostic-legend-cape-scale"></div>
      <div class="diagnostic-legend-labels diagnostic-legend-cape-labels"><span>0</span><span>500</span><span>1000</span><span>2000</span><span>3000+</span></div>`;
    document.body.appendChild(diagnosticLegend);
    capeHoverTooltip = document.createElement('div');
    capeHoverTooltip.className = 'cape-hover-tooltip';
    capeHoverTooltip.hidden = true;
    document.body.appendChild(capeHoverTooltip);

    simDateTime = new Date(2000, Math.floor(guiControls.month) - 1, (guiControls.month % 1) * 30.417);

    // initialize time and solar angle
    if (guiControls.dayNightCycle) {
      onUpdateTimeOfDaySlider();
      onUpdateMonthSlider();
    } else {
      updateSunlight('MANUAL_ANGLE'); // set angle from savefile
    }
  }

  // Sounding-graph throttling state. Reading a column of cells back from the
  // GPU used to issue three synchronous gl.readPixels calls that drained the
  // pipeline. The reads now use three persistent PIXEL_PACK_BUFFERs behind one
  // fence at ~5 Hz; renderColumn() runs when the fence signals.
  var soundingGraph = {
    graphCanvas : null,
    ctx : null,
    lastDrawMs : -Infinity,
    baseTextureValues : null,
    waterTextureValues : null,
    wallTextureValues : null,
    syncCapable : true,
    sync : null,
    pending : null,
    pbos : null,
    pboHeight : 0,
    reset : function() {
      if (this.sync) gl.deleteSync(this.sync);
      if (this.pbos) {
        for (const pbo of this.pbos)
          gl.deleteBuffer(pbo);
      }
      this.sync = null;
      this.pending = null;
      this.pbos = null;
      this.pboHeight = 0;
    },
    init : function() {
      this.graphCanvas = document.getElementById('graphCanvas');
      this.graphCanvas.height = window.innerHeight;
      this.graphCanvas.width = this.graphCanvas.height;
      this.ctx = this.graphCanvas.getContext('2d');
      var style = this.graphCanvas.style;
      if (guiControls.showGraph)
        style.display = 'block';
      else
        style.display = 'none';
    },
    poll : function() {
      if (!this.sync) return false;
      if (gpuDownloadsDeferred()) return false; // see gpuDownloadsDeferred: a driver flush
      const status = gl.clientWaitSync(this.sync, 0, 0);
      if (status === gl.WAIT_FAILED) {
        this.reset();
        this.syncCapable = false;
        return false;
      }
      if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
        return false;
      gl.deleteSync(this.sync);
      this.sync = null;
      const sample = this.pending;
      this.pending = null;
      const targets = [this.baseTextureValues, this.waterTextureValues, this.wallTextureValues];
      for (let i = 0; i < 3; i++) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbos[i]);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, targets[i]);
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      if (sample && sample.height === sim_res_y)
        this.renderColumn(sample.simXpos, sample.simYpos);
      return true;
    },
    draw : function(simXpos, simYpos) {
      this.poll();
      const nowMs = performance.now();
      if (nowMs - this.lastDrawMs < 200 || this.sync)
        return; // throttled: repaints at ~5 Hz without stalling queued frames
      // Nothing below this line may queue work on a frame that already deferred a download;
      // the four-value column read is the same driver flush as any other download.
      if (gpuDownloadsDeferred())
        return;
      this.lastDrawMs = nowMs;

      if (!this.baseTextureValues || this.baseTextureValues.length != 4 * sim_res_y)
        this.baseTextureValues = new Float32Array(4 * sim_res_y);
      if (!this.waterTextureValues || this.waterTextureValues.length != 4 * sim_res_y)
        this.waterTextureValues = new Float32Array(4 * sim_res_y);
      if (!this.wallTextureValues || this.wallTextureValues.length != 4 * sim_res_y)
        this.wallTextureValues = new Int32Array(4 * sim_res_y);

      if (this.syncCapable) {
        if (!this.pbos || this.pboHeight !== sim_res_y) {
          this.reset();
          const pbos = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer()];
          if (pbos.some(b => !b)) {
            for (const b of pbos) if (b) gl.deleteBuffer(b);
            this.syncCapable = false;
          } else {
            const byteLen = 4 * sim_res_y * 4;
            for (const pbo of pbos) {
              gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
              gl.bufferData(gl.PIXEL_PACK_BUFFER, byteLen, gl.STREAM_READ);
            }
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            this.pbos = pbos;
            this.pboHeight = sim_res_y;
          }
        }
        if (this.syncCapable && this.pbos) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbos[0]);
          gl.readBuffer(gl.COLOR_ATTACHMENT0);
          gl.readPixels(simXpos, 0, 1, sim_res_y, gl.RGBA, gl.FLOAT, 0);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbos[1]);
          gl.readBuffer(gl.COLOR_ATTACHMENT1);
          gl.readPixels(simXpos, 0, 1, sim_res_y, gl.RGBA, gl.FLOAT, 0);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbos[2]);
          gl.readBuffer(gl.COLOR_ATTACHMENT2);
          gl.readPixels(simXpos, 0, 1, sim_res_y, gl.RGBA_INTEGER, gl.INT, 0);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          if (this.sync) {
            this.pending = { simXpos, simYpos, height : sim_res_y };
            return;
          }
          this.reset();
          this.syncCapable = false;
        }
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.readPixels(simXpos, 0, 1, sim_res_y, gl.RGBA, gl.FLOAT,
                    this.baseTextureValues); // read a vertical culumn of cells
      gl.readBuffer(gl.COLOR_ATTACHMENT1);
      gl.readPixels(simXpos, 0, 1, sim_res_y, gl.RGBA, gl.FLOAT, this.waterTextureValues);
      gl.readBuffer(gl.COLOR_ATTACHMENT2);
      gl.readPixels(simXpos, 0, 1, sim_res_y, gl.RGBA_INTEGER, gl.INT, this.wallTextureValues);
      this.renderColumn(simXpos, simYpos);
    },
    renderColumn : function(simXpos, simYpos) {
      var baseTextureValues = this.baseTextureValues;
      var waterTextureValues = this.waterTextureValues;
      var wallTextureValues = this.wallTextureValues;


      const graphBottem = this.graphCanvas.height - 40; // in pixels

      var c = this.ctx;

      c.clearRect(0, 0, graphCanvas.width, graphCanvas.height);
      c.fillStyle = '#00000055';
      c.fillRect(0, 0, graphCanvas.width, graphCanvas.height);

      drawIsotherms();

      var reachedAir = false;
      var surfaceLevel;

      // Draw temperature line
      c.beginPath();
      for (var y = 0; y < sim_res_y; y++) {
        var potentialTemp = baseTextureValues[4 * y + 3];

        var temp = potentialTemp - ((y / sim_res_y) * guiControls.simHeight * guiControls.dryLapseRate) / 1000.0 - 273.15;

        var scrYpos = map_range(y, sim_res_y, 0, 0, graphBottem);

        c.font = '15px "Segoe UI", Tahoma, sans-serif';
        c.fillStyle = 'white';

        if (wallTextureValues[4 * y + 1] != 0) { // if this is fluid cell
          if (!reachedAir) {
            // first non wall cell
            reachedAir = true;
            surfaceLevel = y;

            if (simYpos < surfaceLevel)
              simYpos = surfaceLevel;
          }
          if (reachedAir && y == simYpos) {
            // c.fillText('' + Math.round(map_range(y-1, 0, sim_res_y, 0,
            // guiControls.simHeight)) + ' m', 5, scrYpos + 5);
            c.strokeStyle = '#FFF';
            c.lineWidth = 1.0;
            c.strokeRect(T_to_Xpos(temp, scrYpos), scrYpos, 10,
                         1); // vertical position indicator
            c.fillText('' + printTemp(temp), T_to_Xpos(temp, scrYpos) + 20, scrYpos + 5);
          }

          c.lineTo(T_to_Xpos(temp, scrYpos), scrYpos);  // temperature
        } else if (wallTextureValues[4 * y + 2] == 0) { // is surface layer
          if (wallTextureValues[4 * y + 0] != 2) {      // is land, urban or fire
            c.fillStyle = 'white';
            c.lineWidth = 1.0;

            let soilMoisture_mm = waterTextureValues[4 * y + 2];
            if (soilMoisture_mm > 0.) {
              c.fillText('💧' + printSoilMoisture(soilMoisture_mm), 65, scrYpos + 17);
            }

            let snowHeight_cm = waterTextureValues[4 * y + 3];
            if (snowHeight_cm > 0.) {
              c.fillText('❄' + printSnowHeight(snowHeight_cm), 160, scrYpos + 17); // display snow height
            }
          } else if (wallTextureValues[4 * y + 0] == 2) {                          // is water
            c.fillStyle = 'lightblue';
            c.lineWidth = 1.0;
            let waterTempC = KtoC(potentialTemp);                                                           // water temperature is stored as absolute, not dependant on height
            c.fillText('🌊 🌡' + printTemp(waterTempC), T_to_Xpos(waterTempC, scrYpos) - 33, scrYpos + 17); // display water surface temperature
          }
        }
      }
      c.lineWidth = 2.0; // 3
      c.strokeStyle = '#FF0000';
      c.stroke();


      // Draw wind indicators
      c.beginPath();
      for (var y = surfaceLevel; y < sim_res_y; y++) {

        var scrYpos = map_range(y, sim_res_y, 0, 0, graphBottem);

        var velocity = rawVelocityTo_ms(baseTextureValues[4 * y]); // horizontal wind velocity

        let Xpos = this.graphCanvas.width - 70;

        c.moveTo(Xpos, scrYpos);
        c.lineTo(Xpos + velocity * 2.5, scrYpos); // draw line segment
      }

      c.lineWidth = 2.0; // 3
      c.strokeStyle = '#666666';
      c.stroke();


      // Draw Dew point line
      c.beginPath();
      for (var y = surfaceLevel; y < sim_res_y; y++) {

        if (wallTextureValues[4 * y + 1] != 0) { // fluid cell

          var dewPoint = KtoC(dewpoint(waterTextureValues[4 * y]));

          var temp = baseTextureValues[4 * y + 3] - ((y / sim_res_y) * guiControls.simHeight * guiControls.dryLapseRate) / 1000.0;
          if (guiControls.realDewPoint) {
            dewPoint = Math.min(KtoC(temp), dewPoint);
          }

          var scrYpos = map_range(y, sim_res_y, 0, 0, graphBottem);

          var velocity = rawVelocityTo_ms(Math.sqrt(Math.pow(baseTextureValues[4 * y], 2) + Math.pow(baseTextureValues[4 * y + 1], 2)));

          c.font = '15px "Segoe UI", Tahoma, sans-serif';
          c.fillStyle = 'white';

          // c.fillText('Surface: ' + y, 10, scrYpos);
          if (y == simYpos) {
            c.fillText('' + printAltitude(map_range(y - 1, 0, sim_res_y, 0, guiControls.simHeight)), 5, scrYpos + 5);

            let rh = relativeHumd(temp, waterTextureValues[4 * y]);

            if (guiControls.realDewPoint) {
              rh = Math.min(rh, 100.0);
            }

            c.fillText(rh.toFixed(1) + ' %', this.graphCanvas.width - 180, scrYpos + 20);

            c.fillText('' + printVelocity(velocity), this.graphCanvas.width - 113, scrYpos + 20);


            c.strokeStyle = '#FFF';
            c.lineWidth = 1.0;


            c.strokeRect(T_to_Xpos(dewPoint, scrYpos) - 10, scrYpos, 10,
                         1); // vertical position indicator
            c.fillText('' + printTemp(dewPoint), T_to_Xpos(dewPoint, scrYpos) - 70, scrYpos + 5);
          }

          c.lineTo(T_to_Xpos(dewPoint, scrYpos), scrYpos); // draw line segment
        }
      }

      c.lineWidth = 2.0; // 3
      c.strokeStyle = '#0055FF';
      c.stroke();

      // Draw rising parcel temperature line
      var water = waterTextureValues[4 * simYpos];
      var potentialTemp = baseTextureValues[4 * simYpos + 3];
      var initialTemperature = potentialTemp - ((simYpos / sim_res_y) * guiControls.simHeight * guiControls.dryLapseRate) / 1000.0;
      var initialCloudWater = waterTextureValues[4 * simYpos + 1];
      // var temp = potentialTemp - ((y / sim_res_y) * guiControls.simHeight *
      // guiControls.dryLapseRate) / 1000.0 - 273.15;
      var prevTemp = initialTemperature;
      var prevCloudWater = initialCloudWater;

      var drylapsePerCell = ((-1.0 / sim_res_y) * guiControls.simHeight * guiControls.dryLapseRate) / 1000.0;

      reachedSaturation = false;

      c.beginPath();
      var scrYpos = map_range(simYpos, sim_res_y, 0, 0, graphBottem);
      c.moveTo(T_to_Xpos(KtoC(initialTemperature), scrYpos), scrYpos);
      for (var y = simYpos + 1; y < sim_res_y; y++) {
        var dT = drylapsePerCell;

        var cloudWater = Math.max(water - maxWater(prevTemp + dT),
                                  0.0); // how much cloud water there would be after that
        // temperature change

        var dWt = (cloudWater - prevCloudWater) * guiControls.evapHeat; // how much that water phase change would
        // change the temperature

        var actualTempChange = dT_saturated(dT, dWt);

        var T = prevTemp + actualTempChange;

        var scrYpos = map_range(y, sim_res_y, 0, 0, graphBottem);

        c.lineTo(T_to_Xpos(KtoC(T), scrYpos), scrYpos); // temperature

        prevTemp = T;
        prevCloudWater = Math.max(water - maxWater(prevTemp), 0.0);

        if (!reachedSaturation && prevCloudWater > 0.0) {
          reachedSaturation = true;
          c.strokeStyle = '#008800'; // dark green for dry lapse rate
          c.stroke();

          if (y - simYpos > 5) {
            c.beginPath();
            c.moveTo(T_to_Xpos(KtoC(T), scrYpos) - 0, scrYpos); // temperature
            c.lineTo(T_to_Xpos(KtoC(T), scrYpos) + 40,
                     scrYpos);                                  // Horizontal ceiling line
            c.strokeStyle = '#FFFFFF';
            c.stroke();
            c.fillText('' + printAltitude(Math.round(map_range(y - 1, 0, sim_res_y, 0, guiControls.simHeight))), T_to_Xpos(KtoC(T), scrYpos) + 50, scrYpos + 5);
          }

          c.beginPath();
          c.moveTo(T_to_Xpos(KtoC(T), scrYpos), scrYpos); // temperature
        }
      }

      c.lineWidth = 2.0;           // 3
      if (reachedSaturation) {
        c.strokeStyle = '#00FF00'; // light green for saturated lapse rate
      } else
        c.strokeStyle = '#008800';

      c.stroke();


      c.fillText('' + printDistance(map_range(simXpos, 0, sim_res_y, 0, guiControls.simHeight)), this.graphCanvas.width - 70, 20);


      function T_to_Xpos(T, y)
      {
        // temperature to horizontal position
        var normX = T * 0.0115 + 1.18 - (y / graphBottem) * 0.8; // -30 to 50
        return normX * this.graphCanvas.width;                   // T * 7.5 + 780.0 - 600.0 * (y / graphBottem);
      }

      function drawIsotherms()
      {
        c.strokeStyle = '#964B00';
        c.beginPath();
        c.fillStyle = 'white';

        for (var T = -80.0; T <= 50.0; T += 10.0) {
          c.moveTo(T_to_Xpos(T, graphBottem), graphBottem);
          c.lineTo(T_to_Xpos(T, 0), 0);

          if (T >= -30.0)
            c.fillText(printTemp(Math.round(T)), T_to_Xpos(T, graphBottem) - 20, this.graphCanvas.height - 5);
        }
        c.lineWidth = 1.0;
        c.stroke();
        // draw 0 degree line thicker
        c.beginPath();
        c.moveTo(T_to_Xpos(0, graphBottem), graphBottem);
        c.lineTo(T_to_Xpos(0, 0), 0);
        c.lineWidth = 3.0;
        c.stroke();
      }
    }, // end of draw()
  };
  soundingGraph.init();

  function hideOrShowGraph()
  {
    soundingGraph.graphCanvas.style.display = guiControls.showGraph ? 'block' : 'none';
    if (guiControls.showGraph)
      soundingGraph.lastDrawMs = -Infinity; // paint immediately instead of after the throttle window
  }

  await loadingBar.set(7, 'Setting up eventlisteners');
  // END OF GRAPH


  sim_aspect = sim_res_x / sim_res_y;

  var canvas_aspect;

  function syncCanvasAspect()
  {
    invalidateCanvasDisplayRectCache();
    const displayWidth = getCanvasDisplayWidth();
    const displayHeight = getCanvasDisplayHeight();
    canvas_aspect = displayWidth / displayHeight;
    return {displayWidth, displayHeight};
  }

  const initialPixelRatio = getRenderPixelRatio();
  canvas.style.width = '100vw';
  canvas.style.height = '100vh';
  canvas.style.display = 'block';
  const {displayWidth : initialDisplayWidth, displayHeight : initialDisplayHeight} = syncCanvasAspect();
  canvas.width = Math.max(1, Math.floor(initialDisplayWidth * initialPixelRatio));
  canvas.height = Math.max(1, Math.floor(initialDisplayHeight * initialPixelRatio));
  // The camera is constructed before the canvas aspect is known. Fit it once
  // the real viewport is measured, before the first setup-preview frame.
  cam.center();
  soundingGraph.graphCanvas.height = Math.max(1, Math.floor(initialDisplayHeight));
  soundingGraph.graphCanvas.width = soundingGraph.graphCanvas.height;

  var mouseXinSim, mouseYinSim;
  var prevMouseXinSim, prevMouseYinSim;
  let resizeAnimationFrame;

  function resizeSimulationCanvases(force = false)
  {
    resizeAnimationFrame = undefined;
    if (!renderResourcesReady)
      return;
    const {displayWidth, displayHeight} = syncCanvasAspect();
    const pixelRatio = getRenderPixelRatio();
    const width = Math.max(1, Math.floor(displayWidth * pixelRatio));
    const height = Math.max(1, Math.floor(displayHeight * pixelRatio));
    if (!force && canvas.width == width && canvas.height == height)
      return;

    canvas.width = width;
    canvas.height = height;

    soundingGraph.graphCanvas.height = Math.max(1, Math.floor(displayHeight));
    soundingGraph.graphCanvas.width = Math.max(1, Math.floor(displayHeight));
    soundingGraph.lastDrawMs = -Infinity; // repaint the graph immediately after a resize

    if (gl.isContextLost())
      return;

    // The vapor generator's production radius is ~12 CSS px on screen, so it
    // tracks the canvas height, not the grid.
    gl.useProgram(boundaryProgram);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'vaporTipRadiusCells'), vaporTipRadiusCells());

    createBloomFBOs();
    createHdrFBO();
    if (temporalHistoryTexture)
      createTemporalHistoryTexture();
  }

  function isDocumentFullscreen()
  {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  // Called from the frame loop, so every bit of it has to be a no-op until the
  // fullscreen state actually flips: the per-frame version rewrote the dat.gui
  // checkbox every frame and re-armed a resize pass, whose syncCanvasAspect()
  // invalidated the cached canvas display rect 60 times a second — forcing a
  // layout flush wherever the rect was read afterwards in the frame.
  // null forces the first call (once guiControls and the controller exist) to
  // apply instead of being skipped, matching the previous unconditional write.
  let lastFullscreenControlState = null;

  function syncFullscreenControl()
  {
    const active = isDocumentFullscreen();
    if (active === lastFullscreenControlState)
      return; // nothing changed — skip the DOM and rect-cache writes
    lastFullscreenControlState = active;
    if (guiControls)
      guiControls.fullscreenMode = active;
    if (fullscreenModeController)
      fullscreenModeController.updateDisplay();
    scheduleCanvasResize();
  }

  async function setFullscreenMode(enabled)
  {
    const target = document.documentElement;
    try {
      if (enabled) {
        if (!isDocumentFullscreen()) {
          const requestFullscreen = target.requestFullscreen || target.webkitRequestFullscreen;
          if (requestFullscreen)
            await requestFullscreen.call(target);
        }
      } else if (isDocumentFullscreen()) {
        const exitFullscreen = document.exitFullscreen || document.webkitExitFullscreen;
        if (exitFullscreen)
          await exitFullscreen.call(document);
      }
    } catch (err) {
      console.warn('Fullscreen request failed:', err);
    }
    syncFullscreenControl();
  }

  // A resize on a phone is not one event: a URL-bar collapse, an orientation
  // change and the visual-viewport resize each fire on consecutive frames (three
  // listeners feed this), and ResizeObserver adds its own. The old path
  // reallocated the HDR target, the lightning coverage planes and the whole
  // bloom pyramid on every one of those frames — tens of megabytes of texture
  // churn per frame, which is the rotation / URL-bar stutter. The reallocation
  // now runs once, RESIZE_SETTLE_MS after the size stops changing; until then
  // the browser scales the last frame into the new CSS size, which is what the
  // eye expects while the toolbar is still moving.
  const RESIZE_SETTLE_MS = 120;
  let resizeSettleTimer;

  function scheduleCanvasResize()
  {
    syncCanvasAspect();
    if (resizeAnimationFrame === undefined)
      resizeAnimationFrame = requestAnimationFrame(() => {
        resizeAnimationFrame = undefined;
        if (resizeSettleTimer !== undefined)
          clearTimeout(resizeSettleTimer);
        resizeSettleTimer = setTimeout(() => {
          resizeSettleTimer = undefined;
          resizeSimulationCanvases();
        }, RESIZE_SETTLE_MS);
      });
  }

  applySuperSharpDetail = function() {
    resizeSimulationCanvases(true);
  };

  // Re-pin the anisotropic-filtering level on every mip-mapped texture that
  // supports it. Called at startup (uploads already applied the current
  // setting) and whenever the Performance > Anisotropic Filtering toggle flips.
  applyAnisotropicFiltering = function() {
    const enabled = !(guiControls && guiControls.anisotropicFiltering === false);
    gl.bindTexture(gl.TEXTURE_2D, noiseTexture);
    configureLightningAnisotropy(gl, enabled);
    for (let i = 0; i < lightningTextures.length; i++) {
      const tex = lightningTextures[i];
      if (!tex) continue;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      configureLightningAnisotropy(gl, enabled);
    }
  };

  window.addEventListener('resize', scheduleCanvasResize);
  window.addEventListener('resize', invalidateCanvasDisplayRectCache);
  window.addEventListener('scroll', invalidateCanvasDisplayRectCache, true);
  window.visualViewport?.addEventListener('resize', scheduleCanvasResize);
  window.visualViewport?.addEventListener('resize', invalidateCanvasDisplayRectCache);
  document.addEventListener('fullscreenchange', syncFullscreenControl);
  document.addEventListener('webkitfullscreenchange', syncFullscreenControl);
  if (typeof ResizeObserver !== 'undefined')
    new ResizeObserver(scheduleCanvasResize).observe(canvas);

  function logSample()
  {
    // mouse position in sim coordinates
    var simXpos = Math.floor(Math.abs(mod(mouseXinSim * sim_res_x, sim_res_x)));
    var simYpos = Math.min(Math.max(Math.floor(mouseYinSim * sim_res_y), 0), sim_res_y - 1);

    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);                                         // basetexture
    var baseTextureValues = new Float32Array(4);
    gl.readPixels(simXpos, simYpos, 1, 1, gl.RGBA, gl.FLOAT, baseTextureValues); // read single cell at mouse position

    // gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
    gl.readBuffer(gl.COLOR_ATTACHMENT1); // watertexture
    var waterTextureValues = new Float32Array(4);
    gl.readPixels(simXpos, simYpos, 1, 1, gl.RGBA, gl.FLOAT, waterTextureValues);

    gl.readBuffer(gl.COLOR_ATTACHMENT2); // walltexture
    var wallTextureValues = new Int8Array(4);
    gl.readPixels(simXpos, simYpos, 1, 1, gl.RGBA_INTEGER, gl.BYTE, wallTextureValues);

    gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_0);
    gl.readBuffer(gl.COLOR_ATTACHMENT0); // lighttexture_1
    var lightTextureValues = new Float32Array(4);
    gl.readPixels(simXpos, simYpos, 1, 1, gl.RGBA, gl.FLOAT, lightTextureValues);

    gl.bindFramebuffer(gl.FRAMEBUFFER, precipitationFeedbackFrameBuff);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    var precipitationFeedbackTextureValues;
    if (fixedPointPrecipitationFeedback) {
      var FixedArray = globalThis[precipitationFixed.arrayType];
      var fixedPointSample = new FixedArray(4);
      gl.readPixels(simXpos, simYpos, 1, 1, gl.RGBA, gl[precipitationFixed.type], fixedPointSample);
      precipitationFeedbackTextureValues = new Float32Array(4);
      if (precipitationFixed.unormSigned) {
        // attachments 0: heat+/heat-/vapor+/vapor- split halves; reconstruct the signed sum.
        const half = index => fixedPointSample[index] / precipitationFixed.denominator;
        precipitationFeedbackTextureValues[0] = 0.0; // mass lives in attachment 1 A on this tier
        precipitationFeedbackTextureValues[1] = (half(0) - half(1)) * precipitationFixed.channelScales[0];
        precipitationFeedbackTextureValues[2] = (half(2) - half(3)) * precipitationFixed.channelScales[2];
        precipitationFeedbackTextureValues[3] = 0.0;
        gl.readBuffer(gl.COLOR_ATTACHMENT1); // mass is stored in A (scale 8)
        var massSample = new Uint8Array(4);
        gl.readPixels(simXpos, simYpos, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, massSample);
        precipitationFeedbackTextureValues[0] = massSample[3] / precipitationFixed.denominator * precipitationFixed.massScale;
      } else {
        for (let i = 0; i < 4; i++)
          precipitationFeedbackTextureValues[i] = fixedPointSample[i] / precipitationFixed.denominator * precipitationFixed.channelScales[i];
      }
    } else {
      precipitationFeedbackTextureValues = new Float32Array(4);
      gl.readPixels(simXpos, simYpos, 1, 1, gl.RGBA, gl.FLOAT, precipitationFeedbackTextureValues);
    }

    console.log(' ');
    console.log(' ');
    console.log('Sample at:      X: ' + simXpos + ' (' + simXpos * cellHeight / 1000 + ' km)', '  Y: ' + simYpos + ' (' + simYpos * cellHeight / 1000 + ' km)');
    console.log('BASE-----------------------------------------');
    console.log('[0] X-vel:', baseTextureValues[0]);
    console.log('[1] Y-vel:', baseTextureValues[1]);
    console.log('[2] Press:', baseTextureValues[2]);
    console.log('[3] Temp :', baseTextureValues[3].toFixed(2) + ' K   ', KtoC(baseTextureValues[3]).toFixed(2) + ' °C   ', KtoC(potentialToRealT(baseTextureValues[3], simYpos)).toFixed(2) + ' °C');

    console.log('WATER-----------------------------------------');
    console.log('[0] Water:     ', waterTextureValues[0]);
    console.log('[1] Cloudwater:', waterTextureValues[1]);
    console.log('[2] Soil Moisture / Precipitation:', waterTextureValues[2]);
    console.log('[3] Smoke/snow:', waterTextureValues[3]);

    console.log('WALL-----------------------------------------');
    console.log('[0] walltype :         ', wallTextureValues[0]);
    console.log('[1] distance:          ', wallTextureValues[1]);
    console.log('[2] Vertical distance :', wallTextureValues[2]);
    console.log('[3] Vegetation:        ', wallTextureValues[3]);

    console.log('LIGHT-----------------------------------------');
    console.log('[0] Sunlight:  ', lightTextureValues[0].toFixed(2), 'W/m²');
    console.log('[1] IR Heating:', (lightTextureValues[1] / 0.000002).toFixed(2), 'W/m²  (includes sunlight absorbed by smoke)'); // net effect of ir
    console.log('[2] IR down:   ', lightTextureValues[2].toFixed(2), 'W/m²', KtoC(IR_temp(lightTextureValues[2])).toFixed(2) + ' °C');
    console.log('[3] IR up:     ', lightTextureValues[3].toFixed(2), 'W/m²', KtoC(IR_temp(lightTextureValues[3])).toFixed(2) + ' °C');
    console.log('Net IR up:     ', (lightTextureValues[3] - lightTextureValues[2]).toFixed(2), 'W/m²');

    console.log('PRECIPITATION FEEDBACK-------------------------');
    console.log('[0] Mass:  ', precipitationFeedbackTextureValues[0]);
    console.log('[1] Heat:', precipitationFeedbackTextureValues[1]); // net effect of ir
    console.log('[2] Vapor:   ', precipitationFeedbackTextureValues[2]);
    console.log('[3] Snow deposition:     ', precipitationFeedbackTextureValues[3]);
  }


  var middleMousePressed = false;
  var leftMousePressed = false;
  var prevMouseX = 0;
  var prevMouseY = 0;
  var mouseX = 0;
  var mouseY = 0;
  const SETUP_DRAG_THRESHOLD_PX = 6;
  let setupMousePress = null;
  let setupStartPending = false;
  let setupMouseMoved = false;
  let setupTouchPress = null;
  let setupTouchMoved = false;
  // Touch browsers can synthesize a mouse press/release after touchend. Once
  // setup has committed, that compatibility press must not become a terrain
  // brush stroke in the live simulation.
  let lastTouchInputTimeMs = -Infinity;
  function setupPointerDragged(start, clientX, clientY)
  {
    if (!start) return false;
    const dx = clientX - start.x;
    const dy = clientY - start.y;
    return dx * dx + dy * dy >= SETUP_DRAG_THRESHOLD_PX * SETUP_DRAG_THRESHOLD_PX;
  }
  var ctrlPressed = false;
  var rightCtrlPressed = false;
  var bPressed = false;
  var leftPressed = false;
  var downPressed = false;
  var rightPressed = false;
  var upPressed = false;
  var plusPressed = false;
  var minusPressed = false;
  var zPressed = false;

  // EVENT LISTENERS

  window.addEventListener('wheel', function(event) {
    // A wheel over UI chrome — the controls panel, the intro page,
    // inputs, a station marker — belongs to the UI: the panel scrolls natively
    // and the camera never moves. Only a wheel over the world itself zooms.
    // Before this guard, scrolling the simulation controls also zoomed the
    // camera at the cursor's world position, which made the panel unusable.
    if (event.target !== canvas) {
      if (event.target instanceof Element && event.target.closest('.weather-station')) {
        event.preventDefault();
      }
      return;
    }

    var delta = 0.1;
    if (event.deltaY > 0)
      delta *= -1;
    if (typeof lastWheel == 'undefined')
      lastWheel = 0; // init static variable
    // While frames are slow the browser holds wheel events back and merges them. So count the
    // notches in an event from its size (100 px each, or 3 lines in line mode), and rate limit
    // by the time each event happened: queued events are handled back-to-back, and timing
    // them by the clock here threw most of a scroll away.
    const notchSize = event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? 1 : 100;
    const notches = Math.min(8, Math.max(1, Math.floor(Math.abs(event.deltaY) / notchSize + 0.25)));
    const now = event.timeStamp;

    if (bPressed) {
      const activeBrushControl = guiControls.wholeWidth ? 'wholeWidthBrushWidth' : 'brushSize';
      guiControls[activeBrushControl] *= 1.0 + delta * 1.0;
      if (guiControls[activeBrushControl] < 1)
        guiControls[activeBrushControl] = 1;
      else if (guiControls[activeBrushControl] > (guiControls.wholeWidth ? 100 : 200))
        guiControls[activeBrushControl] = guiControls.wholeWidth ? 100 : 200;
    } else {
      if (now - lastWheel > 20) {
        // change zoom
        lastWheel = now;

        for (let i = 0; i < notches; i++)
          cam.zoomAtMousePos(delta);
      }
    }
  }, {passive : false});

  // Pointer input is coalesced to one update per rendered frame.
  //
  // A high-rate mouse, a pen or a phone digitiser delivers far more move events than the
  // app has frames - the browser happily fires 120-1000 per second - and every one of them
  // used to walk the canvas rect and (while panning) push a camera delta. Only the last
  // position before the next frame can affect anything, because the tool is applied from
  // draw(). Storing the position here and consuming it there is the same picture with a
  // fraction of the event work, and a drag can no longer spend its budget in handlers.
  let pendingPointerClientX = null, pendingPointerClientY = null;
  let pendingPointerForcesY = false;
  function applyPendingPointerPosition()
  {
    if (pendingPointerClientX === null)
      return;
    const rect = getCanvasDisplayRect();
    mouseX = pendingPointerClientX - rect.left;
    // Lock y pos while drawing lake / sea, so a hand that drifts does not tilt the shore -
    // except on the press itself, which is what plants the shore's height.
    if (pendingPointerForcesY ||
        !((guiControls.tool == 'TOOL_WALL_SEA' || guiControls.tool == 'TOOL_SUPER_LAKE') && leftMousePressed))
      mouseY = pendingPointerClientY - rect.top;
    pendingPointerForcesY = false;
    pendingPointerClientX = null;
    pendingPointerClientY = null;

    if (middleMousePressed) {
      const displayWidth = getCanvasDisplayWidth();
      cam.changeViewXpos(((mouseX - prevMouseX) / cam.curZoom / displayWidth) * 2.0);
      cam.changeViewYpos(-((mouseY - prevMouseY) / cam.curZoom / displayWidth) * 2.0);
      prevMouseX = mouseX;
      prevMouseY = mouseY;
    }
  }
  function updateSetupPointerPosition(clientX, clientY)
  {
    const rect = getCanvasDisplayRect();
    // Match upstream's immediate pointer-to-preview update. The setup preview
    // is visual feedback, so don't wait for the simulation input queue to drain.
    mouseX = clientX - rect.left;
    mouseY = clientY - rect.top;
    pendingPointerClientX = null;
    pendingPointerClientY = null;
    pendingPointerForcesY = false;
  }
  function queuePointerPreviewPosition(event)
  {
    // A synthetic mousemove following a touch is not a new hover/drag. Pointer
    // Events still handle the real touch, so only the compatibility mouse
    // fallback is suppressed here.
    if (event.type === 'mousemove' && typeof lastTouchInputTimeMs !== 'undefined' &&
        performance.now() - lastTouchInputTimeMs < 700)
      return;
    if (SETUP_MODE)
      updateSetupPointerPosition(event.clientX, event.clientY);
    else {
      pendingPointerClientX = event.clientX;
      pendingPointerClientY = event.clientY;
    }
    if (SETUP_MODE && setupMousePress && setupPointerDragged(setupMousePress, event.clientX, event.clientY))
      setupMouseMoved = true;
  }
  // Pointer Events cover mouse, pen, and modern touch input consistently;
  // retain mousemove as a fallback for older browsers and compatibility events.
  window.addEventListener('pointermove', queuePointerPreviewPosition);
  window.addEventListener('mousemove', queuePointerPreviewPosition);
  window.addEventListener('pointerdown', function(event) {
    if (SETUP_MODE)
      updateSetupPointerPosition(event.clientX, event.clientY);
  });

  canvas.addEventListener('mousedown', function(e) { mouseDownEvent(e); });
  // Belt and braces for the same problem: no native drag may start from the canvas, and
  // no drag-select may pick it up as an element.
  canvas.addEventListener('dragstart', function(e) { e.preventDefault(); });
  canvas.addEventListener('selectstart', function(e) { e.preventDefault(); });
  canvas.addEventListener('mouseenter', function() { pointerOverCanvas = true; });
  canvas.addEventListener('mouseleave', function() { pointerOverCanvas = false; });
  canvas.addEventListener('contextmenu', function(e) {
    if (guiControls.tool == 'TOOL_DERECHO' || guiControls.tool == 'TOOL_MICROBURST')
      e.preventDefault();
    if (guiControls.tool == 'TOOL_LIGHTNING_ROD' || guiControls.tool == 'TOOL_SUPER_LIGHTNING_ROD' || guiControls.tool == 'TOOL_LIGHTNING_GENERATOR' || guiControls.tool == 'TOOL_VAPOR_GENERATOR' || guiControls.tool == 'TOOL_TORNADO')
      e.preventDefault();
    else if (guiControls.tool == 'TOOL_POWER_LINE')
      e.preventDefault();
  });
  graphCanvas.addEventListener('mousedown', function(e) { mouseDownEvent(e); });


  function findSimYposAboveSurfaceAtMouseX()
  {
    const simXpos = clamp(Math.floor(mouseXinSim * sim_res_x), 0, sim_res_x - 1);
    const simYpos = clamp(Math.floor(mouseYinSim * sim_res_y), 0, sim_res_y - 1);
    return findSimYposAboveSurfaceAt(simXpos, simYpos);
  }

  function findSimYposAboveSurfaceAt(simXpos, simYpos) // find the lowest location that is not underground
  {

    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
    gl.readBuffer(gl.COLOR_ATTACHMENT2); // walltexture

    var wallTextureValues = new Int8Array(4 * sim_res_y);
    gl.readPixels(simXpos, 0, 1, sim_res_y, gl.RGBA_INTEGER, gl.BYTE, wallTextureValues); // read a vertical culumn of cells

    if (wallTextureValues[simYpos * 4 + 1] > 0) {                                         // place at mouse position of cell is not wall
      return simYpos;
    } else {
      for (let curSimYpos = simYpos; curSimYpos < sim_res_y; curSimYpos++) { // find first cell above that is not wall
        if (wallTextureValues[curSimYpos * 4 + 1] > 0) {                     // surface reached
          return curSimYpos;
        }
      }
    }
    return null;
  }

  // Height of the terrain surface in one column, as a cell index, or -1 when
  // the column is empty air all the way down. Wall cells have DISTANCE == 0;
  // the surface is the highest one.
  var terrainColumnValues = new Int8Array(0);
  function findTerrainSurfaceCell(simXpos)
  {
    if (terrainColumnValues.length != 4 * sim_res_y)
      terrainColumnValues = new Int8Array(4 * sim_res_y);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
    gl.readBuffer(gl.COLOR_ATTACHMENT2); // wall texture
    gl.readPixels(simXpos, 0, 1, sim_res_y, gl.RGBA_INTEGER, gl.BYTE, terrainColumnValues);
    for (let simYpos = sim_res_y - 1; simYpos >= 0; simYpos--) {
      if (terrainColumnValues[simYpos * 4 + 1] == 0) // DISTANCE == 0 -> solid wall
        return simYpos;
    }
    return -1;
  }

  // Non-blocking terrain-column read for placement clicks. A synchronous readPixels waits for
  // every GPU command queued so far, so a click on the ground stalled the page for the whole
  // frame's GPU work. The read is fenced instead, and onRead(surfaceCell, column) runs when it
  // lands (a frame or two later; a timer keeps it moving while the simulation is paused).
  const pendingTerrainColumnReads = [];
  let terrainColumnPollScheduled = false;
  function topSolidCell(column)
  {
    for (let simYpos = sim_res_y - 1; simYpos >= 0; simYpos--) {
      if (column[simYpos * 4 + 1] == 0) // DISTANCE == 0 -> solid wall
        return simYpos;
    }
    return -1;
  }
  function requestTerrainColumn(cellX, onRead)
  {
    if (!gl.fenceSync || !gl.getBufferSubData || !gl.PIXEL_PACK_BUFFER) {
      const surfaceCell = findTerrainSurfaceCell(cellX);
      onRead(surfaceCell, terrainColumnValues);
      return;
    }
    const bytes = 4 * sim_res_y;
    const prevFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
    gl.readBuffer(gl.COLOR_ATTACHMENT2); // wall texture
    gl.readPixels(cellX, 0, 1, sim_res_y, gl.RGBA_INTEGER, gl.BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    // A fence only completes once its commands have been submitted to the GPU; flush so the
    // read is submitted even when no frame is drawing (the simulation is paused).
    gl.flush();
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFramebuffer);
    pendingTerrainColumnReads.push({ pbo, sync, bytes, onRead });
    scheduleTerrainColumnPoll(0);
  }
  // One timer at a time. The frame loop also polls while reads are pending, and the poll used to
  // re-arm its own timer each time it ran, so every frame added another chain (about 21,000 polls
  // a second in the live app). The flood starved the reads, so placements never reached their callbacks.
  function scheduleTerrainColumnPoll(delayMs)
  {
    if (terrainColumnPollScheduled)
      return;
    terrainColumnPollScheduled = true;
    setTimeout(() => {
      terrainColumnPollScheduled = false;
      pollTerrainColumnReads();
    }, delayMs);
  }
  function resetTerrainColumnReadbacks()
  {
    for (const read of pendingTerrainColumnReads) {
      if (read.sync) gl.deleteSync(read.sync);
      if (read.pbo) gl.deleteBuffer(read.pbo);
    }
    pendingTerrainColumnReads.length = 0;
  }
  function pollTerrainColumnReads()
  {
    while (pendingTerrainColumnReads.length) {
      const read = pendingTerrainColumnReads[0];
      if (gl.getSyncParameter(read.sync, gl.SYNC_STATUS) !== gl.SIGNALED)
        break;
      pendingTerrainColumnReads.shift();
      const column = new Int8Array(read.bytes);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, read.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, column);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(read.pbo);
      gl.deleteSync(read.sync);
      read.onRead(topSolidCell(column), column);
    }
    if (pendingTerrainColumnReads.length)
      scheduleTerrainColumnPoll(8);
  }

  // Plant a lightning rod where the user clicked. Returns true when a rod was
  // placed; clicking the open sky (or a column without ground) does nothing,
  // because a mast standing in mid-air looks wrong.
  // Lightning generator: a rod that pulls a single return stroke out of a
  // nearby cloud and down into its own dome. The rod does not wait for a
  // storm to decide on it — once a cloud climbs into reach above the tip, the
  // generator fires on demand (with a cooldown), and the channel runs from
  // the cloud down to the tip. Placed with the Lightning Generator tool.
  const LIGHTNING_GENERATOR_CLOUD_THRESHOLD = 0.30;
  const LIGHTNING_GENERATOR_REACH_M = 1200;
  const LIGHTNING_GENERATOR_COOLDOWN_ITERATIONS = 90;  // ~26 simulation-seconds between discharges
  const LIGHTNING_GENERATOR_SWEEP_CELLS = 6;           // horizontal search half-width, in cells
  let lightningGeneratorColumnValues = new Float32Array(0);
  const generatorRodReadback = { pbo : null, byteCapacity : 0, sync : null, pending : null, syncCapable : true };

  function resetGeneratorRodReadback()
  {
    if (generatorRodReadback.sync) gl.deleteSync(generatorRodReadback.sync);
    if (generatorRodReadback.pbo) gl.deleteBuffer(generatorRodReadback.pbo);
    generatorRodReadback.sync = null;
    generatorRodReadback.pbo = null;
    generatorRodReadback.byteCapacity = 0;
    generatorRodReadback.pending = null;
  }

  function evaluateGeneratorRodCloudHit(rod, x0, tipCell, tipY, w, h, values)
  {
    for (let row = 0; row < h; row++) { // nearest cloud wins: the channel reaches no higher than the deck above
      let bestCloud = LIGHTNING_GENERATOR_CLOUD_THRESHOLD;
      let bestCol = -1;
      for (let col = 0; col < w; col++) {
        const cloud = values[(row * w + col) * 4 + 1];
        if (cloud > bestCloud) {
          bestCloud = cloud;
          bestCol = col;
        }
      }
      if (bestCol >= 0) {
        const sourceX = mod((x0 + bestCol + 0.5) / sim_res_x, 1.0);
        const sourceY = (tipCell + 1 + row + 0.5) / sim_res_y;
        return { sourceX : sourceX, sourceY : sourceY, tipY : tipY };
      }
    }
    return null;
  }

  function pollGeneratorRodReadback()
  {
    if (!generatorRodReadback.sync)
      return;
    const status = gl.clientWaitSync(generatorRodReadback.sync, 0, 0);
    if (status === gl.WAIT_FAILED) {
      resetGeneratorRodReadback();
      generatorRodReadback.syncCapable = false;
      return;
    }
    if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
      return;
    gl.deleteSync(generatorRodReadback.sync);
    generatorRodReadback.sync = null;
    const pending = generatorRodReadback.pending;
    generatorRodReadback.pending = null;
    if (!pending || pending.generation !== lightningReadbackGeneration ||
        pendingArtificialLightning.length > 0 || !lightningRods.includes(pending.rod))
      return;
    const view = lightningGeneratorColumnValues.subarray(0, pending.count);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, generatorRodReadback.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, view);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const hit = evaluateGeneratorRodCloudHit(pending.rod, pending.x0, pending.tipCell, pending.tipY, pending.w, pending.h, view);
    if (!hit)
      return;
    pendingArtificialLightning.push({
      x : mod(pending.rod.x, 1.0),
      y : hit.sourceY,
      tipY : hit.tipY,
      variant : 'lightning_generator',
      cloudSource : { x : hit.sourceX }
    });
    pending.rod.lastGeneratorIteration = iterNum;
    artificialLightningStatus.status = 'Generator discharge queued';
  }

  function findCloudOverGeneratorRod(rod)
  {
    const cellHeightM = guiControls.simHeight / sim_res_y;
    const cellX = clamp(Math.floor(clamp(rod.x, 0, 0.999999) * sim_res_x), 0, sim_res_x - 1);
    const rodWorldHeightCells = clamp(720.0 / cellHeightM, 8.0, 70.0);
    const tipCell = clamp(Math.floor(rod.y * sim_res_y + rodWorldHeightCells), 1, sim_res_y - 2);
    const tipY = (tipCell + 0.5) / sim_res_y;
    const reachCells = Math.min(Math.floor(LIGHTNING_GENERATOR_REACH_M / cellHeightM), sim_res_y - 1 - tipCell);
    if (reachCells < 2)
      return null;
    const sweep = LIGHTNING_GENERATOR_SWEEP_CELLS;
    const x0 = clamp(cellX - sweep, 0, sim_res_x - 1);
    const x1 = clamp(cellX + sweep, 0, sim_res_x - 1);
    const w = x1 - x0 + 1;
    const h = reachCells;
    const count = w * h * 4;
    if (lightningGeneratorColumnValues.length < count)
      lightningGeneratorColumnValues = new Float32Array(count);
    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    if (generatorRodReadback.syncCapable) {
      if (generatorRodReadback.sync)
        return null;
      const byteLength = count * 4;
      if (!generatorRodReadback.pbo || generatorRodReadback.byteCapacity < byteLength) {
        if (!generatorRodReadback.pbo)
          generatorRodReadback.pbo = gl.createBuffer();
        if (!generatorRodReadback.pbo) {
          generatorRodReadback.syncCapable = false;
        } else {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, generatorRodReadback.pbo);
          gl.bufferData(gl.PIXEL_PACK_BUFFER, byteLength, gl.STREAM_READ);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          generatorRodReadback.byteCapacity = byteLength;
        }
      }
      if (generatorRodReadback.syncCapable && generatorRodReadback.pbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
        gl.readBuffer(gl.COLOR_ATTACHMENT1);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, generatorRodReadback.pbo);
        gl.readPixels(x0, tipCell + 1, w, h, gl.RGBA, gl.FLOAT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
        if (sync) {
          generatorRodReadback.sync = sync;
          generatorRodReadback.pending = { rod, x0, tipCell, tipY, w, h, count, generation : lightningReadbackGeneration };
          return null;
        }
        resetGeneratorRodReadback();
        generatorRodReadback.syncCapable = false;
      }
    }
    const syncView = lightningGeneratorColumnValues.subarray(0, count);
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
      gl.readBuffer(gl.COLOR_ATTACHMENT1); // water texture
      gl.readPixels(x0, tipCell + 1, w, h, gl.RGBA, gl.FLOAT, syncView);
    } catch (error) {
      console.warn('Lightning generator could not read the cloud field.', error);
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
      return null;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    return evaluateGeneratorRodCloudHit(rod, x0, tipCell, tipY, w, h, syncView);
  }

  let generatorRodScanIndex = 0;

  function tryLightningGeneratorStrike()
  {
    pollGeneratorRodReadback();
    if (pendingArtificialLightning.length > 0 || generatorRodReadback.sync || lightningRods.length === 0)
      return; // the queue is busy with a user click or a pending discharge
    for (let offset = 0; offset < lightningRods.length; offset++) {
      const idx = (generatorRodScanIndex + offset) % lightningRods.length;
      const rod = lightningRods[idx];
      if (!rod.isGenerator)
        continue;
      const lastFire = rod.lastGeneratorIteration === undefined ? -Infinity : rod.lastGeneratorIteration;
      if (iterNum - lastFire < LIGHTNING_GENERATOR_COOLDOWN_ITERATIONS)
        continue;
      generatorRodScanIndex = (idx + 1) % lightningRods.length;
      const hit = findCloudOverGeneratorRod(rod);
      if (generatorRodReadback.sync)
        return; // fenced async read enqueued; pollGeneratorRodReadback() harvests it
      if (!hit)
        continue;
      pendingArtificialLightning.push({
        x : mod(rod.x, 1.0),
        y : hit.sourceY,
        tipY : hit.tipY,
        variant : 'lightning_generator',
        cloudSource : { x : hit.sourceX }
      });
      rod.lastGeneratorIteration = iterNum;
      artificialLightningStatus.status = 'Generator discharge queued';
      return; // one discharge per frame
    }
  }

  function tryPlaceLightningRod(simXpos, simYpos, isSuper = false, isGenerator = false, isVapor = false)
  {
    if (!Number.isFinite(simXpos) || !Number.isFinite(simYpos))
      return false;
    const cellX = clamp(Math.floor(clamp(simXpos, 0, 0.999999) * sim_res_x), 0, sim_res_x - 1);
    const cellY = clamp(Math.floor(clamp(simYpos, 0, 0.999999) * sim_res_y), 0, sim_res_y - 1);
    // The ground is read without waiting for the GPU; the mast is planted when the read lands.
    requestTerrainColumn(cellX, (surfaceCell) => {
      if (surfaceCell < 0)
        return; // nothing solid in this column

      const maxAirCells = Math.max(3, Math.round(sim_res_y * 0.03)); // ~360 m above the ground
      if (cellY > surfaceCell + maxAirCells)
        return; // clicked the sky instead of the terrain

      const rodX = mod((cellX + 0.5) / sim_res_x, 1.0);
      if (lightningRods.some(rod => (guiControls.wrapHorizontally ? Math.abs(mod(rod.x - rodX + 0.5, 1.0) - 0.5) : Math.abs(rod.x - rodX)) * sim_res_x < 2))
        return; // a mast already stands here
      lightningRods.push({ x : rodX, y : (surfaceCell + 1) / sim_res_y, isSuper : isSuper, isGenerator : isGenerator, isVapor : isVapor });
      lightningRodsVersion++;
      updateLightningRodStatus();
    });
    return true; // accepted; the mast appears once the ground read lands
  }

  // Remove the mast nearest the cursor. The rod tools pick ordinary/super/generator
  // masts; the Vapor Generator tool picks only vapor generators.
  function tryRemoveNearestLightningRod(simXpos, simYpos, vaporOnly = false)
  {
    if (!Number.isFinite(simXpos) || !Number.isFinite(simYpos) || lightningRods.length === 0)
      return false;
    const wrappedX = guiControls.wrapHorizontally ? mod(simXpos, 1.0) : clamp(simXpos, 0.0, 1.0);
    const maxHorizDist = Math.max(12.0 / sim_res_x, 0.015);
    const rodWorldHeight = clamp(720.0 / cellHeight, 8.0, 70.0) / sim_res_y;
    let bestIdx = -1;
    let bestDx = Infinity;
    for (let i = 0; i < lightningRods.length; i++) {
      const rod = lightningRods[i];
      if (vaporOnly ? !rod.isVapor : !!rod.isVapor)
        continue;
      const dx = guiControls.wrapHorizontally ? Math.abs(mod(wrappedX - rod.x + 0.5, 1.0) - 0.5) : Math.abs(wrappedX - rod.x);
      if (dx > maxHorizDist)
        continue;
      if (simYpos < rod.y - 0.03 || simYpos > rod.y + rodWorldHeight * (rod.isSuper ? 1.8 : 1.0) + 0.05)
        continue;
      if (dx < bestDx) {
        bestDx = dx;
        bestIdx = i;
      }
    }
    if (bestIdx < 0)
      return false;
    lightningRods.splice(bestIdx, 1);
    lightningRodsVersion++;
    updateLightningRodStatus();
    return true;
  }

  const isVaporTool = () => guiControls.tool == 'TOOL_VAPOR_GENERATOR';
  function placeLightningRodAtClientPoint(clientX, clientY)
  {
    const rect = canvas.getBoundingClientRect();
    return tryPlaceLightningRod(screenToSimX(clientX - rect.left), screenToSimY(clientY - rect.top),
                                guiControls.tool == 'TOOL_SUPER_LIGHTNING_ROD',
                                guiControls.tool == 'TOOL_LIGHTNING_GENERATOR',
                                isVaporTool());
  }

  function removeLightningRodAtClientPoint(clientX, clientY)
  {
    const rect = canvas.getBoundingClientRect();
    return tryRemoveNearestLightningRod(screenToSimX(clientX - rect.left), screenToSimY(clientY - rect.top),
                                        isVaporTool());
  }

  // ---- Tornadoes: storm-driven vortices with Rankine-vortex physics ----------
  // A tornado here is a vertical column rooted at the terrain under its axis and
  // capped at the cloud base of the storm feeding it. The circulation the sim
  // imposes is a Rankine vortex (solid-body core, 1/r skirt) sustained by
  // cyclostrophic balance — the radial pressure deficit integral of v²/r —
  // expressed in this cross-section as boundary-layer inflow converging on the
  // axis, a core updraft that grows with height (vortex stretching, the
  // mechanism that actually tightens and intensifies a real tornado) and debris
  // lofted off the ground. Tracked on the CPU (like lightning) so the intensity
  // can respond to the parent storm: feed it cloud water and it spins up; cut it
  // off and it spins down and rope outs.
  // EF rating from the peak wind a funnel has put on trees, buildings, lightning
  // rods, or generators (mph), on the Fujita bands. The rating is what the
  // funnel actually did, not how strong its circulation is.
  function tornadoEfLabel(mph)
  {
    if (!(mph >= 86)) return 'EF0';
    if (mph < 111) return 'EF1';
    if (mph < 136) return 'EF2';
    if (mph < 166) return 'EF3';
    if (mph < 200) return 'EF4';
    return 'EF5';
  }

  function updateTornadoStatus()
  {
    if (tornadoes.length === 0)
      tornadoStatus.placed = lastTornadoScanNote || '0';
    else {
      const strongest = Math.max.apply(Math, tornadoes.map(t => t.damageMph ?? 0));
      const waterspouts = tornadoes.filter(t => t.isWaterspout).length;
      tornadoStatus.placed = tornadoes.length + ' × ' + tornadoEfLabel(strongest) + (waterspouts ? ' (' + waterspouts + ' waterspout' + (waterspouts === 1 ? '' : 's') + ')' : '');
    }
  }

  // Root a funnel at the column under the click (tool path) or at the column a
  // formation scan elected (genesis path). The column top starts as a default
  // and is re-pinned to the actual cloud base at every formation scan.
  function spawnTornado(xTexCoord, initialStrength, knownSurfaceCell, knownSurfaceType)
  {
    const cellX = clamp(Math.floor(clamp(xTexCoord, 0, 0.999999) * sim_res_x), 0, sim_res_x - 1);
    const surfaceCell = knownSurfaceCell === undefined ? findTerrainSurfaceCell(cellX) : knownSurfaceCell;
    if (surfaceCell < 0)
      return null; // no ground to root the funnel
    const surfaceType = knownSurfaceType === undefined ? terrainColumnValues[surfaceCell * 4] : knownSurfaceType;
    const maxColumnCells = sim_res_y - 2 - surfaceCell;
    if (maxColumnCells < 8)
      return null; // terrain too tall for a funnel
    const columnCells = Math.min(28, maxColumnCells);
    // Every funnel gets a lifespan up front: it spins up, holds while its
    // parent storm feeds it, and ropes out once its own life is nearly spent —
    // even a feeding storm cannot keep a tornado going forever.
    const lifespanRoll = 1.0 - TORNADO_LIFESPAN_SPREAD + Math.random() * (2 * TORNADO_LIFESPAN_SPREAD);
    // Decouple funnel morphology width from EF wind intensity: narrow funnels
    // can achieve violent winds, while larger wedges typically carry slower
    // winds across a broad core — with an occasional violent wedge even faster.
    const funnelSize = 0.10 + Math.random() * 0.90;
    let windScale;
    if (funnelSize < 0.38) {
      windScale = Math.random() < 0.65
        ? (0.78 + Math.random() * 0.22)       // 0.78 .. 1.00 (small funnels frequently hit EF3-EF5)
        : (0.48 + Math.random() * 0.30);      // 0.48 .. 0.78
    } else if (funnelSize < 0.70) {
      windScale = 0.42 + Math.random() * 0.50; // 0.42 .. 0.92 (medium range)
    } else {
      windScale = Math.random() < 0.20
        ? (1.02 + Math.random() * 0.23)       // 1.02 .. 1.25 (occasional violent wedge even faster)
        : (0.28 + Math.random() * 0.30);      // 0.28 .. 0.58 (most large wedges have slower winds)
    }
    const lifespanVortFactor = clamp(guiControls.vorticity / TORNADO_VORTICITY_REFERENCE, 0.0, 4.0);
    const lifespanVortScale = lifespanVortFactor <= 1.0
      ? 0.75 + 0.25 * lifespanVortFactor
      : 1.0 + 0.45 * ((lifespanVortFactor - 1.0) / 3.0);
    const tornado = {
      id: ++tornadoIdCounter,
      x: mod((cellX + 0.5) / sim_res_x, 1.0),
      baseY: (surfaceCell + 1) / sim_res_y,
      topY: (surfaceCell + 1 + columnCells) / sim_res_y,
      strength: initialStrength,
      funnelSize,
      baseFunnelSize: funnelSize,
      windScale,
      isWaterspout: surfaceType === 2 || surfaceType === 7,
      originWasLand: !(surfaceType === 2 || surfaceType === 7),
      landfallDissipating: false,
      waterIterations: 0,
      lastUpdateIteration: iterNum,
      surfaceCellX: cellX,
      surfaceCheckIter: iterNum,
      windRequestTime: -Infinity,
      maxAge: Math.round(TORNADO_BASE_LIFESPAN * lifespanRoll * lifespanVortScale),
      age: 0,
      fed: 0.35,
      wind: 0.0,
      windIter: -1000,
      damageMph: 0,      // peak surface wind that reached trees/buildings/rods (mph)
    };
    tornadoes.push(tornado);
    updateTornadoStatus();
    return tornado;
  }

  function resetTornadoScanPool()
  {
    if (!tornadoScanPool) return;
    for (const pbo of Object.values(tornadoScanPool.pbos)) {
      if (pbo) gl.deleteBuffer(pbo);
    }
    tornadoScanPool = null;
  }

  function acquireTornadoScanPool(w, h)
  {
    if (tornadoScanPool && tornadoScanPool.w === w && tornadoScanPool.h === h)
      return tornadoScanPool;
    resetTornadoScanPool();
    const water = new Float32Array(w * h * 4);
    const base = new Float32Array(w * h * 4);
    const wall = new Int8Array(w * h * 4);
    const curl = new Float32Array(w * h);
    const pbos = {};
    const specs = [
      ['water', water.byteLength],
      ['base', base.byteLength],
      ['wall', wall.byteLength],
      ['curl', curl.byteLength]
    ];
    for (const [name, byteLength] of specs) {
      const pbo = gl.createBuffer();
      if (!pbo) {
        for (const created of Object.values(pbos))
          gl.deleteBuffer(created);
        return null;
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, byteLength, gl.STREAM_READ);
      pbos[name] = pbo;
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    tornadoScanPool = { w, h, water, base, wall, curl, pbos };
    return tornadoScanPool;
  }

  // The formation scan reads the active lower troposphere once (cloud, wind,
  // curl, terrain) using persistent pack buffers behind one fence, cropped to
  // the highest observed surface + lookahead when known.
  function requestTornadoScan(targetReadback = tornadoScanReadback)
  {
    const w = sim_res_x, h = sim_res_y;
    const scanRows = tornadoMaxSurfaceRow >= 0
      ? Math.min(h, tornadoMaxSurfaceRow + TORNADO_SCAN_LOOKAHEAD + 2)
      : h;
    const pool = acquireTornadoScanPool(w, h);
    if (!pool) {
      targetReadback.syncCapable = false;
      return false;
    }
    const water = scanRows === h ? pool.water : pool.water.subarray(0, w * scanRows * 4);
    const base = scanRows === h ? pool.base : pool.base.subarray(0, w * scanRows * 4);
    const wall = scanRows === h ? pool.wall : pool.wall.subarray(0, w * scanRows * 4);
    const curl = scanRows === h ? pool.curl : pool.curl.subarray(0, w * scanRows);
    const batch = { water, base, wall, curl, scanRows, packs : [] };
    const enqueueRead = (array, pbo, framebuffer, attachment, format, type, name) => {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.readBuffer(attachment);
      gl.readPixels(0, 0, w, scanRows, format, type, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      batch.packs.push({ array, pbo, name, reusable : true });
      return true;
    };
    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    let ok = true;
    ok = enqueueRead(water, pool.pbos.water, frameBuff_1, gl.COLOR_ATTACHMENT1, gl.RGBA, gl.FLOAT, 'water') && ok;
    ok = enqueueRead(base, pool.pbos.base, frameBuff_1, gl.COLOR_ATTACHMENT0, gl.RGBA, gl.FLOAT, 'base') && ok;
    ok = enqueueRead(wall, pool.pbos.wall, frameBuff_1, gl.COLOR_ATTACHMENT2, gl.RGBA_INTEGER, gl.BYTE, 'wall') && ok;
    ok = enqueueRead(curl, pool.pbos.curl, curlFrameBuff, gl.COLOR_ATTACHMENT0, gl.RED, gl.FLOAT, 'curl') && ok;
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    if (!ok || !batch.packs.length) {
      abortTornadoScanBatch(batch, targetReadback);
      return false;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      abortTornadoScanBatch(batch, targetReadback);
      return false;
    }
    batch.sync = sync;
    targetReadback.batch = batch;
    return true;
  }

  function abortTornadoScanBatch(batch, targetReadback = tornadoScanReadback)
  {
    for (const pack of batch.packs) {
      if (!pack.reusable)
        gl.deleteBuffer(pack.pbo);
    }
    resetTornadoScanPool();
    targetReadback.syncCapable = false; // one failure is enough: scan synchronously from now on
    return false;
  }

  // Synchronous fallback sampling, used only when pack buffers or fences
  // cannot be allocated. Returns null on failure.
  function readTornadoScanSync()
  {
    const w = sim_res_x, h = sim_res_y;
    const scanRows = tornadoMaxSurfaceRow >= 0
      ? Math.min(h, tornadoMaxSurfaceRow + TORNADO_SCAN_LOOKAHEAD + 2)
      : h;
    const water = new Float32Array(w * scanRows * 4);
    const base = new Float32Array(w * scanRows * 4);
    const wall = new Int8Array(w * scanRows * 4);
    const curl = new Float32Array(w * scanRows);
    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
      gl.readBuffer(gl.COLOR_ATTACHMENT1); // water: cloud water in .g
      gl.readPixels(0, 0, w, scanRows, gl.RGBA, gl.FLOAT, water);
      gl.readBuffer(gl.COLOR_ATTACHMENT0); // base: horizontal wind in .r, vertical in .g
      gl.readPixels(0, 0, w, scanRows, gl.RGBA, gl.FLOAT, base);
      gl.readBuffer(gl.COLOR_ATTACHMENT2); // wall: DISTANCE == 0 -> solid
      gl.readPixels(0, 0, w, scanRows, gl.RGBA_INTEGER, gl.BYTE, wall);
      gl.bindFramebuffer(gl.FRAMEBUFFER, curlFrameBuff);
      gl.readBuffer(gl.COLOR_ATTACHMENT0); // curl: out-of-plane vorticity in .r
      gl.readPixels(0, 0, w, scanRows, gl.RED, gl.FLOAT, curl);
    } catch (error) {
      console.warn('Tornado scan could not read the fields.', error);
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
      return null;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    return { water, base, wall, curl, scanRows };
  }

  // The CPU half of the scan, on data that is already on the CPU. Pure: no
  // GL state is touched, so it can run whenever the numbers arrive.
  function analyzeTornadoScan(water, base, wall, curl, scanRows)
  {
    const w = sim_res_x, h = Math.min(sim_res_y, scanRows || sim_res_y);
    const columns = [];
    const stormCols = [];
    const microburstCandidates = [];
    let maxSurface = -1;
    for (let x = 0; x < w; x++) {
      let surface = -1;
      for (let y = h - 1; y >= 0; y--) { // sky down to the ground: first solid cell is the surface
        if (wall[(y * w + x) * 4 + 1] === 0) { surface = y; break; }
      }
      if (surface < 0) continue;
      if (surface > maxSurface) maxSurface = surface;
      // cloud base = lowest row above the surface holding real cloud water;
      // a funnel needs deep convection to feed on
      let cloudBase = -1, cloudTop = -1, cloudMax = 0, cloudCells = 0;
      let maxUpdraft = 0, minDowndraft = 0, downdraftRow = surface + 1, precipLoad = 0;
      const top = Math.min(h - 1, surface + TORNADO_SCAN_LOOKAHEAD);
      for (let y = surface + 1; y <= top; y++) {
        const wOff = (y * w + x) * 4;
        const cloud = water[wOff + 1];
        const vy = base[wOff + 1];
        const precip = water[wOff + 2];
        if (cloud > 0.30) { if (cloudBase < 0) cloudBase = y; cloudTop = y; cloudCells++; }
        if (cloud > cloudMax) cloudMax = cloud;
        if (vy > maxUpdraft) maxUpdraft = vy;
        if (vy < minDowndraft) { minDowndraft = vy; downdraftRow = y; }
        if (precip > precipLoad) precipLoad = precip;
      }
      let stormEntry = null;
      if (cloudBase >= 0 && cloudCells >= 5 && cloudMax >= 0.34) {
        stormEntry = {
          x, surface, cloudBase, cloudTop, cloudMax, cloudCells,
          maxUpdraft, minDowndraft, downdraftRow, precipLoad,
          shear : 0, rotation : 0, coherence : 0, isMicroburst : false,
        };
        stormCols.push(stormEntry);
      }
      if (minDowndraft <= -0.095 && downdraftRow <= Math.min(h - 1, surface + 32)) {
        const xL = (x - 3 + w) % w;
        const xR = (x + 3) % w;
        let divSum = 0, divRows = 0;
        for (let y = surface + 1; y <= Math.min(surface + 3, h - 1); y++) {
          divSum += base[(y * w + xR) * 4] - base[(y * w + xL) * 4];
          divRows++;
        }
        const outflowDiv = divSum / Math.max(divRows, 1);
        if (outflowDiv >= 0.05 || (minDowndraft <= -0.14 && precipLoad >= 0.04)) {
          const mbItem = {
            x,
            surface,
            cloudBaseRow : cloudBase >= 0 ? cloudBase : Math.min(h - 1, downdraftRow + 4),
            downdraftMs : Math.abs(minDowndraft) * cellHeight * 3.6,
            intensity : clamp((-minDowndraft - 0.08) * 6.0 + Math.max(0, outflowDiv) * 3.0, 0.1, 1.0),
          };
          microburstCandidates.push(mbItem);
          if (stormEntry) stormEntry.isMicroburst = true;
        }
      }
      if (cloudBase < 0 || cloudCells < 8 || cloudMax < 0.48) continue; // needs deep convection, not a passing fair-weather cumulus
      const surfaceWind = base[((surface + 1) * w + x) * 4];
      const shearTopWind = base[((Math.min(surface + 8, h - 1)) * w + x) * 4];
      const shear = Math.abs(shearTopWind - surfaceWind); // bulk shear over ~the lowest of the column
      // Rotation has to be coherent through the lowest ~400 m: a mesocyclone
      // keeps one sign, turbulence does not. The signed sum over the absolute
      // sum is 1 for a clean vortex and ~0 for noise; cancelling swirl can
      // never masquerade as rotation here.
      let absSum = 0, signedSum = 0;
      for (let y = surface + 1; y <= Math.min(surface + 10, h - 1); y++) {
        const c = curl[y * w + x];
        absSum += Math.abs(c);
        signedSum += c;
      }
      if (absSum <= 0) continue;
      const rotation = absSum / Math.min(10, h - 1 - surface);
      const coherence = Math.abs(signedSum) / absSum;
      if (stormEntry) {
        stormEntry.shear = shear;
        stormEntry.rotation = rotation;
        stormEntry.coherence = coherence;
      }
      // Vortex stretching: dW/dz > 0 in the lowest layer — the updraft
      // accelerating away from the surface is what tightens a pre-existing
      // vertical rotation into a funnel. Measured as the jump between the
      // lowest band and the band just above it, both averaged over two cells.
      const lowTop = Math.min(surface + 2, h - 1);
      const highBottom = Math.min(surface + 5, h - 1);
      const highTop = Math.min(surface + 8, h - 1);
      let wLow = 0, nLow = 0, wHigh = 0, nHigh = 0;
      for (let y = surface + 1; y <= lowTop; y++) { wLow += base[(y * w + x) * 4 + 1]; nLow++; }
      for (let y = highBottom; y <= highTop; y++) { wHigh += base[(y * w + x) * 4 + 1]; nHigh++; }
      const stretch = (wHigh / Math.max(nHigh, 1)) - (wLow / Math.max(nLow, 1));
      const feed = clamp((cloudCells - 4) / 10, 0, 1) * clamp(cloudMax / 0.8, 0, 1);
      columns.push({ x, surface, surfaceType: wall[(surface * w + x) * 4], cloudBase, shear, rotation, coherence, stretch, feed, score: shear * rotation });
    }
    if (maxSurface >= 0)
      tornadoMaxSurfaceRow = maxSurface;
    columns.sort((a, b) => b.score - a.score);

    // Group adjacent convective columns into distinct storm cell badges.
    const storms = [];
    for (const c of stormCols) {
      const prev = storms.length > 0 ? storms[storms.length - 1] : null;
      if (prev && c.x - prev.endX <= 6) {
        prev.endX = c.x;
        prev.sumX += c.x;
        prev.count++;
        prev.maxCloudCells = Math.max(prev.maxCloudCells, c.cloudCells);
        prev.maxCloudMax = Math.max(prev.maxCloudMax, c.cloudMax);
        prev.maxUpdraft = Math.max(prev.maxUpdraft, c.maxUpdraft);
        prev.minDowndraft = Math.min(prev.minDowndraft, c.minDowndraft);
        prev.maxPrecip = Math.max(prev.maxPrecip, c.precipLoad);
        prev.maxShear = Math.max(prev.maxShear, c.shear);
        prev.maxRotation = Math.max(prev.maxRotation, c.rotation);
        prev.maxCoherence = Math.max(prev.maxCoherence, c.coherence);
        prev.labelRow = Math.max(prev.labelRow, c.cloudTop);
        prev.hasMicroburst = prev.hasMicroburst || c.isMicroburst;
      } else {
        storms.push({
          startX : c.x, endX : c.x, sumX : c.x, count : 1,
          maxCloudCells : c.cloudCells, maxCloudMax : c.cloudMax,
          maxUpdraft : c.maxUpdraft, minDowndraft : c.minDowndraft,
          maxPrecip : c.precipLoad, maxShear : c.shear,
          maxRotation : c.rotation, maxCoherence : c.coherence,
          labelRow : c.cloudTop, hasMicroburst : c.isMicroburst,
        });
      }
    }
    const classifiedStorms = [];
    for (const s of storms) {
      if (s.count < 3 && s.maxUpdraft < 0.06 && !s.hasMicroburst)
        continue;
      const centerX = ((s.sumX / s.count) + 0.5) / w;
      const upMs = s.maxUpdraft * cellHeight * 3.6;
      const downMs = Math.abs(s.minDowndraft) * cellHeight * 3.6;
      let kind = 'TOWERING CUMULUS';
      let badgeClass = 'storm-label--cumulus';
      if (s.hasMicroburst && downMs >= 14) {
        kind = 'MICROBURST';
        badgeClass = 'storm-label--microburst';
      } else if (s.maxShear >= 0.045 && s.maxRotation >= 0.0014 && s.maxCoherence >= 0.32) {
        kind = 'SUPERCELL';
        badgeClass = 'storm-label--severe';
      } else if (s.maxCloudCells >= 12 || s.maxUpdraft >= 0.13 || s.maxPrecip >= 0.10) {
        kind = 'THUNDERSTORM';
        badgeClass = 'storm-label--storm';
      }
      classifiedStorms.push({
        x : centerX,
        labelRow : Math.min(h - 3, s.labelRow + 2),
        kind,
        badgeClass,
        upMs,
        downMs,
        widthCells : s.count,
      });
    }
    classifiedStorms.sort((a, b) => (b.upMs + b.downMs) - (a.upMs + a.downMs));

    const microbursts = [];
    for (const m of microburstCandidates) {
      const prev = microbursts.length > 0 ? microbursts[microbursts.length - 1] : null;
      if (prev && m.x - prev.endX <= 6) {
        prev.endX = m.x;
        if (m.intensity > prev.intensity) {
          prev.x = (m.x + 0.5) / w;
          prev.cloudBaseRow = m.cloudBaseRow;
          prev.downdraftMs = m.downdraftMs;
          prev.intensity = m.intensity;
        }
      } else {
        microbursts.push({
          endX : m.x,
          x : (m.x + 0.5) / w,
          cloudBaseRow : m.cloudBaseRow,
          downdraftMs : m.downdraftMs,
          intensity : m.intensity,
        });
      }
    }

    columns.storms = classifiedStorms;
    columns.microbursts = microbursts;
    return columns;
  }

  // Harvest an in-flight scan once its fence signaled, then judge the
  // columns. Called from the frame loop; never blocks.
  function pollTornadoScan()
  {
    const batch = tornadoScanReadback.batch;
    if (!batch)
      return;
    // A disabled scan has no consumers; release staging buffers without any
    // CPU downloads, including when disabled partway through a harvest.
    if (!guiControls.tornadoFormation) {
      for (const pack of batch.packs) {
        if (!pack.reusable)
          gl.deleteBuffer(pack.pbo);
      }
      gl.deleteSync(batch.sync);
      tornadoScanReadback.batch = null;
      lastTornadoScanNote = '';
      return;
    }
    const status = gl.clientWaitSync(batch.sync, 0, 0);
    if (status === gl.WAIT_FAILED) {
      for (const pack of batch.packs) {
        if (!pack.reusable)
          gl.deleteBuffer(pack.pbo);
      }
      if (typeof resetTornadoScanPool === 'function')
        resetTornadoScanPool();
      gl.deleteSync(batch.sync);
      tornadoScanReadback.batch = null;
      tornadoScanReadback.syncCapable = false;
      return;
    }
    if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
      return; // still in flight; the storm keeps its data one frame longer
    // One driver download per frame limits bursts; the snapshot remains the
    // same fenced iteration and no field is dropped. Even signalled buffer
    // downloads can stall on mobile drivers, so measure each field separately.
    const pack = batch.packs.shift();
    if (pack) {
      gpuProfiler.cpuBegin('tornado ' + pack.name + ' download');
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pack.array);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      if (!pack.reusable)
        gl.deleteBuffer(pack.pbo);
      gpuProfiler.cpuEnd('tornado ' + pack.name + ' download');
    }
    if (batch.packs.length) return;
    gl.deleteSync(batch.sync);
    tornadoScanReadback.batch = null;
    // The toggle can turn off while a scan is in flight; the data in it then
    // describes a world the user has opted out of. Ignore the result entirely
    // — no genesis, no feed refresh — exactly as if the scan never ran.
    if (!guiControls.tornadoFormation) {
      lastTornadoScanNote = '';
      return;
    }
    spawnTornadoFromColumns(analyzeTornadoScan(batch.water, batch.base, batch.wall, batch.curl, batch.scanRows), iterNum);
  }

  // Judge the columns (from either the fenced harvest or the synchronous
  // fallback) and spawn from the best one. Refreshes the parent-storm feed
  // of every active funnel from the same data. `iterNum` stamps the genesis
  // cooldown so consecutive scans cannot pump out a funnel each time.
  function spawnTornadoFromColumns(columns, iterNum)
  {
    updateStormLabelsFromScan(columns);
    // The vorticity slider scales how tornado-prone the world is:
    // at 0 no mesocyclone forms, at 0.005 (factory) bars are baseline,
    // and up to 0.020 (4x) formation bars & cooldown relax further while
    // tornadoes grow stronger, longer-lived, and wider with condensation.
    const vorticityGenesis = clamp(guiControls.vorticity / TORNADO_VORTICITY_REFERENCE, 0.0, 4.0);
    if (vorticityGenesis <= 0.05) {
      lastTornadoScanNote = 'Watching: vorticity is zero - no mesocyclones form';
      updateTornadoStatus();
      return;
    }
    // a bar well above ordinary rotating cumulus: both powerful rotation AND
    // wind shear, and a column deep enough to actually feed a funnel, are
    // required before a genesis is even considered. The bars are divided by
    // the vorticity factor so raising the slider lets weaker rotation qualify.
    const shearThreshold = 0.052 / vorticityGenesis;
    const rotationThreshold = 0.0019 / vorticityGenesis;
    for (const t of tornadoes) {
      const cellX = clamp(Math.floor(clamp(t.x, 0, 0.999999) * sim_res_x), 0, sim_res_x - 1);
      // the funnel rides the storm, not the exact column it was born over, so
      // the storm may sit a few cells off-axis and still count as feeding it
      const col = columns.find(c => Math.abs(c.x - cellX) <= 5);
      if (col) {
        t.fed = col.feed;
        // re-pin the funnel to the actual cloud base
        t.topY = (col.cloudBase + 0.5) / sim_res_y;
      } else {
        // storm drifted out of contact: the feed starves over a couple of
        // scans instead of slamming to zero in one frame of analysis
        t.fed = Math.max(0.0, (t.fed || 0.0) * 0.5 - 0.02);
      }
    }
    if (columns.length === 0) {
      lastTornadoScanNote = 'Watching: no deep convection';
      updateTornadoStatus();
      return;
    }
    if (tornadoes.length >= MAX_TORNADOES) {
      updateTornadoStatus();
      return;
    }
    if (Number.isFinite(iterNum) && iterNum - lastTornadoGenesisIteration < TORNADO_GENESIS_COOLDOWN / vorticityGenesis) {
      lastTornadoScanNote = 'Watching: genesis recovery period';
      updateTornadoStatus();
      return;
    }
    const best = columns[0];
    if (best.shear < shearThreshold || best.rotation < rotationThreshold) {
      lastTornadoScanNote = 'Watching: rotation ' + best.rotation.toFixed(4) + ', shear ' + best.shear.toFixed(3);
      updateTornadoStatus();
      return;
    }
    if (best.coherence < TORNADO_COHERENCE_MIN) {
      lastTornadoScanNote = 'Watching: rotation lacks a coherent mesocyclone (' + best.coherence.toFixed(2) + ')';
      updateTornadoStatus();
      return;
    }
    if (best.stretch < 0.002) {
      lastTornadoScanNote = 'Watching: low-level updraft is not stretching';
      updateTornadoStatus();
      return;
    }
    if (best.feed < 0.30) {
      lastTornadoScanNote = 'Watching: parent storm is too weak to feed a funnel';
      updateTornadoStatus();
      return;
    }
    const xTexCoord = mod((best.x + 0.5) / sim_res_x, 1.0);
    if (tornadoes.some(t => Math.abs(mod(t.x - xTexCoord + 0.5, 1.0) - 0.5) * sim_res_x < 8))
      return; // another funnel already owns this column
    const tornado = spawnTornado(xTexCoord, 0.18, best.surface, best.surfaceType);
    if (tornado) {
      tornado.fed = best.feed;
      tornado.topY = (best.cloudBase + 0.5) / sim_res_y;
      lastTornadoGenesisIteration = Number.isFinite(iterNum) ? iterNum : lastTornadoGenesisIteration;
      lastTornadoScanNote = 'Tornado genesis at x = ' + Math.round(xTexCoord * sim_res_x);
      console.log('Tornado genesis: shear', best.shear.toFixed(4), 'rotation', best.rotation.toFixed(5),
                  'coherence', best.coherence.toFixed(2), 'stretch', best.stretch.toFixed(5), 'column', best.x);
      updateTornadoStatus();
    }
  }

  function runTornadoScanNow(scanIter)
  {
    if (!guiControls.tornadoFormation) {
      lastTornadoScanNote = '';
      return;
    }
    if (tornadoScanReadback.batch)
      return; // a scan is already flying; pollTornadoScan() harvests it
    if (tornadoScanReadback.syncCapable && requestTornadoScan())
      return; // harvested on a later frame; the GPU never makes the CPU wait
    // Synchronous fallback for devices without pack buffers or fences.
    const fields = readTornadoScanSync();
    if (!fields)
      return;
    spawnTornadoFromColumns(analyzeTornadoScan(fields.water, fields.base, fields.wall, fields.curl, fields.scanRows), scanIter);
  }

  function pollStormLabelScan()
  {
    const batch = stormLabelScanReadback.batch;
    if (!batch)
      return;
    if (!guiControls.showStormLabels || guiControls.tornadoFormation) {
      for (const pack of batch.packs) {
        if (!pack.reusable) gl.deleteBuffer(pack.pbo);
      }
      gl.deleteSync(batch.sync);
      stormLabelScanReadback.batch = null;
      return;
    }
    const status = gl.clientWaitSync(batch.sync, 0, 0);
    if (status === gl.WAIT_FAILED) {
      for (const pack of batch.packs) {
        if (!pack.reusable) gl.deleteBuffer(pack.pbo);
      }
      if (typeof resetTornadoScanPool === 'function')
        resetTornadoScanPool();
      gl.deleteSync(batch.sync);
      stormLabelScanReadback.batch = null;
      stormLabelScanReadback.syncCapable = false;
      return;
    }
    if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
      return;
    const pack = batch.packs.shift();
    if (pack) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pack.array);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      if (!pack.reusable) gl.deleteBuffer(pack.pbo);
    }
    if (batch.packs.length) return;
    gl.deleteSync(batch.sync);
    stormLabelScanReadback.batch = null;
    updateStormLabelsFromScan(analyzeTornadoScan(batch.water, batch.base, batch.wall, batch.curl, batch.scanRows));
  }

  function dispatchStormLabelScan()
  {
    if (stormLabelScanReadback.batch || tornadoScanReadback.batch)
      return;
    if (stormLabelScanReadback.syncCapable && requestTornadoScan(stormLabelScanReadback))
      return;
    const fields = readTornadoScanSync();
    if (fields)
      updateStormLabelsFromScan(analyzeTornadoScan(fields.water, fields.base, fields.wall, fields.curl, fields.scanRows));
  }

  function runStormLabelScan(scanIter)
  {
    if (!guiControls.showStormLabels || guiControls.tornadoFormation)
      return;
    if (stormLabelScanReadback.batch || tornadoScanReadback.batch)
      return;
    if (tornadoGate) {
      const maxScanRow = tornadoMaxSurfaceRow >= 0
        ? Math.min(sim_res_y, tornadoMaxSurfaceRow + TORNADO_SCAN_LOOKAHEAD + 2)
        : sim_res_y;
      if (tornadoGate.request(waterTexture_1, sim_res_x, sim_res_y, maxScanRow, scanIter, lightningReadbackGeneration))
        return;
    }
    dispatchStormLabelScan();
  }

  function pollTornadoGate()
  {
    if (!tornadoGate)
      return;
    const gate = tornadoGate.poll(lightningReadbackGeneration);
    if (!gate || gate === 'pending' || gate === 'fallback')
      return;
    if (!guiControls.tornadoFormation) {
      lastTornadoScanNote = '';
      if (!guiControls.showStormLabels)
        return;
      if (!gate.found) {
        updateStormLabelsFromScan(null);
        return;
      }
      dispatchStormLabelScan();
      return;
    }
    if (!gate.found) {
      spawnTornadoFromColumns([], gate.iteration);
      return;
    }
    runTornadoScanNow(gate.iteration);
  }

  function tornadoFormationScan(iterNum)
  {
    if (!guiControls.tornadoFormation) {
      lastTornadoScanNote = '';
      return;
    }
    const vorticityGenesis = clamp(guiControls.vorticity / TORNADO_VORTICITY_REFERENCE, 0.0, 4.0);
    if (vorticityGenesis <= 0.05) {
      lastTornadoScanNote = 'Watching: vorticity is zero - no mesocyclones form';
      updateTornadoStatus();
      return;
    }
    if (tornadoScanReadback.batch)
      return; // a scan is already flying; pollTornadoScan() harvests it
    if (tornadoGate) {
      const maxScanRow = tornadoMaxSurfaceRow >= 0
        ? Math.min(sim_res_y, tornadoMaxSurfaceRow + TORNADO_SCAN_LOOKAHEAD + 2)
        : sim_res_y;
      if (tornadoGate.request(waterTexture_1, sim_res_x, sim_res_y, maxScanRow, iterNum, lightningReadbackGeneration))
        return; // pollTornadoGate() handles empty vs deep-convection skies next frame
    }
    runTornadoScanNow(iterNum);
  }

  // Raw velocity (cells per iteration) to mph at the current cell size.
  function tornadoMphPerRaw()
  {
    return msToMPH(cellHeight / (3600 * timePerIteration));
  }

  // ---- Tornado damage rating ----------------------------------------------
  // Every TORNADO_DAMAGE_INTERVAL iterations a 4x1 pass computes, for each
  // funnel, the strongest surface wind that reached trees, buildings, lightning
  // rods, or generators. The wind is tornadoSurfaceRaw, the same profile the
  // boundary pass uses to bend trees and break buildings. The result goes back
  // through a fenced PBO like the steering wind and never blocks the frame loop.
  // A funnel keeps the peak it has ever done (like an EF rating); it is not
  // lowered when the funnel weakens.
  const TORNADO_DAMAGE_INTERVAL = 6;
  let tornadoDamageTargets = null;   // { texture, framebuffer, pbo, array }
  let tornadoDamageBatch = null;     // { sync, tornadoes } while a pass is in flight
  let tornadoDamageLastIter = -Infinity;

  function ensureTornadoDamageTargets()
  {
    if (tornadoDamageTargets) return tornadoDamageTargets;
    const prevUnit = gl.getParameter(gl.ACTIVE_TEXTURE);
    const prevFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE15);
    // Read unit 15's own binding, not the binding of whichever unit was active on entry:
    // restoring that other texture onto unit 15 left the tornado damage pass's wall unit
    // holding a stale texture and drove the tornado vapour runaway.
    const prevTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, 1, 0, gl.RGBA, gl.FLOAT, null);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    const pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, 64, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, prevTexture);
    gl.activeTexture(prevUnit);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFramebuffer);
    if (!complete) {
      console.warn('Tornado damage target is not renderable; damage rating disabled.');
      return null;
    }
    tornadoDamageTargets = { texture, framebuffer, pbo, array : new Float32Array(16) };
    return tornadoDamageTargets;
  }

  function requestTornadoDamage(iterNum)
  {
    if (!tornadoDamageProgram || tornadoDamageBatch || tornadoes.length === 0)
      return false;
    if (iterNum - tornadoDamageLastIter < TORNADO_DAMAGE_INTERVAL)
      return false;
    const targets = ensureTornadoDamageTargets();
    if (!targets)
      return false;
    tornadoDamageLastIter = iterNum;
    const program = tornadoDamageProgram;
    const count = Math.min(tornadoes.length, 4);
    const prevFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM);
    const prevViewport = gl.getParameter(gl.VIEWPORT);
    const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const prevUnit = gl.getParameter(gl.ACTIVE_TEXTURE);
    gl.activeTexture(gl.TEXTURE15);
    const prevWallBinding = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, wallTexture_1); // latest wall state (wallFrameBuff)
    gl.activeTexture(gl.TEXTURE10);
    gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(gl.TEXTURE_2D, tornadoDataTexture);
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.framebuffer);
    gl.viewport(0, 0, 4, 1);
    gl.useProgram(program);
    uploadLightningRodUniforms(program);  // rodDataTex (unit 10) and rodCount
    uploadTornadoUniforms(program, 11);   // tornadoDataTex, tornadoCount, funnel sizes
    const loc = name => getUniformLoc(program, name);
    gl.uniform1i(loc('wallTex'), 15);
    gl.uniform2f(loc('resolution'), sim_res_x, sim_res_y);
    gl.uniform2f(loc('texelSize'), 1.0 / sim_res_x, 1.0 / sim_res_y);
    gl.uniform1f(loc('dryLapse'), dryLapse);
    gl.uniform1f(loc('vorticity'), guiControls.vorticity);
    gl.uniform1f(loc('mphPerRaw'), tornadoMphPerRaw());
    gl.uniform1i(loc('tornadoWrapHorizontally'), guiControls.wrapHorizontally ? 1 : 0);
    gl.bindVertexArray(fluidVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, targets.pbo);
    gl.readPixels(0, 0, 4, 1, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, prevWallBinding);
    gl.activeTexture(prevUnit);
    gl.bindVertexArray(prevVao);
    gl.useProgram(prevProgram);
    gl.viewport(...prevViewport);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFramebuffer);
    if (!sync) {
      // No fence: read now (rare; WebGL2 always provides fences).
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, targets.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, targets.array);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      applyTornadoDamage(tornadoes.slice(0, count), targets.array);
      return true;
    }
    tornadoDamageBatch = { sync, tornadoes : tornadoes.slice(0, count) };
    return true;
  }

  function applyTornadoDamage(list, values)
  {
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!tornadoes.includes(t))
        continue; // roped out while the pass was in flight
      const mph = Math.max(values[i * 4], values[i * 4 + 1], values[i * 4 + 2]);
      if (!Number.isFinite(mph))
        continue;
      if (mph > (t.damageMph ?? 0)) {
        t.damageMph = mph;
        changed = true;
      }
    }
    if (changed)
      updateTornadoStatus();
  }

  // Harvest a damage pass once its fence signals. Never blocks.
  function pollTornadoDamage()
  {
    const batch = tornadoDamageBatch;
    if (!batch || !tornadoDamageTargets)
      return;
    const status = gl.clientWaitSync(batch.sync, 0, 0);
    if (status === gl.WAIT_FAILED) {
      gl.deleteSync(batch.sync);
      tornadoDamageBatch = null;
      return;
    }
    if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
      return; // still in flight
    const targets = tornadoDamageTargets;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, targets.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, targets.array);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteSync(batch.sync);
    tornadoDamageBatch = null;
    applyTornadoDamage(batch.tornadoes, targets.array);
  }

  function resetTornadoSteerPool()
  {
    if (!tornadoSteerPool) return;
    for (const slot of tornadoSteerPool.slots) {
      if (slot.windPbo) gl.deleteBuffer(slot.windPbo);
      if (slot.wallPbo) gl.deleteBuffer(slot.wallPbo);
    }
    tornadoSteerPool = null;
  }

  function acquireTornadoSteerSlot(slotIdx, wallLength)
  {
    if (!tornadoSteerPool)
      tornadoSteerPool = { slots : [] };
    let slot = tornadoSteerPool.slots[slotIdx];
    if (!slot) {
      const windPbo = gl.createBuffer();
      if (!windPbo) return null;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, windPbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, 16, gl.STREAM_READ);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      slot = { windPbo, wind : new Float32Array(4), wallPbo : null, wall : null, wallLength : 0 };
      tornadoSteerPool.slots[slotIdx] = slot;
    }
    if (wallLength > 0 && (!slot.wallPbo || slot.wallLength !== wallLength)) {
      if (!slot.wallPbo)
        slot.wallPbo = gl.createBuffer();
      if (!slot.wallPbo) return null;
      slot.wall = new Int8Array(wallLength);
      slot.wallLength = wallLength;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.wallPbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, slot.wall.byteLength, gl.STREAM_READ);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    }
    return slot;
  }

  function applyTornadoSurfaceTransition(t, wasWaterspout)
  {
    if (wasWaterspout === t.isWaterspout)
      return;
    if (!t.isWaterspout && !t.originWasLand && t.strength < 0.72) {
      // Pure waterspouts lose warm water vapor flux when crossing onshore and
      // spin down over rough terrain; violent tornadic spouts stay active.
      t.landfallDissipating = true;
    } else {
      t.landfallDissipating = false;
    }
    updateTornadoStatus();
  }

  // Read the horizontal wind in the cell just under the parent cloud base —
  // the level a real funnel is steered by — in cells per iteration, plus the
  // wall column under the axis so the funnel can be re-rooted if the terrain
  // changed. Both go into persistent PIXEL_PACK_BUFFERs behind one fence;
  // pollTornadoSteering() applies them once the fence signals.
  function requestTornadoSteering(iterNum)
  {
    if (tornadoSteerReadback.batch)
      return false; // one steering batch in flight at a time
    const batch = { entries : [], packs : [] };
    // one entry per funnel that is due this iteration; at most MAX_TORNADOES
    const now = performance.now();
    const due = tornadoes.filter(t => {
      const elapsed = now - (t.windRequestTime ?? -Infinity);
      const cellX = clamp(Math.floor(mod(t.x, 1.0) * sim_res_x), 0, sim_res_x - 1);
      if (t.surfaceCellX !== cellX && elapsed >= 150)
        return true; // crossed into a new column: refresh surface quickly for shoreline transitions
      return (t.windIter === undefined || iterNum - t.windIter >= TORNADO_WIND_INTERVAL) &&
             elapsed >= TORNADO_WIND_MIN_MS;
    });
    if (due.length === 0)
      return false;
    const enqueueRead = (array, pbo, framebuffer, attachment, format, type, x, y, w, h) => {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.readBuffer(attachment);
      gl.readPixels(x, y, w, h, format, type, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      batch.packs.push({ array, pbo, reusable : true });
      return true;
    };
    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    let ok = true;
    for (let i = 0; i < due.length; i++) {
      const t = due[i];
      const tCellX = clamp(Math.floor(mod(t.x, 1.0) * sim_res_x), 0, sim_res_x - 1);
      const tSteerRow = clamp(Math.floor(t.topY * sim_res_y) - 1, 1, sim_res_y - 1);
      // The terrain column is expensive on tile GPUs; reuse it while stationary.
      const needsSurface = t.surfaceCellX !== tCellX || iterNum - t.surfaceCheckIter >= TORNADO_SURFACE_INTERVAL;
      const slot = acquireTornadoSteerSlot(i, needsSurface ? 4 * sim_res_y : 0);
      if (!slot) {
        ok = false;
        break;
      }
      const wind = slot.wind;
      const wall = needsSurface ? slot.wall : null;
      const entry = { tornado : t, cellX : tCellX, wind, wall };
      const windOk = enqueueRead(wind, slot.windPbo, frameBuff_1, gl.COLOR_ATTACHMENT0, gl.RGBA, gl.FLOAT, tCellX, tSteerRow, 1, 1);
      const wallOk = !wall || enqueueRead(wall, slot.wallPbo, frameBuff_1, gl.COLOR_ATTACHMENT2, gl.RGBA_INTEGER, gl.BYTE, tCellX, 0, 1, sim_res_y);
      if (!windOk || !wallOk) {
        ok = false;
        break;
      }
      t.windIter = iterNum; // do not re-request while this batch is in flight
      t.windRequestTime = now;
      batch.entries.push(entry);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    if (!ok || batch.entries.length === 0) {
      resetTornadoSteerPool();
      tornadoSteerReadback.syncCapable = false;
      return false;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      resetTornadoSteerPool();
      tornadoSteerReadback.syncCapable = false;
      return false;
    }
    batch.sync = sync;
    tornadoSteerReadback.batch = batch;
    return true;
  }

  // Harvest the steering batch once its fence signaled. Called from the frame
  // loop; never blocks. Funnels that no longer exist (roped out) are skipped.
  function pollTornadoSteering()
  {
    const batch = tornadoSteerReadback.batch;
    if (!batch)
      return;
    const status = gl.clientWaitSync(batch.sync, 0, 0);
    if (status === gl.WAIT_FAILED) {
      for (const pack of batch.packs) {
        if (!pack.reusable)
          gl.deleteBuffer(pack.pbo);
      }
      resetTornadoSteerPool();
      gl.deleteSync(batch.sync);
      tornadoSteerReadback.batch = null;
      tornadoSteerReadback.syncCapable = false;
      return;
    }
    if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
      return; // still in flight
    for (const pack of batch.packs) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pack.array);
      if (!pack.reusable)
        gl.deleteBuffer(pack.pbo);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteSync(batch.sync);
    tornadoSteerReadback.batch = null;
    const h = sim_res_y;
    for (const entry of batch.entries) {
      const t = entry.tornado;
      if (!tornadoes.includes(t))
        continue; // roped out before the fence signaled
      const wind = entry.wind[0];
      if (Number.isFinite(wind))
        t.wind = clamp(wind, -2.0, 2.0);
      if (!entry.wall) continue;
      let surface = -1;
      for (let y = h - 1; y >= 0; y--) {
        if (entry.wall[y * 4 + 1] === 0) { surface = y; break; }
      }
      if (surface < 0)
        continue;
      const wasWaterspout = t.isWaterspout;
      t.surfaceCellX = entry.cellX;
      t.surfaceCheckIter = iterNum;
      t.isWaterspout = entry.wall[surface * 4] === 2 || entry.wall[surface * 4] === 7;
      applyTornadoSurfaceTransition(t, wasWaterspout);
      const newBaseY = (surface + 1) / h;
      const delta = newBaseY - t.baseY;
      if (delta !== 0) {
        t.baseY = newBaseY;
        t.topY = clamp(t.topY + delta, t.baseY + 6 / h, 0.98);
      }
    }
  }

  // Synchronous steering-wind sample, used only by the fallback path on
  // devices without pack buffers or fences.
  function readTornadoSteeringWindSync(cellX, cellY)
  {
    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
      gl.readBuffer(gl.COLOR_ATTACHMENT0); // base texture: horizontal wind in .r
      const values = tornadoWindValues;
      gl.readPixels(cellX, cellY, 1, 1, gl.RGBA, gl.FLOAT, values);
      return values[0];
    } catch (error) {
      console.warn('Tornado steering wind could not be read.', error);
      return null;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    }
  }

  // Refresh the steering-level wind and re-root every due funnel. Uses the
  // fenced batch when available; otherwise the original synchronous reads.
  function refreshTornadoSteering(iterNum)
  {
    if (tornadoSteerReadback.syncCapable) {
      requestTornadoSteering(iterNum); // harvested by pollTornadoSteering()
      return;
    }
    for (const t of tornadoes) {
      if ((t.windIter !== undefined && iterNum - t.windIter < TORNADO_WIND_INTERVAL) ||
          performance.now() - (t.windRequestTime ?? -Infinity) < TORNADO_WIND_MIN_MS)
        continue;
      const steerRow = clamp(Math.floor(t.topY * sim_res_y) - 1, 1, sim_res_y - 1);
      const cellX = clamp(Math.floor(mod(t.x, 1.0) * sim_res_x), 0, sim_res_x - 1);
      const wind = readTornadoSteeringWindSync(cellX, steerRow);
      if (wind !== null && Number.isFinite(wind))
        t.wind = clamp(wind, -2.0, 2.0);
      let surfaceCell = -1;
      if (t.surfaceCellX !== cellX || iterNum - t.surfaceCheckIter >= TORNADO_SURFACE_INTERVAL) {
        const preSurfaceFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
        surfaceCell = findTerrainSurfaceCell(cellX);
        gl.bindFramebuffer(gl.FRAMEBUFFER, preSurfaceFramebuffer);
        if (surfaceCell >= 0) {
          const wasWaterspout = t.isWaterspout;
          t.isWaterspout = terrainColumnValues[surfaceCell * 4] === 2 || terrainColumnValues[surfaceCell * 4] === 7;
          t.surfaceCellX = cellX;
          t.surfaceCheckIter = iterNum;
          applyTornadoSurfaceTransition(t, wasWaterspout);
        }
      }
      if (surfaceCell >= 0) {
        const newBaseY = (surfaceCell + 1) / sim_res_y;
        const delta = newBaseY - t.baseY;
        if (delta !== 0) {
          t.baseY = newBaseY;
          t.topY = clamp(t.topY + delta, t.baseY + 6 / sim_res_y, 0.98);
        }
      }
      t.windIter = iterNum;
      t.windRequestTime = performance.now();
    }
  }

  // Per-iteration lifecycle: stretched by the parent storm, roped out when cut
  // off, and translated horizontally by the steering-level wind.
  function updateTornadoes(iterNum)
  {
    if (tornadoes.length === 0)
      return;
    // refresh the steering wind and re-root the column if the terrain under
    // the funnel has changed (it may drift across hills and valleys). Fenced,
    // so the frame loop never waits on the GPU.
    refreshTornadoSteering(iterNum);
    requestTornadoDamage(iterNum);
    for (const t of tornadoes) {
      const steps = Math.max(0, iterNum - (t.lastUpdateIteration ?? iterNum));
      t.lastUpdateIteration = iterNum;
      t.age += steps;
      if (t.isWaterspout) {
        t.waterIterations = (t.waterIterations || 0) + steps;
        t.landfallDissipating = false;
      }
      if (t.landfallDissipating)
        t.fed = Math.min(t.fed, 0.15);
      // Natural rope-out: over the last stretch of a funnel's rolled lifespan
      // its updraft strangles progressively, even under a feeding storm, so
      // every tornado dies the way real ones do instead of plateauing forever.
      const maxAge = t.maxAge || TORNADO_BASE_LIFESPAN;
      const lifeFrac = t.age / maxAge;
      const ropeOut = clamp((lifeFrac - 0.72) / 0.28, 0, 1); // 0 → 1 over the final 28% of life
      const vortScale = clamp(guiControls.vorticity / TORNADO_VORTICITY_REFERENCE, 0.0, 4.0);
      const vortStrengthBoost = vortScale <= 1.0
        ? 0.85 + 0.15 * vortScale
        : 1.0 + 0.45 * ((vortScale - 1.0) / 3.0);
      if (t.baseFunnelSize === undefined)
        t.baseFunnelSize = t.funnelSize ?? 0.5;
      // Condensation can widen a fed funnel, but the same rope-out that removes
      // its wind also narrows the visible funnel. Width, surface wind and the
      // damage pass therefore all see the same shrinking morphology slot.
      const condensationBoost = t.fed > 0.35
        ? clamp((t.fed - 0.35) / 0.65, 0.0, 1.0) * (0.14 + 0.22 * Math.max(vortScale - 1.0, 0.0) / 3.0)
        : 0.0;
      const targetFunnelSize = clamp((t.baseFunnelSize + condensationBoost) * (1.0 - 0.65 * ropeOut), 0.10, 1.0);
      const sizeRate = ropeOut > 0.0 ? 0.020 : 0.008;
      t.funnelSize += (targetFunnelSize - (t.funnelSize ?? t.baseFunnelSize)) * (1.0 - Math.pow(1.0 - sizeRate, steps));
      let target = t.fed > 0.30 ? clamp((0.25 + 0.75 * t.fed) * (t.windScale ?? 1.0) * vortStrengthBoost, 0.10, 1.0) : 0.0;
      target *= 1.0 - ropeOut;
      // angular-momentum stretching: spin-up is faster than spin-down, like the
      // real thing — a funnel can go from dust swirl to violent in minutes but
      // takes longer to rope out completely
      const rate = target > t.strength ? 0.016 : (ropeOut > 0 ? 0.014 : 0.009);
      t.strength += (target - t.strength) * (1.0 - Math.pow(1.0 - rate, steps));

      // drift with the steering wind: wrap at the world edges like the rest of the sim
      const step = (Number.isFinite(t.wind) ? t.wind : 0.0) * steps / sim_res_x;
      t.x = guiControls.wrapHorizontally ? mod(t.x + step, 1.0) : clamp(t.x + step, 0.0, 0.999999);
    }
    tornadoes = tornadoes.filter(t => {
      const maxAge = t.maxAge || TORNADO_BASE_LIFESPAN;
      const dissipated = t.age >= maxAge + TORNADO_DISSIPATION_TAIL;
      // Keep the existing grace period for a newly spawned weak funnel, but
      // never let a fed or otherwise persistent vortex outlive its rope-out.
      return !dissipated && (t.strength >= 0.02 || t.age < 60);
    });
    if (tornadoes.length > 0 && powerLines.length > 0) {
      let plChanged = false;
      for (const t of tornadoes) {
        if (t.strength < 0.28) continue; // EF1+ trips/buckles; EF2+ severs
        for (const p of powerLines) {
          if (p.state >= 2) continue;
          const dxPylon = (guiControls.wrapHorizontally
            ? Math.abs(mod(t.x - p.x1 + 0.5, 1.0) - 0.5)
            : Math.abs(t.x - p.x1)) * sim_res_x;
          let hit = dxPylon <= 9.0;
          if (!hit && p.y2 >= 0.0) {
            const dxEnd = (guiControls.wrapHorizontally
              ? Math.abs(mod(t.x - p.x2 + 0.5, 1.0) - 0.5)
              : Math.abs(t.x - p.x2)) * sim_res_x;
            if (dxEnd <= 9.0) {
              hit = true;
            } else {
              const spanDx = guiControls.wrapHorizontally ? (mod(p.x2 - p.x1 + 0.5, 1.0) - 0.5) : (p.x2 - p.x1);
              if (Math.abs(spanDx) > 1e-5) {
                const dxFromStart = guiControls.wrapHorizontally ? (mod(t.x - p.x1 + 0.5, 1.0) - 0.5) : (t.x - p.x1);
                const proj = clamp(dxFromStart / spanDx, 0.0, 1.0);
                const closestX = guiControls.wrapHorizontally ? mod(p.x1 + proj * spanDx, 1.0) : (p.x1 + proj * spanDx);
                const dxSpan = (guiControls.wrapHorizontally ? Math.abs(mod(t.x - closestX + 0.5, 1.0) - 0.5) : Math.abs(t.x - closestX)) * sim_res_x;
                if (dxSpan <= 8.0) hit = true;
              }
            }
          }
          if (hit) {
            const nextState = t.strength >= 0.48 ? 2 : Math.max(p.state, 1);
            if (nextState > p.state || p.arcGlow < 0.8) {
              p.state = nextState;
              p.arcGlow = 1.0;
              p.arcUntilIter = iterNum + 360;
              p.lastFaultBurstIter = iterNum;
              fireOrBuiltTransient = true;
              plChanged = true;
            }
          }
        }
      }
      if (plChanged) {
        powerLinesVersion++;
        updatePowerLineStatus();
      }
    }
    updateTornadoStatus();
  }

  // Surface cell under a client point, or null. Uses the event's own coordinates: the per-frame
  // mouse cache is not refreshed by a touch tap.
  function requestSurfaceCellAtClientPoint(clientX, clientY, onSpot)
  {
    const rect = canvas.getBoundingClientRect();
    const simX = screenToSimX(clientX - rect.left);
    const simY = screenToSimY(clientY - rect.top);
    if (!Number.isFinite(simX) || !Number.isFinite(simY))
      return false;
    const simXpos = clamp(Math.floor(clamp(simX, 0, 0.999999) * sim_res_x), 0, sim_res_x - 1);
    const simYcell = clamp(Math.floor(clamp(simY, 0, 0.999999) * sim_res_y), 0, sim_res_y - 1);
    requestTerrainColumn(simXpos, (surfaceCell, column) => {
      if (surfaceCell < 0)
        return;
      // Match the old surface lookup: preserve an air click above ground, or
      // move a click inside terrain to the first air cell above the surface.
      const y = column[simYcell * 4 + 1] > 0 ? simYcell : Math.min(surfaceCell + 1, sim_res_y - 1);
      onSpot({ x: simXpos, y });
    });
    return true;
  }

  function placeWeatherStationAtClientPoint(clientX, clientY)
  {
    return requestSurfaceCellAtClientPoint(clientX, clientY, (spot) => {
      weatherStations.push(new Weatherstation(spot.x, spot.y)); // add weather station
    });
  }

  function placeWeatherBalloonAtClientPoint(clientX, clientY)
  {
    return requestSurfaceCellAtClientPoint(clientX, clientY, (spot) => {
      const balloon = new WeatherBalloon(spot.x, spot.y);
      balloon.setHidden(!displayWeatherStations);
      weatherBalloons.push(balloon);
      // Avoid a synchronous one-pixel GPU read on the placement click; the next batched balloon snapshot supplies live data.
    });
  }

  function placeTornadoAtClientPoint(clientX, clientY)
  {
    const rect = canvas.getBoundingClientRect();
    const x = screenToSimX(clientX - rect.left);
    const y = screenToSimY(clientY - rect.top);
    if (!Number.isFinite(x) || !Number.isFinite(y))
      return false;
    const cellX = clamp(Math.floor(clamp(x, 0, 0.999999) * sim_res_x), 0, sim_res_x - 1);
    const cellY = clamp(Math.floor(clamp(y, 0, 0.999999) * sim_res_y), 0, sim_res_y - 1);
    // The ground under the click is read without waiting for the GPU; the funnel is rooted when the read lands.
    requestTerrainColumn(cellX, (surfaceCell, column) => {
      if (surfaceCell < 0)
        return; // no ground to root the funnel
      const maxAirCells = Math.max(3, Math.round(sim_res_y * 0.05)); // refuse clicks in the high sky
      if (cellY > surfaceCell + maxAirCells)
        return;
      if (tornadoes.length >= MAX_TORNADOES)
        return;
      if (tornadoes.some(t => Math.abs(mod(t.x - mod((cellX + 0.5) / sim_res_x, 1.0) + 0.5, 1.0) - 0.5) * sim_res_x < 4))
        return;
      spawnTornado(x, 0.35, surfaceCell, column[surfaceCell * 4]);
    });
    return true; // accepted; the funnel appears once the ground read lands
  }

  function removeTornadoAtClientPoint(clientX, clientY)
  {
    const rect = canvas.getBoundingClientRect();
    const simXpos = screenToSimX(clientX - rect.left);
    if (!Number.isFinite(simXpos) || tornadoes.length === 0)
      return false;
    const wrappedX = guiControls.wrapHorizontally ? mod(simXpos, 1.0) : clamp(simXpos, 0.0, 1.0);
    const maxHorizDist = Math.max(14.0 / sim_res_x, 0.02);
    let bestIdx = -1, bestDx = Infinity;
    for (let i = 0; i < tornadoes.length; i++) {
      const t = tornadoes[i];
      const dx = guiControls.wrapHorizontally ? Math.abs(mod(wrappedX - t.x + 0.5, 1.0) - 0.5) : Math.abs(wrappedX - t.x);
      if (dx <= maxHorizDist && dx < bestDx) { bestDx = dx; bestIdx = i; }
    }
    if (bestIdx < 0)
      return false;
    tornadoes.splice(bestIdx, 1);
    updateTornadoStatus();
    return true;
  }

  const isTornadoTool = () => guiControls.tool == 'TOOL_TORNADO';

  // ---- Persistent Derecho and microburst forcings -------------------------
  function severeWeatherDirection()
  {
    return guiControls.windPushDirection === 'left' ? -1.0 : 1.0;
  }

  function placeSevereWeatherAtClientPoint(clientX, clientY, kind)
  {
    const rect = canvas.getBoundingClientRect();
    const simX = screenToSimX(clientX - rect.left);
    const simY = screenToSimY(clientY - rect.top);
    if (!Number.isFinite(simX) || !Number.isFinite(simY) || simY < 0 || simY > 1 ||
        (!guiControls.wrapHorizontally && (simX < 0 || simX > 1)))
      return false;
    if (severeWeatherEvents.length >= MAX_SEVERE_WEATHER) {
      severeWeatherStatus.placed = 'Limit ' + MAX_SEVERE_WEATHER + ' — remove one first';
      return false;
    }
    const x = guiControls.wrapHorizontally ? mod(simX, 1.0) : clamp(simX, 0.0, 0.999999);
    const cellX = clamp(Math.floor(x * sim_res_x), 0, sim_res_x - 1);
    const requestedY = clamp(simY, 0.0, 0.999999);
    // Read the ground asynchronously just as the other placement tools do.
    // The event is committed only after the column is known, so a ground click
    // cannot root a downdraft underground.
    requestTerrainColumn(cellX, (surfaceCell) => {
      if (surfaceCell < 0 || severeWeatherEvents.length >= MAX_SEVERE_WEATHER)
        return;
      const bottomY = (surfaceCell + 1) / sim_res_y;
      let event;
      if (kind === 'derecho') {
        const minCenter = Math.min(bottomY + 0.14, 0.82);
        const centerY = clamp(Math.max(requestedY, minCenter), minCenter, 0.82);
        const radiusY = clamp(Math.min(centerY - bottomY, 0.96 - centerY), 0.06, 0.24);
        const topY = clamp(centerY + radiusY, bottomY + 0.08, 0.96);
        event = {
          id : ++severeWeatherIdCounter, kind, x, y : centerY,
          radiusX : clamp(guiControls.brushSize / sim_res_y * 2.0, 0.045, 0.16),
          radiusY, topY, bottomY,
          strengthRaw : msToRawVelocity(guiControls.derechoStrengthMph * 0.44704) * severeWeatherDirection(),
        };
      } else {
        const minTop = Math.min(bottomY + 0.18, 0.92);
        const topY = clamp(Math.max(requestedY, minTop), minTop, 0.96);
        if (topY <= bottomY + 0.025)
          return;
        event = {
          id : ++severeWeatherIdCounter, kind : 'microburst', x, y : topY,
          radiusX : 0.035, radiusY : Math.max(topY - bottomY, 0.01),
          topY, bottomY,
          strengthRaw : msToRawVelocity(guiControls.microburstStrengthMph * 0.44704),
        };
      }
      severeWeatherEvents.push(event);
      severeWeatherVersion++;
      updateSevereWeatherStatus();
    });
    return true;
  }

  function removeSevereWeatherAtClientPoint(clientX, clientY)
  {
    const rect = canvas.getBoundingClientRect();
    const simX = screenToSimX(clientX - rect.left);
    const simY = screenToSimY(clientY - rect.top);
    if (!Number.isFinite(simX) || !Number.isFinite(simY) || severeWeatherEvents.length === 0)
      return false;
    const x = guiControls.wrapHorizontally ? mod(simX, 1.0) : clamp(simX, 0.0, 1.0);
    let bestIndex = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < severeWeatherEvents.length; i++) {
      const event = severeWeatherEvents[i];
      const dx = guiControls.wrapHorizontally
        ? Math.abs(mod(x - event.x + 0.5, 1.0) - 0.5)
        : Math.abs(x - event.x);
      const inVerticalRange = simY >= event.bottomY - 0.03 && simY <= Math.max(event.topY, event.y + event.radiusY) + 0.03;
      const horizontalRange = Math.max(event.radiusX, 12.0 / sim_res_x);
      if (inVerticalRange && dx <= horizontalRange && dx < bestDistance) {
        bestDistance = dx;
        bestIndex = i;
      }
    }
    if (bestIndex < 0)
      return false;
    severeWeatherEvents.splice(bestIndex, 1);
    severeWeatherVersion++;
    updateSevereWeatherStatus();
    return true;
  }

  function placeSevereWeatherToolAtClientPoint(clientX, clientY)
  {
    return placeSevereWeatherAtClientPoint(clientX, clientY,
      guiControls.tool === 'TOOL_DERECHO' ? 'derecho' : 'microburst');
  }

  // ---- Power Lines: transmission pylons + catenary conductors --------------
  function computePowerLineSag(x1, y1, x2, y2)
  {
    const spanDx = guiControls.wrapHorizontally ? (mod(x2 - x1 + 0.5, 1.0) - 0.5) : (x2 - x1);
    const spanDist = Math.hypot(spanDx * sim_res_x, (y2 - y1) * sim_res_y);
    return clamp((spanDist * 0.11) / sim_res_y, 0.0012, 0.014);
  }

  function tryPlacePowerLinePylon(simXpos, simYpos)
  {
    if (!Number.isFinite(simXpos) || !Number.isFinite(simYpos) || powerLines.length >= MAX_POWER_LINES)
      return false;
    const cellX = clamp(Math.floor(clamp(simXpos, 0, 0.999999) * sim_res_x), 0, sim_res_x - 1);
    const cellY = clamp(Math.floor(clamp(simYpos, 0, 0.999999) * sim_res_y), 0, sim_res_y - 1);
    // The ground is read without waiting for the GPU; the pylon is placed when the read lands.
    requestTerrainColumn(cellX, (surfaceCell, column) => {
      if (surfaceCell < 0)
        return;
      const surfaceType = column[surfaceCell * 4];
      if (surfaceType === 2 || surfaceType === 7)
        return; // transmission pylons sit on solid terrain, not water
      const maxAirCells = Math.max(30, Math.round(sim_res_y * 0.45));
      if (cellY > surfaceCell + maxAirCells)
        return;
      const xPos = mod((cellX + 0.5) / sim_res_x, 1.0);
      const yPos = (surfaceCell + 1) / sim_res_y;
      if (powerLines.some(p => (guiControls.wrapHorizontally ? Math.abs(mod(p.x1 - xPos + 0.5, 1.0) - 0.5) : Math.abs(p.x1 - xPos)) * sim_res_x < 2))
        return;
      const pylonH = clamp(240.0 / cellHeight, 4.0, 24.0) / sim_res_y;
      if (lastPowerLineTip && powerLines.includes(lastPowerLineTip) && lastPowerLineTip.y2 < 0) {
        const spanDx = guiControls.wrapHorizontally
          ? Math.abs(mod(xPos - lastPowerLineTip.x1 + 0.5, 1.0) - 0.5)
          : Math.abs(xPos - lastPowerLineTip.x1);
        if (spanDx > 0.001 && spanDx <= 0.60) {
          lastPowerLineTip.x2 = xPos;
          lastPowerLineTip.y2 = yPos;
          lastPowerLineTip.sag = computePowerLineSag(lastPowerLineTip.x1, lastPowerLineTip.y1, xPos, yPos);
        }
      }
      const newEntry = {
        x1 : xPos,
        y1 : yPos,
        x2 : null,
        y2 : -1.0,
        sag : 0.008,
        pylonH,
        state : 0,
        arcGlow : 0.0,
        arcUntilIter : -1,
        lastStrikeIter : -1,
        lastFaultBurstIter : -1,
      };
      powerLines.push(newEntry);
      lastPowerLineTip = newEntry;
      powerLinesVersion++;
      updatePowerLineStatus();
    });
    return true; // accepted; the pylon appears once the ground read lands
  }

  function tryRemoveNearestPowerLine(simXpos, simYpos)
  {
    if (!Number.isFinite(simXpos) || !Number.isFinite(simYpos) || powerLines.length === 0)
      return false;
    const wrappedX = guiControls.wrapHorizontally ? mod(simXpos, 1.0) : clamp(simXpos, 0.0, 1.0);
    const maxHorizDist = Math.max(12.0 / sim_res_x, 0.015);
    let bestIdx = -1;
    let bestDx = Infinity;
    for (let i = 0; i < powerLines.length; i++) {
      const p = powerLines[i];
      const dx = guiControls.wrapHorizontally ? Math.abs(mod(wrappedX - p.x1 + 0.5, 1.0) - 0.5) : Math.abs(wrappedX - p.x1);
      if (dx <= maxHorizDist && simYpos >= p.y1 - 0.03 && simYpos <= p.y1 + p.pylonH + 0.05 && dx < bestDx) {
        bestDx = dx;
        bestIdx = i;
      }
    }
    if (bestIdx < 0)
      return false;
    const removed = powerLines[bestIdx];
    powerLines.splice(bestIdx, 1);
    if (lastPowerLineTip === removed)
      lastPowerLineTip = null;
    for (const p of powerLines) {
      if (p.y2 >= 0 && Math.abs(p.x2 - removed.x1) < 1e-5 && Math.abs(p.y2 - removed.y1) < 1e-5) {
        p.x2 = null;
        p.y2 = -1.0;
        lastPowerLineTip = p;
      }
    }
    powerLinesVersion++;
    updatePowerLineStatus();
    return true;
  }

  function placePowerLineAtClientPoint(clientX, clientY)
  {
    const rect = canvas.getBoundingClientRect();
    return tryPlacePowerLinePylon(screenToSimX(clientX - rect.left), screenToSimY(clientY - rect.top));
  }

  function removePowerLineAtClientPoint(clientX, clientY)
  {
    const rect = canvas.getBoundingClientRect();
    return tryRemoveNearestPowerLine(screenToSimX(clientX - rect.left), screenToSimY(clientY - rect.top));
  }

  function damagePowerLinesFromStrike(targetX, strikeIter, strikeIntensity = 2.0)
  {
    if (powerLines.length === 0)
      return;
    const pylonMarginCells = Math.max(10.0, 0.008 * sim_res_x);
    let changed = false;
    for (const p of powerLines) {
      if (p.lastStrikeIter === strikeIter)
        continue;
      const dxPylon = (guiControls.wrapHorizontally
        ? Math.abs(mod(targetX - p.x1 + 0.5, 1.0) - 0.5)
        : Math.abs(targetX - p.x1)) * sim_res_x;
      let hit = dxPylon <= pylonMarginCells;
      if (!hit && p.y2 >= 0) {
        const dxEnd = (guiControls.wrapHorizontally
          ? Math.abs(mod(targetX - p.x2 + 0.5, 1.0) - 0.5)
          : Math.abs(targetX - p.x2)) * sim_res_x;
        if (dxEnd <= pylonMarginCells) {
          hit = true;
        } else {
          const spanDx = guiControls.wrapHorizontally ? (mod(p.x2 - p.x1 + 0.5, 1.0) - 0.5) : (p.x2 - p.x1);
          if (Math.abs(spanDx) > 1e-5) {
            const midX = guiControls.wrapHorizontally ? mod(p.x1 + 0.5 * spanDx, 1.0) : (p.x1 + 0.5 * spanDx);
            const dxMid = guiControls.wrapHorizontally ? (mod(targetX - midX + 0.5, 1.0) - 0.5) : (targetX - midX);
            if (Math.abs(dxMid) <= Math.abs(0.5 * spanDx) + pylonMarginCells / sim_res_x)
              hit = true;
          }
        }
      }
      if (hit) {
        p.lastStrikeIter = strikeIter;
        p.state = (strikeIntensity >= 3.5 || p.state >= 1) ? 2 : 1;
        p.arcGlow = 1.0;
        p.arcUntilIter = Math.max(iterNum, strikeIter) + 360;
        p.lastFaultBurstIter = Math.max(iterNum, strikeIter);
        fireOrBuiltTransient = true;
        changed = true;
      }
    }
    if (changed) {
      powerLinesVersion++;
      updatePowerLineStatus();
    }
  }

  function updatePowerLines(iterNum)
  {
    if (powerLines.length === 0)
      return;
    let changed = false;
    for (const p of powerLines) {
      if (p.arcGlow > 0.0) {
        // Vivid crackling electrical flash during strike/tear arc; then decays to zero.
        const nextGlow = iterNum >= p.arcUntilIter
          ? Math.max(0.0, p.arcGlow - 0.06)
          : 0.60 + 0.40 * Math.abs(Math.sin(iterNum * 0.9 + p.x1 * 40.0));
        if (nextGlow !== p.arcGlow) {
          p.arcGlow = nextGlow;
          changed = true;
        }
      } else if (p.state >= 1 && iterNum - (p.lastFaultBurstIter ?? -1e9) >= 120) {
        // Periodic fault re-closing/short-circuit arc burst on damaged & severed lines.
        p.arcUntilIter = iterNum + 26;
        p.lastFaultBurstIter = iterNum;
        p.arcGlow = p.state >= 2 ? 0.95 : 0.78;
        changed = true;
      }
    }
    if (changed)
      powerLinesVersion++;
  }

  // A bounded queue survives pause and full slot arrays; a click inserts one
  // ordinary CG event on the next available simulation iteration.
  const pendingArtificialLightning = [];

  // Fireworks are a bounded, display-only effect. The CPU stores at most eight
  // launch events; the shader evaluates their rocket and radial burst directly,
  // so there is no weather particle simulation and no per-frame GPU download.
  const FIREWORK_SLOTS = 8;
  const FIREWORK_FLIGHT_SECONDS = 0.62;
  const fireworkEvents = [];
  const fireworkEventUniforms = new Float32Array(FIREWORK_SLOTS * 4);
  const fireworkStyleUniforms = new Float32Array(FIREWORK_SLOTS * 4);
  let fireworksActiveForFrame = false;
  let fireworkSequence = 0;

  function resetFireworks()
  {
    fireworkEvents.length = 0;
    fireworkEventUniforms.fill(0);
    fireworkStyleUniforms.fill(0);
    fireworksActiveForFrame = false;
  }

  // Invert the realistic display vertex transform, including camera zoom and
  // the different simulation/canvas aspect ratios. screenToSimX/Y are brush
  // coordinates and intentionally do not include zoom; fireworks need the
  // actual world position sampled by realDispShader.vert.
  function screenToFireworkWorld(clientX, clientY)
  {
    const rect = getCanvasDisplayRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    if (localX < 0 || localY < 0 || localX > rect.width || localY > rect.height)
      return null;
    const zoom = Math.max(cam.curZoom, 1e-6);
    const aspect = Number.isFinite(canvas_aspect) && canvas_aspect > 0 ? canvas_aspect : sim_aspect;
    const ndcX = 2 * localX / Math.max(rect.width, 1) - 1;
    const ndcY = 1 - 2 * localY / Math.max(rect.height, 1);
    let x = 0.5 * (ndcX / zoom - cam.curXpos + 1);
    const y = 0.5 * (ndcY * sim_aspect / (zoom * aspect) - cam.curYpos * sim_aspect + 1);
    // The realistic mesh extends well above normalized simulation y=1: the
    // camera deliberately shows open sky there. Only non-finite coordinates
    // are invalid; do not reject a valid sky click above the atmosphere.
    if (!Number.isFinite(x) || !Number.isFinite(y))
      return null;
    if (guiControls.wrapHorizontally)
      x = mod(x, 1);
    else if (x < 0 || x > 1)
      return null;
    return { x, y };
  }

  function launchFireworkAtClientPoint(clientX, clientY)
  {
    if (SETUP_MODE)
      return false;
    const point = screenToFireworkWorld(clientX, clientY);
    if (!point)
      return false;
    const queueEvent = (surfaceCell) => {
      if (SETUP_MODE)
        return;
      const surfaceY = surfaceCell < 0 ? 0 : (surfaceCell + 1) / sim_res_y;
      // A ground click is not a launch command. Leave a small gap so the
      // terrain silhouette and its immediate vegetation are not launched.
      if (point.y <= surfaceY + 0.008)
        return;
      const duration = clamp(Number(guiControls.fireworkDuration) || 2.5, 0.5, 5);
      const intensity = clamp(Number(guiControls.fireworkIntensity) || 12, 1, 12);
      const flight = Math.min(FIREWORK_FLIGHT_SECONDS, duration * 0.28);
      const rise = clamp(0.16 * (1.0 - point.y * 0.35), 0.07, 0.16);
      // Do not clamp a high-sky launch back down to the atmosphere: the
      // display mesh has open sky above y=1 and the burst must remain midair.
      const burstY = Math.max(point.y + rise, surfaceY + 0.035);
      const burstX = clamp(point.x + (fireworkSequence % 3 - 1) * 0.012, 0.01, 0.99);
      // Keep the newest click responsive even during a rapid volley. The cap
      // is part of the effect's cost bound, not an unbounded particle list.
      if (fireworkEvents.length >= FIREWORK_SLOTS)
        fireworkEvents.shift();
      fireworkSequence++;
      const event = {
        x : point.x, y : point.y, burstX, burstY,
        startMs : performance.now(), flight, duration, intensity,
        sequence : fireworkSequence
      };
      fireworkEvents.push(event);
      if (guiControls.sound && soundSystem)
        soundSystem.soundFireworkLaunch?.(event.x, event.y, intensity);
    };
    // Terrain never exceeds normalized y=1. A click above that line is
    // unambiguously sky, so launch immediately instead of waiting for a GPU
    // fence behind a busy weather frame. Lower clicks retain the fenced check.
    if (point.y > 1.0) {
      queueEvent(-1);
      return true;
    }
    const cellX = clamp(Math.floor(point.x * sim_res_x), 0, sim_res_x - 1);
    requestTerrainColumn(cellX, queueEvent);
    return true;
  }

  function updateFireworks(nowMs)
  {
    for (let i = fireworkEvents.length - 1; i >= 0; i--) {
      const event = fireworkEvents[i];
      if ((nowMs - event.startMs) * 0.001 >= event.duration)
        fireworkEvents.splice(i, 1);
    }
    fireworksActiveForFrame = !SETUP_MODE && fireworkEvents.length > 0;
    let count = 0;
    for (const event of fireworkEvents) {
      const age = Math.max(0, (nowMs - event.startMs) * 0.001);
      if (age >= event.flight && !event.burstTriggered) {
        event.burstTriggered = true;
        triggerFireworkCameraShake();
        if (guiControls.sound && soundSystem)
          soundSystem.soundFireworkBurst?.(event.burstX, event.burstY, event.intensity);
      }
      const offset = count * 4;
      // x/y = launch, z/w = launch age and time since the midair burst.
      fireworkEventUniforms[offset] = event.x;
      fireworkEventUniforms[offset + 1] = event.y;
      fireworkEventUniforms[offset + 2] = age;
      fireworkEventUniforms[offset + 3] = age - event.flight;
      // burst x/y, intensity, total duration. The shader derives a stable
      // colour/phase seed from these positions, avoiding another uniform table.
      fireworkStyleUniforms[offset] = event.burstX;
      fireworkStyleUniforms[offset + 1] = event.burstY;
      fireworkStyleUniforms[offset + 2] = event.intensity;
      fireworkStyleUniforms[offset + 3] = event.duration;
      count++;
    }
    return fireworksActiveForFrame;
  }

  // A full slot array can reject a click after its optimistic crackle. Keep a
  // per-strike marker so a retried readback never plays that crackle twice.
  const playedManualFlashStrikes = new WeakSet();
  let manualLightningActiveUntil = -1;
  let precipToolForcedUntil = 0; // iteration until which the droplet pass stays on after a Precipitation-tool stroke
  let severePrecipForcedUntil = 0; // let severe-weather droplets finish falling after the event is removed
  let precipFeedbackCleared = false;
  let lastPrecipBrushActive = -1;
  let lastLightningSlotIter = -1e9;
  let lightningRenderStateCleared = false;
  let lightningRenderStateRodVersion = -1;

  function startFixedLightningSchedule()
  {
    // Invalidate an in-flight event from an earlier run before replacing its queue.
    stopFixedLightningSchedule();
    fixedScheduleRun++;
    fixedLightningDemo.enabled = true;
    fixedScheduleStartIteration = iterNum + 15;
    fixedScheduleNextEvent = 0;
    fixedScheduleHoldUntil = -1;
    fixedLightningDemo.status = 'Scheduled';
  }

  function stopFixedLightningSchedule(completed = false)
  {
    fixedScheduleRun++;
    fixedLightningDemo.enabled = false;
    fixedScheduleStartIteration = -1;
    fixedScheduleNextEvent = 0;
    fixedScheduleHoldUntil = -1;
    for (let i = pendingArtificialLightning.length - 1; i >= 0; i--)
      if (pendingArtificialLightning[i].fixedSchedule)
        pendingArtificialLightning.splice(i, 1);
    fixedLightningDemo.status = completed ? 'Complete' : 'Off';
  }

  function updateFixedLightningSchedule()
  {
    if (!fixedLightningDemo.enabled)
      return;
    const elapsed = iterNum - fixedScheduleStartIteration;
    if (elapsed < 0) {
      fixedLightningDemo.status = 'Scheduled';
      return;
    }
    while (fixedScheduleNextEvent < FIXED_LIGHTNING_SCHEDULE.length &&
           elapsed >= FIXED_LIGHTNING_SCHEDULE[fixedScheduleNextEvent].at) {
      if (pendingArtificialLightning.length >= 16) {
        fixedLightningDemo.status = 'Queue full';
        return;
      }
      const event = FIXED_LIGHTNING_SCHEDULE[fixedScheduleNextEvent++];
      pendingArtificialLightning.push({
        x : event.x, y : event.y, tipY : 0.02, variant : event.variant,
        fixedSchedule : true, scheduleRun : fixedScheduleRun
      });
    }
    const hasQueuedEvent = pendingArtificialLightning.some(strike => strike.fixedSchedule);
    if (fixedScheduleNextEvent >= FIXED_LIGHTNING_SCHEDULE.length &&
        !hasQueuedEvent && iterNum > fixedScheduleHoldUntil) {
      stopFixedLightningSchedule(true);
    } else {
      fixedLightningDemo.status = hasQueuedEvent ? 'Running' :
        `Event ${fixedScheduleNextEvent}/${FIXED_LIGHTNING_SCHEDULE.length}`;
    }
  }

  function queueArtificialLightningAtClientPoint(clientX, clientY)
  {
    if (pendingArtificialLightning.length >= 16) {
      artificialLightningStatus.status = 'Queue full (16)';
      return false;
    }
    const rect = canvas.getBoundingClientRect();
    let x = screenToSimX(clientX - rect.left);
    const y = screenToSimY(clientY - rect.top);
    if (!Number.isFinite(x) || !Number.isFinite(y) || y < 0 || y > 1 ||
        (!guiControls.wrapHorizontally && (x < 0 || x > 1)))
      return false;
    x = guiControls.wrapHorizontally ? mod(x, 1.0) : clamp(x, 0.0, 0.999999);
    const variant = guiControls.artificialLightningVariant;
    // The ground under the click is read without waiting for the GPU; the stroke is queued when the read lands.
    requestTerrainColumn(Math.min(Math.floor(x * sim_res_x), sim_res_x - 1), (surfaceCell) => {
      if (surfaceCell < 0)
        return;
      const minOrigin = (surfaceCell + 1) / sim_res_y + 0.08;
      if (minOrigin >= 0.98)
        return;
      if (pendingArtificialLightning.length >= 16) {
        artificialLightningStatus.status = 'Queue full (16)';
        return;
      }
      // A ground click uses a high source; a sky click chooses its altitude.
      const originY = clamp(y > minOrigin ? y : Math.max(0.6, minOrigin), minOrigin, 0.98);
      pendingArtificialLightning.push({ x, y : originY, tipY : (surfaceCell + 1) / sim_res_y, variant });
      artificialLightningStatus.status = 'Queued: ' + pendingArtificialLightning.length;
    });
    return true;
  }

  function manualFlashSoundIntensity(strike)
  {
    // Nominal shader values for the click's variant. The later thunder
    // acknowledgement still uses the exact slot intensity and final target.
    const intensities = {
      ordinary_cg : 2.8, intra_cloud : 0.85, positive_ic : 0.95,
      cc_negative : 1.95, cc_positive : 5.75, positive_cg : 4.8,
      superbolt : 5.0, hyperbolt : 5.0, lightning_generator : 0.9
    };
    const nominal = intensities[strike.variant] ?? 1.0;
    // The manual acknowledgement historically passed intensity squared to the
    // flash gain, except for the generator's fixed muffled value.
    return strike.variant === 'lightning_generator' ? nominal : nominal * nominal;
  }

  function mouseDownEvent(e)
  {
    // Do not let a touch's compatibility mousedown paint terrain after touchend
    // has already committed the setup tap and left SETUP_MODE.
    if (e.sourceCapabilities?.firesTouchEvents ||
        (e.target === canvas && typeof lastTouchInputTimeMs !== 'undefined' &&
         performance.now() - lastTouchInputTimeMs < 700)) {
      e.preventDefault();
      return;
    }
    // Suppress the browser's own drag/selection *on the canvas only*.
    //
    // The old blanket preventDefault() was removed because it broke dat.gui, and the
    // consequence was never noticed: a mousedown on the canvas with no default suppressed
    // lets the browser start a native text selection (or an image/element drag) under the
    // pointer, and on a phone a long drag can also turn into a scroll/overscroll gesture.
    // The page then spends the next moment compositing a selection over a canvas that is
    // still redrawing, which is exactly the "I drag a tool and it freezes, then comes
    // back" report. Restricting it to the canvas keeps every control on the panel working.
    if (e.target === canvas || e.target === graphCanvas)
      e.preventDefault();
    // preventDefault also keeps focus on the last panel control, which would then swallow the
    // keyboard shortcuts and leave a typed number uncommitted. Blur it, as a normal click would.
    if ((e.target === canvas || e.target === graphCanvas) && document.activeElement !== document.body)
      document.activeElement?.blur?.();
    if (e.button == 0) { // left
      leftMousePressed = true;
      // The press point is a pointer update too. Queue it for the next frame (where the
      // brush reads mouseX/mouseY) and let it set y even for the lake/sea tools, whose y is
      // otherwise locked for the rest of the stroke.
      pendingPointerClientX = e.clientX;
      pendingPointerClientY = e.clientY;
      pendingPointerForcesY = true;
      if (SETUP_MODE) {
        // The setup terrain is the original pointer-driven preview: moving or
        // dragging changes its seed/profile; only a click/tap starts simulation.
        // Commit the press coordinates now and discard the generic queued
        // position; otherwise a tap can be followed by a stale queued update.
        setupMousePress = { x : e.clientX, y : e.clientY };
        setupMouseMoved = false;
        updateSetupPointerPosition(e.clientX, e.clientY);
      } else if (guiControls.tool == 'TOOL_STATION') {
        placeWeatherStationAtClientPoint(e.clientX, e.clientY);
      } else if (guiControls.tool == 'TOOL_BALLOON') {
        placeWeatherBalloonAtClientPoint(e.clientX, e.clientY);
      } else if (guiControls.tool == 'TOOL_ARTIFICIAL_LIGHTNING') {
        queueArtificialLightningAtClientPoint(e.clientX, e.clientY);
      } else if (guiControls.tool == 'TOOL_FIREWORKS') {
        launchFireworkAtClientPoint(e.clientX, e.clientY);
      } else if (guiControls.tool == 'TOOL_POWER_LINE') {
        if (e.shiftKey)
          removePowerLineAtClientPoint(e.clientX, e.clientY);
        else
          placePowerLineAtClientPoint(e.clientX, e.clientY);
      } else if (guiControls.tool == 'TOOL_TORNADO') {
        // Shift+click removes the nearest funnel; normal left-click roots one on the terrain
        if (e.shiftKey)
          removeTornadoAtClientPoint(e.clientX, e.clientY);
        else
          placeTornadoAtClientPoint(e.clientX, e.clientY);
      } else if (guiControls.tool == 'TOOL_DERECHO' || guiControls.tool == 'TOOL_MICROBURST') {
        if (e.shiftKey)
          removeSevereWeatherAtClientPoint(e.clientX, e.clientY);
        else
          placeSevereWeatherToolAtClientPoint(e.clientX, e.clientY);
      } else if (guiControls.tool == 'TOOL_LIGHTNING_ROD' || guiControls.tool == 'TOOL_SUPER_LIGHTNING_ROD' || guiControls.tool == 'TOOL_LIGHTNING_GENERATOR' || guiControls.tool == 'TOOL_VAPOR_GENERATOR') {
        // Shift+click removes the nearest rod; normal left-click plants a mast on the terrain
        if (e.shiftKey)
          removeLightningRodAtClientPoint(e.clientX, e.clientY);
        else
          placeLightningRodAtClientPoint(e.clientX, e.clientY);
      }
    } else if (e.button == 2 && !SETUP_MODE && guiControls.tool == 'TOOL_POWER_LINE') {
      removePowerLineAtClientPoint(e.clientX, e.clientY);
    } else if (e.button == 2 && !SETUP_MODE && guiControls.tool == 'TOOL_TORNADO') {
      removeTornadoAtClientPoint(e.clientX, e.clientY);
    } else if (e.button == 2 && !SETUP_MODE && (guiControls.tool == 'TOOL_DERECHO' || guiControls.tool == 'TOOL_MICROBURST')) {
      removeSevereWeatherAtClientPoint(e.clientX, e.clientY);
    } else if (e.button == 2 && !SETUP_MODE && (guiControls.tool == 'TOOL_LIGHTNING_ROD' || guiControls.tool == 'TOOL_SUPER_LIGHTNING_ROD' || guiControls.tool == 'TOOL_LIGHTNING_GENERATOR' || guiControls.tool == 'TOOL_VAPOR_GENERATOR')) {
      removeLightningRodAtClientPoint(e.clientX, e.clientY);
    } else if (e.button == 1) {
      // middle mouse button
      middleMousePressed = true;
      prevMouseX = mouseX;
      prevMouseY = mouseY;
    }
  }


  window.addEventListener('mouseup', function(event) {
    if (event.sourceCapabilities?.firesTouchEvents ||
        (event.target === canvas && typeof lastTouchInputTimeMs !== 'undefined' &&
         performance.now() - lastTouchInputTimeMs < 700))
      return; // touchend owns the gesture; ignore its compatibility mouseup
    if (event.button == 0) {
      leftMousePressed = false;
      if (SETUP_MODE && setupMousePress) {
        const shouldStart = !setupMouseMoved && !setupPointerDragged(setupMousePress, event.clientX, event.clientY);
        // The release is the final preview position. In particular, do not let
        // the press's queued coordinates win the race with the commit frame.
        updateSetupPointerPosition(event.clientX, event.clientY);
        setupMousePress = null;
        setupMouseMoved = false;
        middleMousePressed = false;
        // Commit the current terrain preview first. The draw loop consumes the
        // final pointer coordinates, writes both initial-condition buffers, and
        // only then transitions out of setup mode.
        if (shouldStart)
          setupStartPending = true;
      }
    } else if (event.button == 1) {
      // middle mouse button
      middleMousePressed = false;
    }
  });


  var wasTwoFingerTouchBefore = false;

  var previousTouches;


  canvas.addEventListener('touchstart', function(event) {
    event.preventDefault();
    lastTouchInputTimeMs = performance.now();
    if (!SETUP_MODE) return;
    if (event.touches.length === 1) {
      const touch = event.touches[0];
      setupTouchPress = { x : touch.clientX, y : touch.clientY };
      setupTouchMoved = false;
      // Touch devices have no hover event to seed the terrain preview.
      updateSetupPointerPosition(touch.clientX, touch.clientY);
    } else if (event.touches.length > 1) {
      // A pinch/multi-touch gesture is navigation, never the setup start tap.
      setupTouchPress = null;
      setupTouchMoved = true;
      pendingPointerClientX = null;
      pendingPointerClientY = null;
      pendingPointerForcesY = false;
    }
  }, {passive : false});

  canvas.addEventListener('touchend', function(event) {
    event.preventDefault();
    lastTouchInputTimeMs = performance.now();
    if (event.touches.length == 0) { // all fingers released
      leftMousePressed = false;
      //   }else if(event.touches.length == 1){
      wasTwoFingerTouchBefore = false;
      previousTouches = null;

      if (SETUP_MODE) {
        const shouldStart = !!setupTouchPress && !setupTouchMoved;
        if (shouldStart && event.changedTouches.length)
          updateSetupPointerPosition(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
        setupTouchPress = null;
        setupTouchMoved = false;
        if (shouldStart)
          setupStartPending = true;
      } else if (guiControls.tool == 'TOOL_STATION' && event.changedTouches.length) {
        placeWeatherStationAtClientPoint(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
      } else if (guiControls.tool == 'TOOL_BALLOON' && event.changedTouches.length) {
        placeWeatherBalloonAtClientPoint(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
      } else if (guiControls.tool == 'TOOL_POWER_LINE' && event.changedTouches.length) {
        placePowerLineAtClientPoint(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
      } else if (guiControls.tool == 'TOOL_TORNADO' && event.changedTouches.length) {
        placeTornadoAtClientPoint(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
      } else if ((guiControls.tool == 'TOOL_DERECHO' || guiControls.tool == 'TOOL_MICROBURST') && event.changedTouches.length) {
        placeSevereWeatherToolAtClientPoint(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
      } else if ((guiControls.tool == 'TOOL_LIGHTNING_ROD' || guiControls.tool == 'TOOL_SUPER_LIGHTNING_ROD' || guiControls.tool == 'TOOL_LIGHTNING_GENERATOR' || guiControls.tool == 'TOOL_VAPOR_GENERATOR') && event.changedTouches.length) {
        placeLightningRodAtClientPoint(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
      } else if (guiControls.tool == 'TOOL_ARTIFICIAL_LIGHTNING' && event.changedTouches.length) {
        queueArtificialLightningAtClientPoint(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
      } else if (guiControls.tool == 'TOOL_FIREWORKS' && event.changedTouches.length) {
        launchFireworkAtClientPoint(event.changedTouches[0].clientX, event.changedTouches[0].clientY);
      }
    }
  }, {passive : false});

  canvas.addEventListener('touchcancel', function() {
    lastTouchInputTimeMs = performance.now();
    leftMousePressed = false;
    setupTouchPress = null;
    setupTouchMoved = false;
    if (SETUP_MODE) {
      pendingPointerClientX = null;
      pendingPointerClientY = null;
      pendingPointerForcesY = false;
    }
    previousTouches = null;
    wasTwoFingerTouchBefore = false;
  }, {passive : true});

  canvas.addEventListener('touchmove', function(event) {
    event.preventDefault();
    lastTouchInputTimeMs = performance.now();
    const rect = getCanvasDisplayRect();

    if (event.touches.length == 1) { // single finger

      // console.log(event.touches[0]);
      if (!wasTwoFingerTouchBefore) {
        const touch = event.touches[0];
        leftMousePressed = true; // treat just like holding left mouse button
        if (SETUP_MODE) {
          updateSetupPointerPosition(touch.clientX, touch.clientY);
        } else {
          mouseX = touch.clientX - rect.left;
          mouseY = touch.clientY - rect.top;
        }
        if (SETUP_MODE && setupTouchPress && setupPointerDragged(setupTouchPress, touch.clientX, touch.clientY))
          setupTouchMoved = true;
      }
    } else {
      leftMousePressed = false;

      if (event.touches.length == 2 && previousTouches && previousTouches.length == 2) // 2 finger zoom
      {
        mouseX = (event.touches[0].clientX + event.touches[1].clientX) / 2.0 - rect.left; // position between the fingers
        mouseY = (event.touches[0].clientY + event.touches[1].clientY) / 2.0 - rect.top;

        let prevXsep = previousTouches[0].clientX - previousTouches[1].clientX;
        let prevYsep = previousTouches[0].clientY - previousTouches[1].clientY;
        let prevSep = Math.sqrt(prevXsep * prevXsep + prevYsep * prevYsep);

        let curXsep = event.touches[0].clientX - event.touches[1].clientX;
        let curYsep = event.touches[0].clientY - event.touches[1].clientY;
        let curSep = Math.sqrt(curXsep * curXsep + curYsep * curYsep);

        cam.zoomAtMousePos((curSep / prevSep) - 1.0);

        if (wasTwoFingerTouchBefore) {
          const displayWidth = getCanvasDisplayWidth();
          cam.changeViewXpos(((mouseX - prevMouseX) / cam.curZoom / displayWidth) * 2.0);
          cam.changeViewYpos(-((mouseY - prevMouseY) / cam.curZoom / displayWidth) * 2.0);
        }
        wasTwoFingerTouchBefore = true;
        prevMouseX = mouseX;
        prevMouseY = mouseY;
      }
    }

    previousTouches = event.touches;
  }, {passive : false});


  var lastBpressTime;

  function handlePause()
  {
    if (guiControls.paused) {
      soundSystem?.mute();
    }
  }

  document.addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLElement &&
        event.target.closest('input, textarea, select, button, [role="listbox"], [contenteditable="true"]'))
      return;

    if (event.code == 'ControlLeft') {
      ctrlPressed = true;
    }
    if (event.code == 'ControlRight') {
      // ctrl or cmd on mac
      rightCtrlPressed = true;
    } else if (event.code == 'Space') {
      // space bar
      guiControls.paused = !guiControls.paused;
      handlePause();
    } else if (event.code == 'KeyD') {
      // D
      guiControls.showDrops = !guiControls.showDrops;
    } else if (event.code == 'KeyB') {
      // B: scrolling to change brush size
      bPressed = true;
      if (new Date().getTime() - lastBpressTime < 300 && guiControls.tool != 'TOOL_NONE')
        // double pressed B
        guiControls.wholeWidth = !guiControls.wholeWidth; // toggle whole width brush

      // lastBpressTime = new Date().getTime();
    } else if (event.code == 'KeyF') {
      airplane.toggleCamFollow();
    } else if (event.code == 'KeyV') {
      // V: reset view to full simulation area
      cam.center();
    } else if (event.code == 'KeyG') {
      // G
      guiControls.showGraph = !guiControls.showGraph;
      hideOrShowGraph();
    } else if (event.code == 'Tab') {
      // TAB
      event.preventDefault();
      displayVectorField = !displayVectorField;
    } else if (event.code == 'KeyS') {
      // S: log sample at mouse location
      logSample();
    } else if (event.code == 'KeyZ') {
      zPressed = true;
    } else if (event.code == 'KeyX') {
      // Sample droplets around mouse location
      logDropletsAndToggleFollow();
    } else if (event.code == 'KeyA') {
      if (airplaneMode) {
        airplane.changeDirection();
      } else if (!SETUP_MODE)
        airplane.enableAirplaneMode(event.getModifierState('CapsLock'));
    } else if (event.code == 'CapsLock') {
      if (airplaneMode)
        airplane.setAutopilot(event.getModifierState('CapsLock'));
    } else if (event.code == 'ShiftLeft') {
      airplane.toggleGear();
    } else if (event.key == '1') { // number keys for displaymodes
      setDisplayMode('DISP_TEMPERATURE');
    } else if (event.key == '2') {
      setDisplayMode('DISP_WATER');
    } else if (event.key == '3') {
      setDisplayMode('DISP_REAL');
    } else if (event.key == '4') {
      setDisplayMode('DISP_HORIVEL');
    } else if (event.key == '5') {
      setDisplayMode('DISP_VERTVEL');
    } else if (event.key == '6') {
      setDisplayMode('DISP_IRHEATING');
    } else if (event.key == '7') {
      setDisplayMode('DISP_IRDOWNTEMP');
    } else if (event.key == '8') {
      setDisplayMode('DISP_IRUPTEMP');
    } else if (event.key == '9') {
      setDisplayMode('DISP_PRECIPFEEDBACK_MASS');
    } else if (event.key == '0') {
      setDisplayMode('DISP_PRECIPFEEDBACK_HEAT');
    } else if (event.code == 'KeyK') {
      setDisplayMode('DISP_AIRQUALITY');
    } else if (event.code == 'KeyC') {
      setDisplayMode('DISP_HUMD');
    } else if (event.key == 'ArrowLeft') {
      leftPressed = true; // <
    } else if (event.key == 'ArrowUp') {
      if (!upPressed)
        airplane.onUpPressed();
      upPressed = true;    // ^
    } else if (event.key == 'ArrowRight') {
      rightPressed = true; // >
    } else if (event.key == 'ArrowDown') {
      if (!downPressed)
        airplane.onDownPressed();
      downPressed = true; // v
    } else if (event.key == '=' || event.key == '+') {
      event.preventDefault();
      plusPressed = true; // +
    } else if (event.key == '-') {
      event.preventDefault();
      minusPressed = true; // -
    } else if (event.code == 'Escape') {
      if (guiControls.tool == 'TOOL_NONE' && airplaneMode && confirm('Exit airplane mode?')) {
        airplane.disableAirplaneMode();
      } else {
        guiControls.tool = 'TOOL_NONE';
        guiControls.wholeWidth = false; // flashlight can't be whole width
      }
    } else if (event.code == 'KeyQ') {
      guiControls.tool = 'TOOL_TEMPERATURE';
    } else if (event.code == 'KeyW') {
      guiControls.tool = 'TOOL_WATER';
    } else if (event.code == 'KeyE') {
      guiControls.tool = 'TOOL_WALL_LAND';
    } else if (event.code == 'KeyR') {
      guiControls.tool = 'TOOL_WALL_SEA';
    } else if (event.code == 'KeyT') {
      guiControls.tool = 'TOOL_WALL_FIRE';
    } else if (event.code == 'KeyY') {
      guiControls.tool = 'TOOL_SMOKE';
    } else if (event.code == 'KeyU') {
      guiControls.tool = 'TOOL_WALL_MOIST';
    } else if (event.code == 'KeyI') {
      guiControls.tool = 'TOOL_VEGETATION';
    } else if (event.code == 'KeyO') {
      guiControls.tool = 'TOOL_WALL_SNOW';
    } else if (event.code == 'KeyP') {
      guiControls.tool = 'TOOL_WIND';
    } else if (event.code == 'BracketLeft') {
      guiControls.tool = 'TOOL_WALL_URBAN';
    } else if (event.code == 'BracketRight') {
      guiControls.tool = 'TOOL_WALL_RUNWAY';
    } else if (event.code == 'Backslash') {
      guiControls.tool = 'TOOL_WALL_INDUSTRIAL';
    } else if (event.code == 'KeyN') {
      setWeatherStationsVisible(!displayWeatherStations);

      if (guiControls.tool == 'TOOL_STATION' || guiControls.tool == 'TOOL_BALLOON') // prevent placing weather stations/balloons when not visible
        guiControls.tool = 'TOOL_NONE';
    } else if (event.code == 'KeyM') {
      guiControls.tool = 'TOOL_STATION';
      setWeatherStationsVisible(true);
    } else if (event.code == 'Period') {
      airplane.setBrakes(true);
    } else if (event.code == 'Slash') {
      if (airplaneMode)
        airplane.toggleEngine();
    } else if (event.code == 'KeyL') {
      if (new Date() - lastSaveTime > 120000) // more than 120 seconds)
        if (!confirm('Are you sure you want to reload without saving?'))
          return;                             // abort

      // reload simulation
      if (initialRainDrops) { // if loaded from save file
        setupPrecipitationBuffers();
        setupTextures().catch(error => {
          console.error('The textures could not be restored.', error);
          alert('The simulation textures could not be restored: ' + (error instanceof Error ? error.message : String(error)));
        });
        gl.bindVertexArray(fluidVao);
        // iterNum = 0;
        // frameNum = 0;
      }
    } else if (event.code == 'PageUp') {
      adjIterPerFrame(1);
      guiControls.auto_IterPerFrame = false;
    } else if (event.code == 'PageDown') {
      adjIterPerFrame(-1);
      guiControls.auto_IterPerFrame = false;
    } else if (event.code == 'End') {
      guiControls.auto_IterPerFrame = true;
    } else if (event.code == 'Home') {
      guiControls.auto_IterPerFrame = false;
      guiControls.IterPerFrame = 1;
    }
  });

  document.addEventListener('keyup', (event) => {
    if (event.code == 'ControlLeft') {
      ctrlPressed = false;
    }
    if (event.code == 'ControlRight') {
      // ctrl or cmd on mac
      rightCtrlPressed = false;
    } else if (event.code == 'KeyB') {
      bPressed = false;
      lastBpressTime = new Date().getTime();
    } else if (event.code == 'KeyZ') {
      zPressed = false;
    } else if (event.key == 'ArrowLeft') {
      leftPressed = false;  // <
    } else if (event.key == 'ArrowUp') {
      upPressed = false;    // ^
    } else if (event.key == 'ArrowRight') {
      rightPressed = false; // >
    } else if (event.key == 'ArrowDown') {
      downPressed = false;  // v
    } else if (event.key == '=' || event.key == '+') {
      plusPressed = false;  // +
    } else if (event.key == '-') {
      minusPressed = false; // -
    } else if (event.code == 'Period') {
      airplane.setBrakes(false);
    }
  });

  await loadingBar.set(9, 'Setting up WebGL');

  gl.getExtension('EXT_color_buffer_float');
  // Mali and PowerVR-class tilers generally cannot blend half-float attachments
  // (and WebGL2 does not require them to). Keep the emergency float path only when
  // 32-bit float blending exists; otherwise use signed normalized 16-bit fixed
  // point, which is blendable and decodes in the consumers below.
  const fixedPointPrecipitationFeedback = !gl.getExtension('EXT_float_blend');
  const compactPrecipitationFeedback = fixedPointPrecipitationFeedback;
  let precipitationFixed = null; // resolved by probe below; null on the float path
  if (fixedPointPrecipitationFeedback) {
    for (const tier of precipitationFixedTiers) {
      const probeOk = probeFixedPointTarget(gl, gl[tier.internalFormat], gl[tier.type]);
      console.info('Precipitation framebuffer probe: ' + tier.internalFormat + ' -> ' +
                   (probeOk ? 'ok' : 'NOT renderable'));
      if (probeOk) {
        precipitationFixed = tier;
        console.warn('32-bit float blending is unavailable; using ' + tier.internalFormat +
                     ' fixed-point precipitation feedback.');
        break;
      }
    }
    if (!precipitationFixed) {
      console.error('Precipitation framebuffer fallback unavailable: this driver rejected every fixed-point tier (RGBA16_SNORM, RGBA8_SNORM, RGBA8_UNORM).');
      throw new Error('Precipitation framebuffer is not supported at this simulation resolution.');
    }
  }
  // Software WebGL (SwiftShader / llvmpipe) renders the entire simulation on
  // the CPU, which lags identically on every device — flagships included —
  // and no quality setting can fix it. Detect it once at startup, say exactly
  // what to enable, and surface it in the console; never block startup.
  try {
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererName = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)) : '';
    const vendorName = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL)) : '';
    if (/swiftshader|llvmpipe|softpipe|software rendering|software\(/i.test(rendererName + ' ' + vendorName)) {
      console.warn('[2D Weather Sandbox] Software WebGL renderer detected: "' + rendererName + '". Everything is drawn on the CPU; the simulation will lag on every device no matter how powerful the hardware is. Enable graphics acceleration in the browser (Chrome/Edge: Settings → System → "Use graphics acceleration when available", then chrome://gpu; Firefox: about:preferences → Performance → hardware acceleration, then confirm under about:support → Graphics).');
      const banner = document.createElement('div');
      banner.id = 'softwareRendererWarning';
      banner.setAttribute('role', 'alert');
      banner.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:100002;max-width:min(560px,calc(100vw - 32px));background:#3a2a12;color:#ffd98a;border:1px solid #a87b2a;border-radius:6px;padding:10px 40px 10px 12px;font:13px/1.5 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.5)';
      const message = document.createElement('span');
      message.textContent = 'This browser is rendering the simulation on the CPU ("' + rendererName + '") — that is why it lags on every device. Enable hardware acceleration in your browser settings (Chrome/Edge: Settings → System → graphics acceleration; Firefox: about:preferences → Performance).';
      banner.appendChild(message);
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = '×';
      dismiss.setAttribute('aria-label', 'Dismiss this warning');
      dismiss.style.cssText = 'position:absolute;top:4px;right:9px;background:none;border:0;color:#ffd98a;font-size:18px;cursor:pointer;line-height:1';
      dismiss.addEventListener('click', () => banner.remove());
      banner.appendChild(dismiss);
      document.body.appendChild(banner);
    }
  } catch (error) {
    console.warn('Software WebGL detection failed; starting normally.', error);
  }
  gl.getExtension('OES_texture_float_linear');
  gl.getExtension('OES_texture_half_float_linear');

  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.DEPTH_TEST);
  // gl.disable(gl.BLEND);
  // gl.enable(gl.BLEND)
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  // load shaders
  var [commonSource, commonDisplaySource] = await Promise.all([
    loadSourceFile('shaders/common.glsl?v=2026-12-26.95'),
    loadSourceFile('shaders/commonDisplay.glsl?v=2026-12-26.95')
  ]);

  let realisticDisplayShaderSource = '';
  let postProcessingShaderSource = '';
  let advectionShaderSource = '';
  let boundaryShaderSource = '';
  let skyBackgroundDisplayShaderSource = '';
  let isolateBrightPartsShaderSource = '';
  let lightningActiveShaderSource = '';

  const [
    simVertexShader,
    dispVertexShader,
    realDispVertexShader,
    precipDisplayVertexShader,
    postProcessingVertexShader,
    pressureShader,
    velocityShader,
    advectionShader,
    curlShader,
    vorticityShader,
    boundaryShader,
    lightingShader,
    lightningLocationShader,
    lightningRenderStateShader,
    lightningActiveShader,
    lightningDetailBoundsShader,
    lightningIlluminationShader,
    lightningEventShader,
    tornadoGateShader,
    tornadoDamageShader,
    setupShader,
    temperatureDisplayShader,
    airQualityDisplayShader,
    humidityDisplayShader,
    precipDisplayShader,
    universalDisplayShader,
    reflectivityDisplayShader,
    capeDisplayShader,
    capeColumnShader,
    skyBackgroundDisplayShader,
    realisticDisplayShader,
    IRtempDisplayShader,
    postProcessingShader,
    isolateBrightPartsShader,
    bloomBlurShader,
    precipitationVertexShader,
    precipitationShader
  ] = await Promise.all([
    'simShader.vert',
    'dispShader.vert',
    'realDispShader.vert',
    'precipDisplayShader.vert',
    'postProcessingShader.vert',
    'pressureShader.frag',
    'velocityShader.frag',
    'advectionShader.frag',
    'curlShader.frag',
    'vorticityShader.frag',
    'boundaryShader.frag',
    'lightingShader.frag',
    'lightningLocationShader.frag',
    'lightningRenderStateShader.frag',
    'lightningActiveShader.frag',
    'lightningDetailBoundsShader.frag',
    'lightningIlluminationShader.frag',
    'lightningEventShader.frag',
    'tornadoGateShader.frag',
    'tornadoDamageShader.frag',
    'setupShader.frag',
    'temperatureDisplayShader.frag',
    'airQualityDisplayShader.frag',
    'humidityDisplayShader.frag',
    'precipDisplayShader.frag',
    'universalDisplayShader.frag',
    'reflectivityDisplayShader.frag',
    'capeDisplayShader.frag',
    'capeColumnShader.frag',
    'skyBackgroundDisplayShader.frag',
    'realisticDisplayShader.frag',
    'IRtempDisplayShader.frag',
    'postProcessingShader.frag',
    'isolateBrightPartsShader.frag',
    'bloomBlurShader.frag',
    'precipitationShader.vert',
    'precipitationShader.frag'
  ].map(name => loadShader(name)));

  // Kept separate from the terrain setup program: resetting the atmosphere
  // must never regenerate or overwrite the current wall/terrain attachment.
  const resetAtmosphereShader = await loadShader('resetAtmosphereShader.frag');

  // create programs
  const pressureProgram = createProgram(simVertexShader, pressureShader);
  const velocityProgram = createProgram(simVertexShader, velocityShader);
  const baseAdvectionProgram = createProgram(simVertexShader, advectionShader);
  let advectionProgram = baseAdvectionProgram;
  const curlProgram = createProgram(simVertexShader, curlShader);
  const vorticityProgram = createProgram(simVertexShader, vorticityShader);
  const baseBoundaryProgram = createProgram(simVertexShader, boundaryShader);
  let boundaryProgram = baseBoundaryProgram;

  const lightingProgram = createProgram(simVertexShader, lightingShader);

  const lightningLocationProgram = createProgram(simVertexShader, lightningLocationShader);
  const lightningRenderStateProgram = createProgram(simVertexShader, lightningRenderStateShader);
  const lightningActiveProgram = createProgram(simVertexShader, lightningActiveShader);
  const lightningDetailBoundsProgram = createProgram(simVertexShader, lightningDetailBoundsShader);
  lightningIlluminationProgram = null;
  if (lightningIlluminationShader) {
    try {
      lightningIlluminationProgram = createProgram(realDispVertexShader, lightningIlluminationShader);
    } catch (error) {
      console.error('Lightning illumination pass disabled; preserving the full-resolution lighting fallback.', error);
    }
  }
  const lightningEventProgram = createProgram(simVertexShader, lightningEventShader);
  const tornadoGateProgram = createProgram(simVertexShader, tornadoGateShader);
  // The tornado rating is optional: if its shader did not build, the rating stays off
  // and the simulation still starts (requestTornadoDamage returns early on a null program).
  tornadoDamageProgram = null;
  if (tornadoDamageShader) {
    try {
      tornadoDamageProgram = createProgram(simVertexShader, tornadoDamageShader);
    } catch (error) {
      console.error('Tornado rating disabled:', error);
    }
  }

  const setupProgram = createProgram(simVertexShader, setupShader);
  const resetAtmosphereProgram = createProgram(simVertexShader, resetAtmosphereShader);

  const temperatureDisplayProgram = createProgram(dispVertexShader, temperatureDisplayShader);
  const airQualityDisplayProgram = createProgram(dispVertexShader, airQualityDisplayShader);
  const humidityDisplayProgram = createProgram(dispVertexShader, humidityDisplayShader);
  const precipDisplayProgram = createProgram(precipDisplayVertexShader, precipDisplayShader);
  const universalDisplayProgram = createProgram(dispVertexShader, universalDisplayShader);
  const reflectivityDisplayProgram = createProgram(dispVertexShader, reflectivityDisplayShader);
  const capeDisplayProgram = createProgram(dispVertexShader, capeDisplayShader);
  const capeColumnProgram = createProgram(simVertexShader, capeColumnShader);
  const baseSkyBackgroundDisplayProgram = createProgram(realDispVertexShader, skyBackgroundDisplayShader);
  let skyBackgroundDisplayProgram = baseSkyBackgroundDisplayProgram;
  const realisticDisplayProgram = createProgram(realDispVertexShader, realisticDisplayShader);
  const IRtempDisplayProgram = createProgram(dispVertexShader, IRtempDisplayShader);

  const fullPostProcessingProgram = createProgram(postProcessingVertexShader, postProcessingShader);
  // The active program is switched only between these two precompiled programs.
  // Keep the original name for the existing uniform setup and draw code.
  let postProcessingProgram = fullPostProcessingProgram;
  const isolateBrightPartsProgram = createProgram(postProcessingVertexShader, isolateBrightPartsShader);
  const bloomBlurProgram = createProgram(postProcessingVertexShader, bloomBlurShader);
  // const lightBlurProgram = createProgram(postProcessingVertexShader, bloomBlurShader);


  await loadingBar.set(60, 'Uploading simulation textures');

  // // quad that fills the screen, so fragment shader is run for every pixel //
  // X, Y,  U, V  (x4)

  // Don't ask me why, but the * 1.0000001 is nesesary to get exactly round half
  // ( x.5 ) fragcoordinates in the fragmentshaders I figured this out
  // experimentally. It took me days! Without it the linear interpolation would
  // get fucked up because of the tiny offsets
  const fluidQuadVertices = [
    // X, Y,  U, V
    1.0,
    -1.0,
    sim_res_x * 1.0000001,
    0.0,
    -1.0,
    -1.0,
    0.0,
    0.0,
    1.0,
    1.0,
    sim_res_x * 1.0000001,
    sim_res_y * 1.0000001,
    -1.0,
    1.0,
    0.0,
    sim_res_y * 1.0000001,
  ];

  var fluidVao = gl.createVertexArray(); // vertex array object to store
  // bufferData and vertexAttribPointer
  gl.bindVertexArray(fluidVao);
  var fluidVertexBufferObject = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, fluidVertexBufferObject);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(fluidQuadVertices), gl.STATIC_DRAW);
  var positionAttribLocation = gl.getAttribLocation(pressureProgram,
                                                    'vertPosition'); // 0 these positions are the same for every program,
  // since they all use the same vertex shader
  var texCoordAttribLocation = gl.getAttribLocation(pressureProgram, 'vertTexCoord'); // 1
  gl.enableVertexAttribArray(positionAttribLocation);
  gl.enableVertexAttribArray(texCoordAttribLocation);
  gl.vertexAttribPointer(
    positionAttribLocation,             // Attribute location
    2,                                  // Number of elements per attribute
    gl.FLOAT,                           // Type of elements
    gl.FALSE,
    4 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
    0                                   // Offset from the beginning of a single vertex to this attribute
  );
  gl.vertexAttribPointer(
    texCoordAttribLocation,             // Attribute location
    2,                                  // Number of elements per attribute
    gl.FLOAT,                           // Type of elements
    gl.FALSE,
    4 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
    2 * Float32Array.BYTES_PER_ELEMENT  // Offset from the beginning of a
    // single vertex to this attribute
  );

  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);


  const postProcessingQuadVertices = [
    1.0,  // X
    -1.0, // Y
    1.0,  // U
    0.0,  // V
    -1.0,
    -1.0,
    0.0,
    0.0,
    1.0,
    1.0,
    1.0,
    1.0,
    -1.0,
    1.0,
    0.0,
    1.0,
  ];

  var postProcessingVao = gl.createVertexArray(); // vertex array object to store
  // bufferData and vertexAttribPointer
  gl.bindVertexArray(postProcessingVao);
  var postProcessingVertexBufferObject = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, postProcessingVertexBufferObject);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(postProcessingQuadVertices), gl.STATIC_DRAW);
  positionAttribLocation = gl.getAttribLocation(postProcessingProgram,
                                                'vertPosition'); // 0 these positions are the same for every program,
  // since they all use the same vertex shader
  texCoordAttribLocation = gl.getAttribLocation(postProcessingProgram, 'vertTexCoord'); // 1
  gl.enableVertexAttribArray(positionAttribLocation);
  gl.enableVertexAttribArray(texCoordAttribLocation);
  gl.vertexAttribPointer(
    positionAttribLocation,             // Attribute location
    2,                                  // Number of elements per attribute
    gl.FLOAT,                           // Type of elements
    gl.FALSE,
    4 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
    0                                   // Offset from the beginning of a single vertex to this attribute
  );
  gl.vertexAttribPointer(
    texCoordAttribLocation,             // Attribute location
    2,                                  // Number of elements per attribute
    gl.FLOAT,                           // Type of elements
    gl.FALSE,
    4 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
    2 * Float32Array.BYTES_PER_ELEMENT  // Offset from the beginning of a
    // single vertex to this attribute
  );

  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);


  // Precipitation setup

  const precipitationProgram = createProgram(precipitationVertexShader, precipitationShader, [ 'position_out', 'mass_out', 'density_out' ]);

  gl.useProgram(precipitationProgram);

  const dropPositionAttribLocation = 0;
  const massAttribLocation = 1;
  const densityAttribLocation = 2;

  var lightEven = true;
  // lightEven identifies the next lighting output. After an odd number of
  // iterations the newest light is in texture 1; after an even number it is in
  // texture 0. Boundary and display passes must both read that newest texture,
  // rather than always reading texture 0 (which can remain at its initial zero
  // state when a frame uses a single simulation iteration).
  function currentLightTexture()
  {
    return lightEven ? lightTexture_0 : lightTexture_1;
  }
  var precipitationEven = true;
  let precipitationBufferGeneration = 0;

  const precipitationVao_0 = gl.createVertexArray();
  const precipVertexBuffer_0 = gl.createBuffer();
  const precipitationTF_0 = gl.createTransformFeedback();
  const precipitationVao_1 = gl.createVertexArray();
  const precipVertexBuffer_1 = gl.createBuffer();
  const precipitationTF_1 = gl.createTransformFeedback();



  var rainDrops;

  function initRainDrops()
  {
    // Allocate the complete input once instead of growing a JavaScript array
    // with 5 * NUM_DROPLETS pushes during startup/reset.
    rainDrops = new Array(NUM_DROPLETS * 5);
    // generate inactive droplets with random values to be used as seeds for random spawning
    for (var i = 0; i < NUM_DROPLETS; i++) {
      const j = i * 5;
      rainDrops[j] = Math.random();         // X
      rainDrops[j + 1] = Math.random();     // Y
      rainDrops[j + 2] = -10.0 + Math.random(); // water negative to disable
      rainDrops[j + 3] = Math.random();     // ice
      rainDrops[j + 4] = Math.random();     // density
    }
  }

  function setupPrecipitationBuffers()
  {
    precipitationBufferGeneration++;
    precipitationEven = true;
    // Both ping-pong buffers start with the same state. Convert once and reuse
    // the typed array; bufferData copies it into each WebGL buffer.
    const initialPrecipitationData = new Float32Array(rainDrops);
    gl.bindVertexArray(precipitationVao_0);

    gl.bindBuffer(gl.ARRAY_BUFFER, precipVertexBuffer_0);
    gl.bufferData(gl.ARRAY_BUFFER, initialPrecipitationData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(dropPositionAttribLocation);
    gl.enableVertexAttribArray(massAttribLocation);
    gl.enableVertexAttribArray(densityAttribLocation);
    gl.vertexAttribPointer(
      dropPositionAttribLocation,         // Attribute location
      2,                                  // Number of elements per attribute
      gl.FLOAT,                           // Type of elements
      gl.FALSE,
      5 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
      0                                   // Offset from the beginning of a single vertex to this attribute
    );
    gl.vertexAttribPointer(
      massAttribLocation,                 // Attribute location
      2,                                  // Number of elements per attribute
      gl.FLOAT,                           // Type of elements
      gl.FALSE,
      5 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
      2 * Float32Array.BYTES_PER_ELEMENT  // Offset from the beginning of a
      // single vertex to this attribute
    );
    gl.vertexAttribPointer(
      densityAttribLocation,              // Attribute location
      1,                                  // Number of elements per attribute
      gl.FLOAT,                           // Type of elements
      gl.FALSE,
      5 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
      4 * Float32Array.BYTES_PER_ELEMENT  // Offset from the beginning of a
      // single vertex to this attribute
    );

    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, precipitationTF_0);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0,
                      precipVertexBuffer_0); // this binds the default (id = 0)
    // TRANSFORM_FEEBACK buffer
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);

    // var precipitationVao_1 = gl.createVertexArray();
    gl.bindVertexArray(precipitationVao_1);

    gl.bindBuffer(gl.ARRAY_BUFFER, precipVertexBuffer_1);
    gl.bufferData(gl.ARRAY_BUFFER, initialPrecipitationData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(dropPositionAttribLocation);
    gl.enableVertexAttribArray(massAttribLocation);
    gl.enableVertexAttribArray(densityAttribLocation);
    gl.vertexAttribPointer(
      dropPositionAttribLocation,         // Attribute location
      2,                                  // Number of elements per attribute
      gl.FLOAT,                           // Type of elements
      gl.FALSE,
      5 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
      0                                   // Offset from the beginning of a single vertex to this attribute
    );
    gl.vertexAttribPointer(
      massAttribLocation,                 // Attribute location
      2,                                  // Number of elements per attribute
      gl.FLOAT,                           // Type of elements
      gl.FALSE,
      5 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
      2 * Float32Array.BYTES_PER_ELEMENT  // Offset from the beginning of a
      // single vertex to this attribute
    );
    gl.vertexAttribPointer(
      densityAttribLocation,              // Attribute location
      1,                                  // Number of elements per attribute
      gl.FLOAT,                           // Type of elements
      gl.FALSE,
      5 * Float32Array.BYTES_PER_ELEMENT, // Size of an individual vertex
      4 * Float32Array.BYTES_PER_ELEMENT  // Offset from the beginning of a
      // single vertex to this attribute
    );

    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, precipitationTF_1);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0,
                      precipVertexBuffer_1); // this binds the default (id = 0)
    // TRANSFORM_FEEBACK buffer
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);

    gl.bindBuffer(gl.ARRAY_BUFFER, null); // buffers are bound via VAO's
    gl.bindVertexArray(fluidVao);         // set screenfilling rect again
  }

  const valsPerDroplet = 5;

  function logDropletsAndToggleFollow()
  {
    if (dropletFollowID >= 0) { // disable follow droplet
      dropletFollowID = -1;
      if (dropletFollowReadback) dropletFollowReadback.reset();
      const infoCanvas = getDropletInfoCanvas();
      if (infoCanvas)
        infoCanvas.style.display = 'none';
      return;
    }

    // log data of all the droplets within the brush
    let tempDroplets = new Float32Array(valsPerDroplet * NUM_DROPLETS);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, precipitationEven ? precipVertexBuffer_0 : precipVertexBuffer_1); // x, y, water, ice, density
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, tempDroplets);

    console.log(' ');
    console.log(' ');
    console.log('DROPLETS:-----------------------------------------');
    console.log(' ');

    let numInBrush = 0;
    let duplicates = 0;

    for (let n = 0; n < NUM_DROPLETS; n++) {
      let i = n * valsPerDroplet;
      let X = tempDroplets[i + 0];
      let Y = tempDroplets[i + 1];
      let x = (X + 1.0) / 2.0;
      let y = (Y + 1.0) / 2.0;
      let water = tempDroplets[i + 2];
      let ice = tempDroplets[i + 3];
      let density = tempDroplets[i + 4];

      let dx = (mouseXinSim - x) * sim_aspect;
      let dy = mouseYinSim - y;
      let dist = Math.sqrt(dx * dx + dy * dy);

      if (dist < guiControls.brushSize / 2.0 / sim_res_y && water >= 0) { // if droplet is within the brush and active
        console.log('n:', n);
        console.log('x:', x);
        console.log('y:', y);
        console.log('water:', water);
        console.log('Ice:', ice);
        console.log('Density:', density);
        console.log(' ');
        numInBrush++;


        if (numInBrush == 1) { // first droplet found
          dropletFollowID = n;
          const infoCanvas = getDropletInfoCanvas();
          if (infoCanvas)
            infoCanvas.style.display = 'block';
        }
      }
      /*
        // check for duplicates. Very slow!
        if (n < NUM_DROPLETS - 1) {
          for (let d = n + 1; d < NUM_DROPLETS; d++) {
            let j = d * valsPerDroplet;
            if (X == tempDroplets[j + 0] && Y == tempDroplets[j + 1]) {
              duplicates++;
              break;
            }
          }
        }
      */
    }
    console.log(NUM_DROPLETS, 'total droplets. ', numInBrush, 'droplets logged. ', duplicates, ' duplicates found');


    // dropletFollowMode = true;
  }


  function applyDropletFollowSample(sample)
  {
    if (!sample || sample.droplet !== dropletFollowID)
      return;
    const dropletInfo = sample.values;
    const x = (dropletInfo[0] + 1.0) / 2.0;
    const y = (dropletInfo[1] + 1.0) / 2.0;
    cam.setPosition(-x * 2.0 + 1.0, -y * 2.0 * (sim_res_y / sim_res_x) + (sim_res_y / sim_res_x));

    const infoCanvas = getDropletInfoCanvas();
    if (infoCanvas && !dropletInfoCanvasCtx)
      dropletInfoCanvasCtx = infoCanvas.getContext('2d');

    const ctx = dropletInfoCanvasCtx;
    if (ctx) {
      ctx.clearRect(0, 0, infoCanvas.width, infoCanvas.height);
      ctx.fillStyle = '#00000055';
      ctx.fillRect(0, 0, infoCanvas.width, infoCanvas.height);

      ctx.fillStyle = '#FF0000';
      ctx.fillRect(0, 0, 2, 2);

      ctx.font = '15px "Segoe UI", Tahoma, sans-serif';
      ctx.fillStyle = '#00AAFF';
      ctx.fillText('Water: ' + dropletInfo[2].toFixed(2), 0, 15);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText('Ice     : ' + dropletInfo[3].toFixed(2), 0, 30);
      ctx.fillStyle = '#00FF00';
      ctx.fillText('Dens : ' + dropletInfo[4].toFixed(2), 0, 45);
    }
  }


  function pollDropletFollow()
  {
    if (dropletFollowID < 0 || !dropletFollowReadback || !dropletFollowReadback.hasPending())
      return;
    // This runs at the top of draw(), before this frame submits GPU work. The
    // frame-fence state therefore describes the queue that the download would
    // actually flush, unlike a harvest at the end of the rendered frame.
    const sample = dropletFollowReadback.poll(precipitationBufferGeneration, gpuDownloadsDeferred());
    applyDropletFollowSample(sample);
  }

  if (initialRainDrops) {
    rainDrops = initialRainDrops;
  } else {
    initRainDrops();
  }

  setupPrecipitationBuffers();

  function applyRequestedAtmosphereReset()
  {
    if (!atmosphereResetRequested || SETUP_MODE || graphicsContextLost)
      return;
    atmosphereResetRequested = false;

    // Invalidate every CPU snapshot that described the pre-reset atmosphere.
    // The next simulation frame will request fresh samples from the new state.
    lightningReadbackGeneration++;
    clearGpuFrameFences();
    // Cancel the actual fences as well as changing their generation. Otherwise
    // a completed pre-reset PBO can be harvested after the new atmosphere has
    // already been rendered, or a new request can be blocked by the old one.
    lightningReadback.reset();
    manualLightningReadback.reset();
    manualLightningReadbackPending = false;
    lightningEventGate.reset(lightningReadbackGeneration);
    precipitationCountReadback.reset();
    if (dropletFollowReadback) dropletFollowReadback.reset();
    resetWeatherBalloonReadback();
    resetTerrainColumnReadbacks();
    soundSystem?.resetAmbientReadback?.();
    const cancelBatch = (target) => {
      const batch = target && target.batch;
      if (!batch) return;
      if (batch.sync) gl.deleteSync(batch.sync);
      for (const pack of batch.packs || [])
        if (!pack.reusable) gl.deleteBuffer(pack.pbo);
      target.batch = null;
    };
    cancelBatch(tornadoScanReadback);
    cancelBatch(stormLabelScanReadback);
    cancelBatch(tornadoSteerReadback);
    cancelBatch(weatherStationReadback);
    if (tornadoDamageBatch) {
      gl.deleteSync(tornadoDamageBatch.sync);
      tornadoDamageBatch = null;
    }
    if (tornadoDamageTargets) {
      gl.deleteBuffer(tornadoDamageTargets.pbo);
      gl.deleteFramebuffer(tornadoDamageTargets.framebuffer);
      gl.deleteTexture(tornadoDamageTargets.texture);
      tornadoDamageTargets = null;
    }
    tornadoDamageLastIter = -Infinity;
    if (capeHoverReadback.batch) {
      gl.deleteSync(capeHoverReadback.batch.sync);
      gl.deleteBuffer(capeHoverReadback.batch.pbo);
      capeHoverReadback.batch = null;
      capeHoverReadback.pbo = null;
    }
    if (tornadoGate) tornadoGate.reset();
    if (typeof resetTornadoScanPool === 'function') resetTornadoScanPool();
    if (typeof resetTornadoSteerPool === 'function') resetTornadoSteerPool();
    if (typeof resetStationReadbackPool === 'function') resetStationReadbackPool();
    if (typeof resetGeneratorRodReadback === 'function') resetGeneratorRodReadback();
    resetDrawGateQueries();

    // Terrain-bound equipment and stations stay; moving weather does not.
    tornadoes = [];
    activeStormCells = [];
    activeMicrobursts = [];
    severeWeatherEvents = [];
    severeWeatherVersion++;
    updateSevereWeatherStatus();
    pendingArtificialLightning.length = 0;
    resetFireworks();
    fireworkShakeStartTimeMs = -1;
    manualLightningActiveUntil = -1;
    artificialLightningStatus.status = 'Ready';
    stopFixedLightningSchedule();
    for (const balloon of weatherBalloons)
      balloon.destroy();
    weatherBalloons = [];
    lastTornadoScanIteration = -1e9;
    lastStormScanIteration = -1e9;
    lastTornadoGenesisIteration = -1e9;
    lastLightningSlotIter = -1e9;
    lightningRenderStateCleared = true;
    precipFeedbackCleared = true;
    precipToolForcedUntil = 0;
    severePrecipForcedUntil = 0;
    lastPrecipBrushActive = -1;
    lightningDataSrc = 0;

    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const previousProgram = gl.getParameter(gl.CURRENT_PROGRAM);
    const previousViewport = gl.getParameter(gl.VIEWPORT);
    const previousActiveTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, sim_res_x, sim_res_y);
    gl.useProgram(resetAtmosphereProgram);

    // Ping-pong once in each direction. Both buffers then contain the same
    // reset state, so the next advection/boundary iteration cannot resurrect
    // an older atmosphere from the other texture.
    for (let pass = 0; pass < 2; pass++) {
      const source = pass === 0 ? 1 : 0;
      const destination = 1 - source;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source === 0 ? baseTexture_0 : baseTexture_1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, source === 0 ? waterTexture_0 : waterTexture_1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, source === 0 ? wallTexture_0 : wallTexture_1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, destination === 0 ? frameBuff_0 : frameBuff_1);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // Drop particles and their feedback/accumulation targets as well as the
    // continuous fields. Reinitializing both droplet buffers avoids a stale
    // rain streak surviving the atmospheric reset.
    initRainDrops();
    setupPrecipitationBuffers();
    gl.bindFramebuffer(gl.FRAMEBUFFER, precipitationFeedbackFrameBuff);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    const zero = new Float32Array(4);
    gl.clearBufferfv(gl.COLOR, 0, zero);
    gl.clearBufferfv(gl.COLOR, 1, zero);
    gl.clearBufferfv(gl.COLOR, 2, zero);

    // Slot and illumination textures are separate from the fluid ping-pong
    // buffers. Clear them explicitly; changing only the CPU flags would let a
    // stale slot render once more after the reset.
    const clearFloatTarget = (framebuffer, attachmentCount = 1) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.drawBuffers(Array.from({length : attachmentCount}, (_, i) => gl.COLOR_ATTACHMENT0 + i));
      for (let i = 0; i < attachmentCount; i++)
        gl.clearBufferfv(gl.COLOR, i, zero);
    };
    for (const framebuffer of lightningDataFrameBuffs)
      clearFloatTarget(framebuffer);
    clearFloatTarget(lightningRenderStateFrameBuff);
    clearFloatTarget(lightningActiveFrameBuff);
    if (lightningDetailBoundsReady)
      clearFloatTarget(lightningDetailBoundsFrameBuff);
    clearFloatTarget(lightFrameBuff_0, 2);
    clearFloatTarget(lightFrameBuff_1, 2);
    clearFloatTarget(tornadoGateFrameBuff);

    gl.activeTexture(previousActiveTexture);
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    gl.useProgram(previousProgram);
    gl.viewport(previousViewport[0], previousViewport[1], previousViewport[2], previousViewport[3]);
    gl.bindVertexArray(fluidVao);
  }


  /*

  TEXTURE DESCRIPTIONS

  base texture: RGBA32F
  [0] = Horizontal velocity                              -1.0 to 1.0
  [1] = Vertical   velocity                              -1.0 to 1.0
  [2] = Pressure                                          >= 0
  [3] = Temperature in air, indicator in wall

  water texture: RGBA32F
  [0] = total water                                        >= 0
  [1] = cloud water                                        >= 0
  [2] = precipitation in air, moisture in surface          >= 0
  [3] = smoke/dust in air, snow in surface                 >= 0 for smoke/dust
  0 to 100 for snow

  wall texture: RGBA8I
  [0] walltype
  [1] manhattan distance to nearest wall                   0 to 127
  [2] height above/below ground. Surface = 0               -127 to 127
  [3] vegetation                                           0 to 127     grass from 0 to 50, trees from 50 to 127

  lighting texture: RGBA32F
  [0] sunlight                                             0 to 1.0
  [1] net heating effect of IR + sun absorbed by smoke
  [2] IR coming down                                       >= 0
  [3] IR going  up                                         >= 0

  */

  const baseTexture_0 = gl.createTexture();
  const baseTexture_1 = gl.createTexture();
  const waterTexture_0 = gl.createTexture();
  const waterTexture_1 = gl.createTexture();
  const wallTexture_0 = gl.createTexture();
  const wallTexture_1 = gl.createTexture();

  // Two RGBA texels per persistent severe-weather event. Keeping this tiny
  // table on the GPU avoids a large uniform array and lets every boundary
  // variant use exactly the same forcing path.
  const severeWeatherDataTexture = gl.createTexture();
  const severeWeatherDataBuffer = new Float32Array(MAX_SEVERE_WEATHER * 2 * 4);
  let severeWeatherUploadedVersion = -1;
  gl.activeTexture(gl.TEXTURE14);
  gl.bindTexture(gl.TEXTURE_2D, severeWeatherDataTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, MAX_SEVERE_WEATHER * 2, 1, 0, gl.RGBA, gl.FLOAT, severeWeatherDataBuffer);

  const curlTexture = gl.createTexture();
  const vortForceTexture = gl.createTexture();

  const lightTexture_0 = gl.createTexture();
  const lightTexture_1 = gl.createTexture();
  const precipitationFeedbackTexture = gl.createTexture();
  const precipitationDepositionTexture = gl.createTexture();
  const rainDepositionAccumulationTexture = gl.createTexture();
  const zeroColorClearValue = new Float32Array(4);
  // Lightning slot array: one texel per strike (position, start iteration,
  // intensity). A strike owns its slot for its whole animation, so a newer
  // strike can never interrupt one that is still flashing. Two textures are
  // ping-ponged because the slot manager samples the previous state while it
  // writes the next one (sampling and rendering the same texture in one draw
  // is a feedback loop). Keep numLightningSlots in sync with LIGHTNING_SLOTS
  // in shaders/common.glsl.
  const numLightningSlots = 6;
  const START_ITERNUM_INDEX = 2; // matches #define START_ITERNUM in shaders/common.glsl
  const lightningDataTextures = [gl.createTexture(), gl.createTexture()];
  const lightningRenderStateTexture = gl.createTexture();
  let lightningDataSrc = 0; // index of the slot array that is currently valid

  // Static texures:
  const noiseTexture = gl.createTexture();
  const A380Texture = gl.createTexture();
  const A380_R_Texture = gl.createTexture();
  const A380GearTexture = gl.createTexture();
  const surfaceTextureMap = gl.createTexture();
  const colorScalesTexture = gl.createTexture();

  const lightningTextures = [];
  /*
   * How many bolt artworks to keep resident, and how the app decides.
   *
   * One 2500 x 5000 RG8 tile uses 25 MB for its base and roughly 33.3 MB
   * including mips. Two provide variety while limiting GPU memory pressure.
   * If a graphics context is lost, the next load uses one tile instead.
   */
  const lightningTileMemoryKey = 'lightningTileBudget';
  function readLightningTileBudget()
  {
    try {
      const stored = parseInt(localStorage.getItem(lightningTileMemoryKey), 10);
      if (Number.isFinite(stored) && stored >= 1 && stored <= 2)
        return stored;
    } catch (error) { /* private mode, storage disabled: the default stands */ }
    return 2;
  }
  // Both fixed tiles remain available on mobile. Mobile decoding scales each
  // source tile down instead of reusing one tile for every strike; the stored
  // budget can still reduce the count after a context-loss memory fallback.
  const mobileArtwork = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
                        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const numLightningTextures = readLightningTileBudget();
  const originalBoltBottomUs = new Float32Array(numLightningTextures).fill(0.5);
  // Per tile: where its trunk runs, for the variants other than ordinary CG (zero until made).
  const lightningPaths = Array.from({length : numLightningTextures}, () => new Float32Array(512));



  frameBuff_0 = gl.createFramebuffer(); // global for weather stations
  const frameBuff_1 = gl.createFramebuffer();
  wallFrameBuff = frameBuff_1;
  // Velocity only writes base; a separate FBO avoids sampling a wall texture
  // that is also attached to its draw framebuffer (WebGL feedback loop).
  const velocityFrameBuff = gl.createFramebuffer();

  const curlFrameBuff = gl.createFramebuffer();
  const vortForceFrameBuff = gl.createFramebuffer();

  lightFrameBuff_0 = gl.createFramebuffer();
  const lightFrameBuff_1 = gl.createFramebuffer();
  precipitationFeedbackFrameBuff = gl.createFramebuffer();
  const lightningDataFrameBuffs = [gl.createFramebuffer(), gl.createFramebuffer()];
  const lightningRenderStateFrameBuff = gl.createFramebuffer();
  const lightningActiveFrameBuff = gl.createFramebuffer();
  const lightningDetailBoundsFrameBuff = gl.createFramebuffer();
  // 1 x 1 "is any strike animating right now?" flag, refreshed by a tiny pass
  // after the render-state pass each frame. The full-screen scene shader
  // samples it to skip the six-tap per-pixel slot scan when the sky is quiet.
  // Initialised to 255 (active) so the first frames behave exactly like the
  // unconditional scan until the flag pass runs.
  const lightningActiveTexture = gl.createTexture();
  const lightningDetailBoundsTexture = gl.createTexture();
  let lightningDetailBoundsReady = false;
  const tornadoGateFrameBuff = gl.createFramebuffer();
  const tornadoGateTexture = gl.createTexture();

  let lastSuperboltCheckIteration = 0;
  let lightningReadbackGeneration = 0;
  let superboltCheckFrame = 0;
  let lastSuperboltShakeIteration = 0;
  let lastOrdinaryShakeIteration = 0;
  let ordinaryShakeStartTimeMs = -1;
  let ordinaryShakePhaseSeed = 0;
  let superboltShakeStartTimeMs = -1;
  let superboltShakePhaseSeed = 0;
  let lastHyperboltShakeIteration = 0;
  let hyperboltShakeStartTimeMs = -1;
  let hyperboltShakePhaseSeed = 0;
  let fireworkShakeStartTimeMs = -1;
  let fireworkShakePhaseSeed = 0;

  let bloomQuery = null;
  let bloomQueryPending = false;
  let lightActQuery = null;
  let lightActQueryPending = false;
  let lightningActiveDetected = false;
  // The lightning-active probe answers once every four frames (gpuProbeDue slot 1), and a
  // flash's own return strokes make it flicker. Each answer used to be applied literally,
  // which flipped the scene pass between one and four colour attachments several times
  // *inside one strike*: every flip is a draw-buffer/attachment change, i.e. a new driver
  // pipeline configuration for the whole-scene pass, and those reconfigurations are the
  // expensive part of a strike that no per-pass GPU timer shows. The state is held for a
  // just long enough to cover one full four-frame probe cycle instead, so a strike costs
  // one transition in and one out without paying for seven idle MRT frames after it ends.
  const LIGHTNING_COVERAGE_HOLD_FRAMES = GPU_PROBE_SLOTS;
  let lightningCoverageHold = 0;
  let lightningCoverageOn = false;
  const strikeFrameStats = {
    strikes : 0,
    frames : 0,
    frameIntervalMaxMs : 0,
    coverageTransitions : 0,
    coverageAllocMs : 0
  };
  let lastStrikeFrameNum = -1;
  const STRIKE_FRAME_WINDOW = 10;
  let precipQuery = null;
  let precipQueryPending = false;
  let precipFeedbackActiveDetected = true;
  let drawGateQuerySupported = typeof gl.createQuery === 'function';
  function resetDrawGateQueries()
  {
    if (bloomQuery) gl.deleteQuery(bloomQuery);
    if (lightActQuery) gl.deleteQuery(lightActQuery);
    if (precipQuery) gl.deleteQuery(precipQuery);
    bloomQuery = lightActQuery = precipQuery = null;
    bloomQueryPending = false;
    lightActQueryPending = false;
    precipQueryPending = false;
    lightningActiveDetected = false;
    lightningCoverageHold = 0;
    bloomDetectedBright = false;
    bloomPyramidFrameNum = -1;
    precipFeedbackActiveDetected = true;
  }

  // Set up Textures
  async function setupTextures()
  {
    lightningReadbackGeneration++;
    clearGpuFrameFences();
    resetTerrainColumnReadbacks();
    soundSystem?.resetAmbientReadback?.();
    tornadoMaxSurfaceRow = -1;
    if (tornadoGate) tornadoGate.reset();
    if (typeof resetTornadoScanPool === 'function') resetTornadoScanPool();
    if (typeof resetTornadoSteerPool === 'function') resetTornadoSteerPool();
    if (typeof resetStationReadbackPool === 'function') resetStationReadbackPool();
    if (typeof resetGeneratorRodReadback === 'function') resetGeneratorRodReadback();
    if (typeof soundingGraph !== 'undefined' && soundingGraph && typeof soundingGraph.reset === 'function')
      soundingGraph.reset();
    ambientLightDirty = true;
    ordinaryShakeStartTimeMs = -1;
    superboltShakeStartTimeMs = -1;
    hyperboltShakeStartTimeMs = -1;
    fireworkShakeStartTimeMs = -1;
    pendingArtificialLightning.length = 0;
    resetFireworks();
    stopFixedLightningSchedule();
    artificialLightningStatus.status = 'Ready';
    manualLightningActiveUntil = -1;
    precipFeedbackCleared = false;
    lastPrecipBrushActive = -1;
    lastLightningSlotIter = -1e9;
    lightningRenderStateCleared = false;
    lightningRenderStateRodVersion = -1;
    hasFireOrBuiltWalls = false;
    fireOrBuiltTransient = false;
    hasUrbanIndusWalls = false;
    hasRunwayWalls = false;
    bloomDetectedBright = false;
    bloomPyramidFrameNum = -1;
    if (typeof resetDrawGateQueries === 'function') resetDrawGateQueries();
    if (initialWallTex != null) {
      if (initialWorldFlags) {
        hasFireOrBuiltWalls = initialWorldFlags.hasFireOrBuiltWalls;
        hasUrbanIndusWalls = initialWorldFlags.hasUrbanIndusWalls;
        hasRunwayWalls = initialWorldFlags.hasRunwayWalls;
      } else {
        // Compatibility fallback for hosts without Web Workers. The normal save
        // path scans this large wall array in the inflation worker instead.
        for (let k = 0; k < initialWallTex.length; k += 4) {
          if (initialWallTex[k + 1] !== 0)
            continue;
          const wt = initialWallTex[k];
          if (wt === 3) {
            hasFireOrBuiltWalls = true;
          } else if (wt === 4 || wt === 6) {
            hasFireOrBuiltWalls = true;
            hasUrbanIndusWalls = true;
          } else if (wt === 5) {
            hasFireOrBuiltWalls = true;
            hasRunwayWalls = true;
          }
        }
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, baseTexture_0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, gl.FLOAT, initialBaseTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    //	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);


    gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, gl.FLOAT, initialBaseTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    //	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);


    gl.bindTexture(gl.TEXTURE_2D, waterTexture_0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, gl.FLOAT, initialWaterTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    //	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);


    gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, gl.FLOAT, initialWaterTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    //	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);


    gl.bindTexture(gl.TEXTURE_2D, wallTexture_0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8I, sim_res_x, sim_res_y, 0, gl.RGBA_INTEGER, gl.BYTE, initialWallTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    //  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);


    gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8I, sim_res_x, sim_res_y, 0, gl.RGBA_INTEGER, gl.BYTE, initialWallTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    // gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);


    lastSaveTime = new Date();
  }

  // Awaited: the image uploads used to happen in the background, so a failed
  // image meant silent zero-filled textures (and an unhandled rejection)
  // instead of an error the player could see.
  await setupTextures();

  createAmbientLightFBOs();
  capeColumnFBO = new FBO(sim_res_x, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);

  // Set up Framebuffers


  gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, baseTexture_0, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, waterTexture_0, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, wallTexture_0, 0);


  gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, baseTexture_1, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, waterTexture_1, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, wallTexture_1, 0);

  gl.bindFramebuffer(gl.FRAMEBUFFER, velocityFrameBuff);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, baseTexture_1, 0);


  gl.bindTexture(gl.TEXTURE_2D, curlTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, sim_res_x, sim_res_y, 0, gl.RED, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  gl.bindFramebuffer(gl.FRAMEBUFFER, curlFrameBuff);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, curlTexture,
                          0); // attach the texture as the first color attachment


  gl.bindTexture(gl.TEXTURE_2D, vortForceTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, sim_res_x, sim_res_y, 0, gl.RG, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  gl.bindFramebuffer(gl.FRAMEBUFFER, vortForceFrameBuff);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, vortForceTexture, 0);

  gl.bindTexture(gl.TEXTURE_2D, lightTexture_0);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, gl.FLOAT,
                null);                                               // HALF_FLOAT before, but problems with acuracy
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); // LINEAR
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T,
                   gl.CLAMP_TO_EDGE); // prevent light from shining trough at bottem or top

  gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lightTexture_0, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, emittedLightFBO.texture, 0);


  gl.bindTexture(gl.TEXTURE_2D, lightTexture_1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);    // LINEAR
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); // prevent light from shining trough at bottem or top

  gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_1);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lightTexture_1, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, emittedLightFBO.texture, 0);

  // RGBA32F allocated with null storage is undefined until first written. The
  // setup preview can render before the lighting pass has populated both ping-
  // pong targets; stale driver memory then appears as thin red horizon streaks
  // and glows along the terrain edge. Initialize both feedback surfaces (and
  // the shared emitted-light attachment) explicitly before any preview draw.
  gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  gl.clearBufferfv(gl.COLOR, 0, new Float32Array([0, 0, 0, 0]));
  gl.clearBufferfv(gl.COLOR, 1, new Float32Array([0, 0, 0, 0]));
  gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_1);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  gl.clearBufferfv(gl.COLOR, 0, new Float32Array([0, 0, 0, 0]));
  gl.clearBufferfv(gl.COLOR, 1, new Float32Array([0, 0, 0, 0]));

  const precipFixedInternalFormat = precipitationFixed ? gl[precipitationFixed.internalFormat] : gl.RGBA32F;
  const precipFixedType = precipitationFixed ? gl[precipitationFixed.type] : gl.FLOAT;
  gl.bindTexture(gl.TEXTURE_2D, precipitationFeedbackTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, precipitationFixed ? precipFixedInternalFormat : gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, precipitationFixed ? precipFixedType : gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  gl.bindTexture(gl.TEXTURE_2D, precipitationDepositionTexture);
  // RGBA on every path: the passthrough fragment shader writes four defined components
  // (extra components are dropped by GPUs whose attachments are narrower, and kept on RGBA)
  gl.texImage2D(gl.TEXTURE_2D, 0, precipitationFixed ? precipFixedInternalFormat : gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, precipitationFixed ? precipFixedType : gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  gl.bindTexture(gl.TEXTURE_2D, rainDepositionAccumulationTexture);
  // RGBA on every path for the same reason (the gauge only consumes R)
  gl.texImage2D(gl.TEXTURE_2D, 0, precipitationFixed ? precipFixedInternalFormat : gl.RGBA32F, sim_res_x, sim_res_y, 0, gl.RGBA, precipitationFixed ? precipFixedType : gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  gl.bindFramebuffer(gl.FRAMEBUFFER, precipitationFeedbackFrameBuff);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, precipitationFeedbackTexture, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, precipitationDepositionTexture, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, rainDepositionAccumulationTexture, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw new Error('Precipitation framebuffer is not supported at this simulation resolution.');
  gl.clearBufferfv(gl.COLOR, 0, zeroColorClearValue);
  gl.clearBufferfv(gl.COLOR, 1, zeroColorClearValue);
  gl.clearBufferfv(gl.COLOR, 2, zeroColorClearValue);

  for (let i = 0; i < 2; i++) {
    gl.bindTexture(gl.TEXTURE_2D, lightningDataTextures[i]);
    // Row 0: (groundX, originY, startIterNum, intensity); Row 1: (originX, type, targetY, superbolt flag)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, numLightningSlots, 2, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, lightningDataFrameBuffs[i]);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lightningDataTextures[i], 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    // all slots idle
    gl.clearBufferfv(gl.COLOR, 0, zeroColorClearValue);
  }

  // Render-only strike state: six rows of float32 values per slot. Rows 0–3
  // retain the timeline and shape data; row 4 is a conservative channel AABB
  // used to cull full-screen channel work without changing broad illumination.
  // Row 5 caches the Planck RGB colour and variant glow once per strike. Keeping
  // this tiny row separate from the shape rows preserves the existing state
  // layout and lets full-screen scene/illumination shaders avoid repeating the
  // temperature-to-colour conversion and glow selection for every pixel.
  // The pass reads the current slot texture and never changes the simulation or slots.
  gl.bindTexture(gl.TEXTURE_2D, lightningRenderStateTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, numLightningSlots, 6, 0, gl.RGBA, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, lightningRenderStateFrameBuff);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lightningRenderStateTexture, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  // Null float storage is undefined until written. Start with an all-zero state
  // so bounds, colour and every compatibility fallback are deterministic.
  gl.clearBufferfv(gl.COLOR, 0, zeroColorClearValue);

  gl.bindTexture(gl.TEXTURE_2D, lightningActiveTexture);
  // Start with all slots enabled until the first active-gate pass publishes a bound.
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 6, 0, 255]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, lightningActiveFrameBuff);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lightningActiveTexture, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

  // The optional bounds target is deliberately separate from the active/event
  // target. Mixing RGBA8 and RGBA32F attachments can change the event gate's
  // draw-buffer state, and the two passes have different lifecycles.
  gl.bindTexture(gl.TEXTURE_2D, lightningDetailBoundsTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, lightningDetailBoundsFrameBuff);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lightningDetailBoundsTexture, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  lightningDetailBoundsReady = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  if (lightningDetailBoundsReady)
    gl.clearBufferfv(gl.COLOR, 0, zeroColorClearValue);
  // Leave the original target in its known single-attachment state for the
  // lightning event query and every other existing consumer.
  gl.bindFramebuffer(gl.FRAMEBUFFER, lightningActiveFrameBuff);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

  gl.bindTexture(gl.TEXTURE_2D, tornadoGateTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sim_res_x, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, tornadoGateFrameBuff);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tornadoGateTexture, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

  // Load images together so one request does not delay the rest.
  let [
    noiseImage,
    airplaneImage,
    airplaneReversedImage,
    airplaneGearImage,
    surfaceTextureImage,
    colorScalesImage
  ] = await Promise.all([
    'resources/img/noise_texture.jpg',
    'resources/img/A380.png',
    'resources/img/A380_R.png',
    'resources/img/A380_gear.png',
    'resources/img/surfaceTextureMap-2048.png',
    'resources/img/ColorScales.png'
  ].map(url => loadImage(url)));

  gl.bindTexture(gl.TEXTURE_2D, noiseTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, noiseImage.width, noiseImage.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, noiseImage);

  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  configureLightningAnisotropy(gl);

  // gl.texParameteri(
  //     gl.TEXTURE_2D, gl.TEXTURE_WRAP_S,
  //     gl.REPEAT);  // default, so no need to set
  // gl.texParameteri(
  //     gl.TEXTURE_2D, gl.TEXTURE_WRAP_T,
  //     gl.REPEAT);  // default, so no need to set

  gl.bindTexture(gl.TEXTURE_2D, A380Texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, airplaneImage.width, airplaneImage.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, airplaneImage);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); // LINEAR_MIPMAP_LINEAR
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);            // CLAMP_TO_EDGE
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);            // REPEAT
                                                                                   // NEAREST_MIPMAP_LINEAR create weird effects

  gl.bindTexture(gl.TEXTURE_2D, A380_R_Texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, airplaneReversedImage.width, airplaneReversedImage.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, airplaneReversedImage);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); // LINEAR_MIPMAP_LINEAR
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);            // CLAMP_TO_EDGE
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);            // REPEAT

  gl.bindTexture(gl.TEXTURE_2D, A380GearTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, airplaneGearImage.width, airplaneGearImage.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, airplaneGearImage);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); // LINEAR_MIPMAP_LINEAR
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);            // CLAMP_TO_EDGE
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);            // REPEAT

  /*
   * The surface texture map is uploaded at half its authored size.
   *
   * The file is 4096 x 2560 - five ground surfaces stacked vertically, 4096 x 512
   * each - which as RGBA8 is **42 MB of texture**: four times a bolt tile, and the
   * second largest allocation in the app after the simulation's own float textures.
   * It is a tiling detail map, so its finest features are fractions of a metre
   * across on a 40 m simulation cell, and the texture is sampled by `surfaceTexture()`
   * as ground colour rather than as resolved geometry: the top octave of it lands on
   * less than a screen pixel at any camera the app allows. Uploading it at
   * 2048 x 1280 costs 10.5 MB and paints the same surfaces.
   */
  function uploadSurfaceTextureMap(image)
  {
    const targetWidth = 2048;
    if (image.width <= targetWidth) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      return;
    }
    const scale = Math.min(1, targetWidth / image.width);
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) { // no 2d context: fall back to the full-size upload rather than nothing
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      return;
    }
    context.drawImage(image, 0, 0, width, height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  }

  gl.bindTexture(gl.TEXTURE_2D, surfaceTextureMap);
  uploadSurfaceTextureMap(surfaceTextureImage);
  // Original Niels747 filtering: LINEAR min/mag with no mipmap chain, preserving
  // the crisp treeline silhouette without mipmap-averaged alpha dropout.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);        // horizontal
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); // vertical


  gl.bindTexture(gl.TEXTURE_2D, colorScalesTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, colorScalesImage.width, colorScalesImage.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, colorScalesImage);
  // gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); // horizontal
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); // vertical

  /*
   * Every picture above has been uploaded, and none of them is read again - so the
   * decodes are dropped now rather than whenever the collector gets round to them.
   * The surface map alone is 4096 x 2560 RGBA, 42 MB of decoded image held by the
   * page for the rest of the session; on a machine whose graphics memory is shared
   * with system RAM, that is the kind of thing that decides whether the tab survives
   * the load.
   */
  noiseImage = airplaneImage = airplaneReversedImage = airplaneGearImage = surfaceTextureImage = colorScalesImage = null;


  function findBoltBottomU(artwork, channel = 0)
  {
    const { width, height, data } = artwork;
    if (!data || width <= 0 || height <= 0)
      return 0.5;
    let weightedSum = 0;
    let totalWeight = 0;
    const startRow = Math.max(0, height - 16);
    for (let y = startRow; y < height; y++) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        const val = data[(rowOffset + x) * 2 + channel];
        if (val >= 200) {
          const w = val - 199;
          weightedSum += ((x + 0.5) / width) * w;
          totalWeight += w;
        }
      }
    }
    return totalWeight > 0 ? clamp(weightedSum / totalWeight, 0.05, 0.95) : 0.5;
  }

  /*
   * Bolt artwork goes up in bands, not in one call.
   *
   * A tile is 1600 x 3200 RG8 on a phone and 2500 x 5000 on a desktop: 5 to 12.5 MB
   * of pixels. Uploading that in a single texImage2D from a JS array, then building
   * the whole mip chain with generateMipmap, is tens of milliseconds. It also does
   * not happen inside draw(): the artwork arrives as its own task between two
   * animation frames, so no profiler section and no CPU timer can attribute it,
   * and what the user sees is "a lag spike every few seconds" for as long as the
   * tiles are still arriving.
   *
   * So: allocate the full-size texture with no data, then pour it in one band per
   * rendered frame (LIGHTNING_UPLOAD_BAND_BYTES at a time), and only build the mips
   * and mark the tile ready when the last band has landed. The display clamps to the
   * newest *ready* tile, so a half-filled texture is never sampled, and the total
   * cost is unchanged - it is simply spread over ~20 frames instead of landing on
   * one.
   */
  const LIGHTNING_UPLOAD_BAND_BYTES = 262144;
  let pendingLightningUpload = null;

  function generateLightningTexture(i, artwork)
  {
    originalBoltBottomUs[i] = Number.isFinite(artwork.bottomU) ? artwork.bottomU : findBoltBottomU(artwork, 1);
    lightningPaths[i].set(artwork.path);
    // RG: upstream return coverage and raw leader intensity; no legacy art.
    gl.bindTexture(gl.TEXTURE_2D, lightningTextures[i]);
    // Allocate the whole level without touching a single byte: no copy, no mip work.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, artwork.width, artwork.height, 0, gl.RG, gl.UNSIGNED_BYTE, null);
    const rowBytes = artwork.width * 2;
    pendingLightningUpload = {
      index : i,
      artwork,
      rowBytes,
      bandRows : Math.max(1, Math.floor(LIGHTNING_UPLOAD_BAND_BYTES / rowBytes)),
      nextRow : 0
    };
  }

  // One band per frame. Returns true when a band was uploaded, so a caller can tell
  // whether an upload is still in progress.
  function pumpLightningTextureUpload()
  {
    const job = pendingLightningUpload;
    if (!job)
      return false;
    const {artwork, rowBytes, bandRows} = job;
    const rows = Math.min(bandRows, artwork.height - job.nextRow);
    gl.bindTexture(gl.TEXTURE_2D, lightningTextures[job.index]);
    // Use tight packing for any artwork width. Restore shared unpack state afterwards.
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, job.nextRow, artwork.width, rows, gl.RG, gl.UNSIGNED_BYTE,
                     artwork.data.subarray(job.nextRow * rowBytes, (job.nextRow + rows) * rowBytes));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    job.nextRow += rows;
    if (job.nextRow < artwork.height)
      return true;
    // Mips filter thin channels to the actual HDR pixel footprint at each zoom.
    // The RG8 mip chain costs roughly 33.3 MB per desktop bolt.
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    configureLightningAnisotropy(gl);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    lightningTexturesReady = job.index + 1;
    pendingLightningUpload = null;
    return true;
  }


  /*
   * Lightning artwork is loaded one fixed tile at a time, only when it is needed.
   * The normal path decodes a bundled PNG; the legacy worker is only a fallback.
   * This avoids the old loading-screen hitch from drawing two 2500 x 5000 canvases
   * and uploading their pixels during shader compilation.
   *
   * So: one artwork load/upload at a time, never while the loading screen is still
   * up, at least a second apart, and never more than numLightningTextures of them.
   * The display clamps to the newest ready tile (see the draw loop), so a bolt is
   * never invisible while the artwork is still catching up.
   */
  let lightningTexturesReady = 0;        // tiles 0 .. ready-1 are filled
  let lightningTextureWorkerBusy = false; // one artwork load/upload at a time
  let lightningTextureLastStart = 0;
  let lightningTextureFailures = 0;
  let preGeneratedLightningManifestPromise = null;

  /*
   * All variants share two fixed, pre-rendered bolt tiles. The PNGs contain the
   * same RG channels as the worker output; artwork.json also carries the trunk
   * path and bottom position so no path reconstruction is needed at runtime.
   * The legacy worker remains only as a fallback for a missing/corrupt asset.
   */
  function nextLightningJob()
  {
    if (lightningTexturesReady >= numLightningTextures)
      return null;
    if (lightningTexturesReady < 1)
      return {kind : 'bolt', index : 0};
    if (lightningTexturesReady < numLightningTextures)
      return {kind : 'bolt', index : lightningTexturesReady};
    return null;
  }

  function getPreGeneratedLightningManifest()
  {
    if (!preGeneratedLightningManifestPromise) {
      preGeneratedLightningManifestPromise = fetch('resources/lightning/artwork.json?v=2026-12-26.95')
        .then(response => {
          if (!response.ok)
            throw new Error(`Lightning artwork manifest returned ${response.status}`);
          return response.json();
        })
        .catch(error => {
          preGeneratedLightningManifestPromise = null;
          throw error;
        });
    }
    return preGeneratedLightningManifestPromise;
  }

  async function loadPreGeneratedLightningArtwork(index)
  {
    const manifest = await getPreGeneratedLightningManifest();
    const entry = manifest && Array.isArray(manifest.tiles) ? manifest.tiles[index] : null;
    if (!entry || !entry.image || !Array.isArray(entry.path) || entry.path.length !== 512)
      throw new Error(`Missing pre-rendered lightning tile ${index}`);
    const image = await loadImage(entry.image + '?v=2026-12-26.95');
    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    let width = entry.width, height = entry.height;
    if (mobileArtwork || width > maxTexture || height > maxTexture) {
      // Scale the finished picture, not the bolt generator. Normalized paths and
      // bottomU therefore remain valid at every artwork resolution.
      if (maxTexture >= 3200) { width = 1600; height = 3200; }
      else { width = 1250; height = 2500; }
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', {willReadFrequently : true});
    if (!context)
      throw new Error('Cannot read pre-rendered lightning pixels');
    context.drawImage(image, 0, 0, width, height);
    const rgba = context.getImageData(0, 0, width, height).data;
    const data = new Uint8Array(width * height * 2);
    for (let i = 0, j = 0; i < data.length; i += 2, j += 4) {
      const alpha = rgba[j + 3] / 255;
      data[i] = Math.round(rgba[j] * alpha);
      data[i + 1] = Math.round(rgba[j + 1] * alpha);
    }
    return {
      width, height, data,
      path : new Float32Array(entry.path),
      bottomU : Number.isFinite(entry.bottomU) ? entry.bottomU : undefined
    };
  }

  function startLightningTextureWorker()
  {
    if (lightningTextureWorkerBusy)
      return;
    if (graphicsContextLost)          // nothing can be uploaded; do not allocate
      return;
    if (lightningTextureFailures >= 4)  // the worker is not coming back; stop asking
      return;
    if (document.hidden)               // nothing to show, nothing to draw
      return;
    if (performance.now() - lightningTextureLastStart < 1000)
      return;                          // one tile a second: this is not what loading is for
    if (pendingLightningUpload)
      return;                          // the previous tile is still going up in bands

    const job = nextLightningJob();
    if (!job)
      return;

    lightningTextureLastStart = performance.now();
    lightningTextureWorkerBusy = true;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      lightningTextureWorkerBusy = false;
    };
    // The function name is retained for the existing startup/draw call sites;
    // the normal path now loads the pre-rendered asset instead of starting a worker.
    loadPreGeneratedLightningArtwork(job.index).then(artwork => {
      if (finished) return;
      if (graphicsContextLost) { finish(); return; }
      try {
        generateLightningTexture(job.index, artwork);
      } catch (error) {
        pendingLightningUpload = null;
        lightningTextureFailures++;
        lightningTextureLastStart = performance.now() + 6000;
        console.error('Lightning artwork upload failed: ' + error.message);
      }
      finish();
    }, error => {
      if (finished) return;
      console.warn('Pre-generated lightning artwork unavailable; using the legacy generator.', error);
      startLegacyLightningTextureWorker(job, finish);
    });
  }

  function startLegacyLightningTextureWorker(job, finish)
  {
    let lightningGeneratorWorker;
    try {
      lightningGeneratorWorker = new Worker('./lightningGenerator.js?v=2026-12-26.95');
    } catch (error) {
      lightningTextureFailures++;
      lightningTextureLastStart = performance.now() + 6000;
      console.error('Lightning artwork generator could not be started: ' + error.message);
      finish();
      return;
    }
    const stop = () => {
      lightningGeneratorWorker.terminate();
      finish();
    };
    lightningGeneratorWorker.onmessage = event => {
      // Starts the banded upload; lightningTexturesReady is bumped by the last band
      // (pumpLightningTextureUpload), so the display never samples a half-filled tile.
      generateLightningTexture(job.index, event.data);
      stop();
    };
    // A worker that dies takes every lightning channel with it - there is nothing
    // else to draw a strike with - so say exactly what happened and where, and say
    // it again when the retries run out. A silent failure here looks like "no
    // lightning", which is a bug report about the wrong file.
    lightningGeneratorWorker.onerror = event => {
      lightningTextureFailures++;
      lightningTextureLastStart = performance.now() + 6000; // back off; do not spin
      console.error('Lightning texture generation failed' +
                    (event.filename ? ` in ${event.filename}:${event.lineno}` : '') + ': ' +
                    (event.message || 'no message'));
      if (lightningTextureFailures >= 4)
        console.error('Lightning artwork could not be generated, so no lightning channel will be drawn.');
      stop();
    };
    // A message the worker could not even decode (a structured-clone failure on the
    // way back, for instance) arrives here rather than in onerror.
    lightningGeneratorWorker.onmessageerror = () => {
      lightningTextureFailures++;
      lightningTextureLastStart = performance.now() + 6000;
      console.error('Lightning artwork could not be transferred out of the worker.');
      stop();
    };

    if (mobileArtwork) {
      if (gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 3200)
        lightningGeneratorWorker.postMessage({width : 1600, height : 3200, logicalScale : 0.64, detail : true});
      else
        lightningGeneratorWorker.postMessage({width : 1250, height : 2500, logicalScale : 0.5, detail : true});
    } else
      lightningGeneratorWorker.postMessage({width : 2500, height : 5000, detail : true});
  }

  const emptyLightningTexturePixel = new Uint8Array([0, 0]);
  for (let i = 0; i < numLightningTextures; i++) {
    lightningTextures[i] = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, lightningTextures[i]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, 1, 1, 0, gl.RG, gl.UNSIGNED_BYTE, emptyLightningTexturePixel);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  }
  // What the display binds while no tile is ready yet. Tile 0 used to serve, because
  // it was the same 1x1 empty pixel until its artwork arrived. Now that a tile is
  // allocated at full size and then filled band by band, tile 0 spends a few frames
  // as uninitialized texture memory, so the empty pixel gets a texture of its own.
  const lightningPlaceholderTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, lightningPlaceholderTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, 1, 1, 0, gl.RG, gl.UNSIGNED_BYTE, emptyLightningTexturePixel);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  // Nothing is generated while the loading screen is up: the first tile is asked
  // for once the simulation is running (see the draw loop), and the rest after it
  // as the strike windows come round.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden)
      startLightningTextureWorker();
  });

  // One line in the console, twelve seconds in, saying which pieces of the lightning
  // pipeline are alive. Two rounds went into "no lightning" with nothing to go on but
  // a blank sky: this says whether the artwork arrived and whether the worker failed,
  // which is the difference between a broken upload and a broken strike.
  setTimeout(() => {
    if (graphicsContextLost)
      return;
    console.info(`Lightning: ${lightningTexturesReady} bolt tile(s)` +
                 (lightningTextureFailures ? `, ${lightningTextureFailures} worker failure(s)` : ''));
    if (lightningTexturesReady === 0)
      console.warn('Lightning: no artwork after twelve seconds, so no channel can be drawn.');
  }, 12000);

  await loadingBar.set(78, 'Preparing render buffers');

  createHdrFBO();

  createBloomFBOs();
  // Only TAA needs a canvas-sized history texture. Motion blur uses a bounded
  // eight-tap shutter and keeps just its previous view, not another full-frame
  // capture texture and copy.
  if (guiControls.temporalAAEnabled)
    createTemporalHistoryTexture();

  var texelSizeX = 1.0 / sim_res_x;
  var texelSizeY = 1.0 / sim_res_y;

  dryLapse = (guiControls.simHeight * guiControls.dryLapseRate) / 1000.0; // total lapse rate from bottem to top of atmosphere


  // generate sounding data for forcing in sim

  var realWorldSounding_T = new Float32Array(504);   // sim_res_y + 1
  var realWorldSounding_W = new Float32Array(504);   // sim_res_y + 1
  var realWorldSounding_Vel = new Float32Array(504); // sim_res_y + 1
  soundingRowsValid = !!(soundingData && soundingData.length > 10);
  if (soundingRowsValid) {
    var soundingForSim = rawSoundingToSimSounding(soundingData, guiControls.simHeight, sim_res_y + 1);

    for (var y = 0; y < sim_res_y + 1; y++) {

      let soundingSample = soundingForSim[y];

      realWorldSounding_T[y] = realToPotentialT(CtoK(soundingSample.t), y); // initial temperature profile
      realWorldSounding_W[y] = maxWater(CtoK(soundingSample.td), y);        // initial temperature profile
      realWorldSounding_Vel[y] = soundingSample.vel;
    }
    // console.log(realWorldSounding_T);
    // console.log(realWorldSounding_W);
    // console.log(realWorldSounding_Vel);
  } else {
    console.log('No valid sounding loaded!');
  }

  // generate Initial temperature profile

  var initial_T = new Float32Array(504); // sim_res_y + 1

  for (var y = 0; y < sim_res_y + 1; y++) {
    let altitude = y / (sim_res_y + 1) * guiControls.simHeight;
    var realTemp = Math.max(map_range(altitude, 0, 12000, 15.0, -70.0), -60);

    initial_T[y] = realToPotentialT(CtoK(realTemp), y); // initial temperature profile
  }

  cellHeight = guiControls.simHeight / sim_res_y; // in meters

  // Upload the initial temperature profile and the real-world sounding as a
  // float texture (504 x 4, one row per profile) instead of uniform arrays.
  // The advection program previously received this data as 4 vec4[126] uniform
  // arrays: 504 fragment uniform vectors, more than the 224 vectors WebGL2
  // guarantees (MAX_FRAGMENT_UNIFORM_VECTORS), which made shader compilation
  // fail with "too many uniforms" errors on many GPUs.
  var soundingTextureData = new Float32Array(504 * 4);
  soundingTextureData.set(initial_T, 0);              // row 0
  soundingTextureData.set(realWorldSounding_T, 504);  // row 1
  soundingTextureData.set(realWorldSounding_W, 1008); // row 2
  soundingTextureData.set(realWorldSounding_Vel, 1512); // row 3

  var soundingTexture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + SOUNDING_TEXTURE_UNIT);
  gl.bindTexture(gl.TEXTURE_2D, soundingTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 504, 4, 0, gl.RED, gl.FLOAT, soundingTextureData);
  gl.activeTexture(gl.TEXTURE0);

  // Set constant uniforms
  gl.useProgram(setupProgram);
  gl.uniform2f(getUniformLoc(setupProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform2f(getUniformLoc(setupProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform1f(getUniformLoc(setupProgram, 'dryLapse'), dryLapse);
  gl.uniform1f(getUniformLoc(setupProgram, 'simHeight'), guiControls.simHeight);

  gl.uniform1i(getUniformLoc(setupProgram, 'soundingTex'), SOUNDING_TEXTURE_UNIT);

  gl.useProgram(resetAtmosphereProgram);
  gl.uniform2f(getUniformLoc(resetAtmosphereProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(resetAtmosphereProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1f(getUniformLoc(resetAtmosphereProgram, 'dryLapse'), dryLapse);
  gl.uniform1i(getUniformLoc(resetAtmosphereProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(resetAtmosphereProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(resetAtmosphereProgram, 'wallTex'), 2);
  gl.uniform1i(getUniformLoc(resetAtmosphereProgram, 'soundingTex'), SOUNDING_TEXTURE_UNIT);

  // Fragment variants. A variant is started (shader and program created, link requested)
  // without waiting for the driver. It is finished once the driver reports completion,
  // which KHR_parallel_shader_compile exposes without blocking. Until then, lazy lookups
  // return null and the caller draws with its full-feature program, which is always a
  // correct stand-in because DISABLE_* defines only remove work. Without the extension,
  // the status query blocks as it did before.
  const parallelShaderCompileExt = gl.getExtension('KHR_parallel_shader_compile');
  function startFragmentVariant(vertShader, fragSource, defs, label)
  {
    const src = defs.length
      ? fragSource.replace('#version 300 es\n', '#version 300 es\n' + defs.map(d => '#define ' + d).join('\n') + '\n')
      : fragSource;
    const fragShader = gl.createShader(gl.FRAGMENT_SHADER);
    if (!fragShader)
      throw new Error('Unable to allocate shader variant: ' + label);
    gl.shaderSource(fragShader, src);
    gl.compileShader(fragShader);
    SHADER_SOURCE_NAMES.set(fragShader, label);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(fragShader);
      throw new Error('Unable to allocate a WebGL program: ' + label);
    }
    gl.attachShader(program, vertShader);
    gl.attachShader(program, fragShader);
    gl.linkProgram(program);
    program.__variantDefs = defs;
    return { program, fragShader, label, state: 'compiling', error: null };
  }
  // Blocking check of a started variant. Only call once the driver reports completion (or without the extension).
  function finishFragmentVariant(rec, suppressErrorLog = false)
  {
    const shaderOk = gl.getShaderParameter(rec.fragShader, gl.COMPILE_STATUS);
    const linkOk = shaderOk && gl.getProgramParameter(rec.program, gl.LINK_STATUS);
    if (!linkOk) {
      const log = shaderOk ? gl.getProgramInfoLog(rec.program) : gl.getShaderInfoLog(rec.fragShader);
      rec.error = new Error(rec.label + ' COMPILATION ' + webglFailureDetail(log, gl.getError()));
      if (!suppressErrorLog)
        console.error(rec.error.message);
      gl.deleteProgram(rec.program);
      gl.deleteShader(rec.fragShader);
      rec.state = 'failed';
      return false;
    }
    gl.deleteShader(rec.fragShader);
    rec.state = 'ready';
    return true;
  }
  // Non-blocking: true once the variant is linked. Never waits while the driver is still compiling.
  function pollFragmentVariant(rec)
  {
    if (rec.state !== 'compiling')
      return rec.state === 'ready';
    if (parallelShaderCompileExt && !gl.getProgramParameter(rec.program, parallelShaderCompileExt.COMPLETION_STATUS_KHR))
      return false;
    return finishFragmentVariant(rec);
  }
  // Blocking variant compile, for the startup programs that are used right away.
  function compileFragmentVariant(vertShader, fragSource, defs, label)
  {
    const isPostProcessing = String(label).includes('postProcessingShader.frag');
    const rec = startFragmentVariant(vertShader, fragSource, defs, label);
    if (!finishFragmentVariant(rec, isPostProcessing)) {
      if (isPostProcessing) {
        const compatibilityProgram = createPostProcessingCompatibilityProgram(vertShader);
        if (compatibilityProgram) {
          console.warn('Post-processing variant could not be linked; using basic post-processing instead.', rec.error.message);
          return compatibilityProgram;
        }
        console.error(rec.error.message);
      }
      throw rec.error;
    }
    return rec.program;
  }
  // Lazy variants that are still compiling, keyed by "cache:key". Each entry commits itself
  // (init + store) once it links. The frame pumps all of them, so a queued variant finishes
  // even when no frame asks for it again.
  const lazyFragmentVariants = new Map();
  function commitLazyVariant(entry)
  {
    if (entry.rec.state === 'failed' || !pollFragmentVariant(entry.rec))
      return null;
    lazyFragmentVariants.delete(entry.id);
    // init may bind its own program; the frame that called us keeps whatever it had bound.
    const bound = gl.getParameter(gl.CURRENT_PROGRAM);
    entry.init(entry.rec.program);
    gl.useProgram(bound);
    entry.store(entry.rec.program);
    return entry.rec.program;
  }
  // Returns the linked, initialised variant, or null while it is still compiling (or failed).
  function lazyFragmentVariant(id, cached, store, vertShader, fragSource, defs, label, init)
  {
    if (cached)
      return cached;
    let entry = lazyFragmentVariants.get(id);
    if (!entry) {
      entry = { id, rec: startFragmentVariant(vertShader, fragSource, defs, label), init, store };
      lazyFragmentVariants.set(id, entry);
    }
    return commitLazyVariant(entry);
  }
  function pumpLazyFragmentVariants()
  {
    // No [...values()] snapshot: this runs on every frame and the copy was
    // pure garbage. A Map iterator tolerates the deletions commitLazyVariant
    // makes; nothing in the pump adds an entry (committing a variant only
    // removes it), so the live iteration visits exactly the same entries.
    for (const entry of lazyFragmentVariants.values())
      commitLazyVariant(entry);
  }
  function pendingLazyFragmentVariantCount()
  {
    let n = 0;
    for (const entry of lazyFragmentVariants.values())
      if (entry.rec.state === 'compiling') n++;
    return n;
  }

  let currentBoundarySunAngle = (guiControls.sunAngle - 90.0) * degToRad;
  let currentRealisticSunAngle = (guiControls.sunAngle - 90) * degToRad;

  const advectionVariants = new Array(16).fill(null);
  function syncAdvectionDynamicUniforms(program)
  {
    const waterTempK = CtoK(guiControls.waterTemperature);
    const startAlt = guiControls.globalEffectsStartAlt / guiControls.simHeight;
    const endAlt = guiControls.globalEffectsEndAlt / guiControls.simHeight;
    let s = program.__advSynced;
    if (!s) {
      s = program.__advSynced = {};
    }
    if (s.evapHeat !== guiControls.evapHeat) {
      gl.uniform1f(getUniformLoc(program, 'evapHeat'), guiControls.evapHeat);
      s.evapHeat = guiControls.evapHeat;
    }
    if (s.meltingHeat !== guiControls.meltingHeat) {
      gl.uniform1f(getUniformLoc(program, 'meltingHeat'), guiControls.meltingHeat);
      s.meltingHeat = guiControls.meltingHeat;
    }
    if (s.condensationRate !== guiControls.condensationRate) {
      gl.uniform1f(getUniformLoc(program, 'condensationRate'), guiControls.condensationRate);
      s.condensationRate = guiControls.condensationRate;
    }
    if (s.globalDrying !== guiControls.globalDrying) {
      gl.uniform1f(getUniformLoc(program, 'globalDrying'), guiControls.globalDrying);
      s.globalDrying = guiControls.globalDrying;
    }
    if (s.globalHeating !== guiControls.globalHeating) {
      gl.uniform1f(getUniformLoc(program, 'globalHeating'), guiControls.globalHeating);
      s.globalHeating = guiControls.globalHeating;
    }
    if (s.soundingForcing !== effectiveSoundingForcing()) {
      gl.uniform1f(getUniformLoc(program, 'soundingForcing'), effectiveSoundingForcing());
      s.soundingForcing = effectiveSoundingForcing();
    }
    if (s.startAlt !== startAlt) {
      gl.uniform1f(getUniformLoc(program, 'globalEffectsStartAlt'), startAlt);
      s.startAlt = startAlt;
    }
    if (s.endAlt !== endAlt) {
      gl.uniform1f(getUniformLoc(program, 'globalEffectsEndAlt'), endAlt);
      s.endAlt = endAlt;
    }
    if (s.waterTempK !== waterTempK) {
      gl.uniform1f(getUniformLoc(program, 'waterTemperature'), waterTempK);
      s.waterTempK = waterTempK;
    }
    // Used by the aircraft water dump too, which runs in variants that never see a brush stroke.
    if (s.wrap !== guiControls.wrapHorizontally) {
      gl.uniform1i(getUniformLoc(program, 'wrapHorizontally'), guiControls.wrapHorizontally);
      s.wrap = guiControls.wrapHorizontally;
    }
    if (s.ax !== cachedAirplaneValues[0] || s.ay !== cachedAirplaneValues[1] ||
        s.az !== cachedAirplaneValues[2] || s.aw !== cachedAirplaneValues[3]) {
      gl.uniform4f(getUniformLoc(program, 'airplaneValues'),
                   cachedAirplaneValues[0], cachedAirplaneValues[1],
                   cachedAirplaneValues[2], cachedAirplaneValues[3]);
      s.ax = cachedAirplaneValues[0];
      s.ay = cachedAirplaneValues[1];
      s.az = cachedAirplaneValues[2];
      s.aw = cachedAirplaneValues[3];
    }
  }
  function initAdvectionProgram(program)
  {
    gl.useProgram(program);
    gl.uniform1i(getUniformLoc(program, 'baseTex'), 0);
    gl.uniform1i(getUniformLoc(program, 'waterTex'), 1);
    gl.uniform1i(getUniformLoc(program, 'wallTex'), 2);
    gl.uniform2f(getUniformLoc(program, 'texelSize'), texelSizeX, texelSizeY);
    gl.uniform2f(getUniformLoc(program, 'resolution'), sim_res_x, sim_res_y);
    gl.uniform1i(getUniformLoc(program, 'soundingTex'), SOUNDING_TEXTURE_UNIT);
    gl.uniform1f(getUniformLoc(program, 'dryLapse'), dryLapse);
    gl.uniform1f(getUniformLoc(program, 'waterTemperature'), CtoK(guiControls.waterTemperature));
    gl.uniform1f(getUniformLoc(program, 'windPushVerticalVelocity'), 0.0);
    gl.uniform1f(getUniformLoc(program, 'windPushVapor'), 0.0);
    gl.uniform1i(getUniformLoc(program, 'userInputType'), -1);
    program.__lastInputType = -1;
    syncAdvectionDynamicUniforms(program);
  }
  function selectAdvectionProgram(noUserInput, noAirplane, noSounding, noGlobalEffects)
  {
    const key = (noUserInput ? 1 : 0) | (noAirplane ? 2 : 0) | (noSounding ? 4 : 0) | (noGlobalEffects ? 8 : 0);
    if (key === 0)
      return baseAdvectionProgram;
    const defs = [];
    if (noUserInput) defs.push('DISABLE_USER_INPUT_ADV');
    if (noAirplane) defs.push('DISABLE_AIRPLANE_ADV');
    if (noSounding) defs.push('DISABLE_SOUNDING_ADV');
    if (noGlobalEffects) defs.push('DISABLE_GLOBAL_EFFECTS_ADV');
    // Full-feature base program while the variant compiles (advection output layout is the same).
    return lazyFragmentVariant('adv:' + key, advectionVariants[key], p => { advectionVariants[key] = p; },
      simVertexShader, advectionShaderSource, defs, 'shaders/fragment/advectionShader.frag', initAdvectionProgram)
      || baseAdvectionProgram;
  }
  gl.useProgram(advectionProgram);
  gl.uniform1i(getUniformLoc(advectionProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(advectionProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(advectionProgram, 'wallTex'), 2);
  gl.uniform2f(getUniformLoc(advectionProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform2f(getUniformLoc(advectionProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform1i(getUniformLoc(advectionProgram, 'soundingTex'), SOUNDING_TEXTURE_UNIT);
  gl.uniform1f(getUniformLoc(advectionProgram, 'dryLapse'), dryLapse);
  gl.uniform1f(getUniformLoc(advectionProgram, 'waterTemperature'),
               CtoK(guiControls.waterTemperature)); // can be changed by GUI input
  gl.uniform1f(getUniformLoc(advectionProgram, 'windPushVerticalVelocity'), 0.0);
  gl.uniform1f(getUniformLoc(advectionProgram, 'windPushVapor'), 0.0);
  advectionVariants[0] = baseAdvectionProgram;
  baseAdvectionProgram.__lastInputType = -1;
  // Precompile the steady-state clear/no-input advection variant.
  for (let key = 0; key < 16; key++) // every advection variant, at load time
    selectAdvectionProgram(!!(key & 1), !!(key & 2), !!(key & 4), !!(key & 8));

  gl.useProgram(pressureProgram);
  gl.uniform1i(getUniformLoc(pressureProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(pressureProgram, 'wallTex'), 1);
  gl.uniform2f(getUniformLoc(pressureProgram, 'texelSize'), texelSizeX, texelSizeY);

  gl.useProgram(velocityProgram);
  gl.uniform1i(getUniformLoc(velocityProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(velocityProgram, 'wallTex'), 1);
  gl.uniform2f(getUniformLoc(velocityProgram, 'texelSize'), texelSizeX, texelSizeY);

  gl.uniform1i(getUniformLoc(velocityProgram, 'soundingTex'), SOUNDING_TEXTURE_UNIT);

  gl.useProgram(vorticityProgram);
  gl.uniform2f(getUniformLoc(vorticityProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(vorticityProgram, 'curlTex'), 0);

  gl.useProgram(boundaryProgram);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'vortForceTex'), 2);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'wallTex'), 3);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'lightTex'), 4);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'precipFeedbackTex'), 5);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'precipDepositionTex'), 6);
  gl.uniform2f(getUniformLoc(boundaryProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(boundaryProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1f(getUniformLoc(boundaryProgram, 'vorticity'),
               guiControls.vorticity);              // can be changed by GUI input
  gl.uniform1f(getUniformLoc(boundaryProgram, 'waterTemperature'),
               CtoK(guiControls.waterTemperature)); // can be changed by GUI input
  gl.uniform1f(getUniformLoc(boundaryProgram, 'dryLapse'), dryLapse);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'soundingTex'), SOUNDING_TEXTURE_UNIT);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'powerLineDataTex'), 13);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'powerLineCount'), 0);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'severeWeatherDataTex'), 14);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'severeWeatherCount'), 0);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'severeWeatherWrapHorizontally'), guiControls.wrapHorizontally ? 1 : 0);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'allowCaves'), guiControls.allowCaves ? 1 : 0);

  gl.useProgram(curlProgram);
  gl.uniform2f(getUniformLoc(curlProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(curlProgram, 'baseTex'), 0);

  gl.useProgram(lightingProgram);
  gl.uniform2f(getUniformLoc(lightingProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(lightingProgram, 'texelSize'), texelSizeX, texelSizeY);

  gl.uniform1i(getUniformLoc(lightingProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(lightingProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(lightingProgram, 'wallTex'), 2);
  gl.uniform1i(getUniformLoc(lightingProgram, 'lightTex'), 3);
  gl.uniform1f(getUniformLoc(lightingProgram, 'dryLapse'), dryLapse);

  // Display programs:
  gl.useProgram(temperatureDisplayProgram);
  gl.uniform2f(getUniformLoc(temperatureDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(temperatureDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(temperatureDisplayProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(temperatureDisplayProgram, 'wallTex'), 2);
  gl.uniform1i(getUniformLoc(temperatureDisplayProgram, 'colorScalesTex'), 9);
  gl.uniform1f(getUniformLoc(temperatureDisplayProgram, 'dryLapse'), dryLapse);

  gl.useProgram(airQualityDisplayProgram);
  gl.uniform2f(getUniformLoc(airQualityDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(airQualityDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(airQualityDisplayProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(airQualityDisplayProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(airQualityDisplayProgram, 'wallTex'), 2);
  gl.uniform1i(getUniformLoc(airQualityDisplayProgram, 'colorScalesTex'), 9);
  gl.uniform1f(getUniformLoc(airQualityDisplayProgram, 'dryLapse'), dryLapse);

  gl.useProgram(humidityDisplayProgram);
  gl.uniform2f(getUniformLoc(humidityDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(humidityDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(humidityDisplayProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(humidityDisplayProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(humidityDisplayProgram, 'wallTex'), 2);
  gl.uniform1i(getUniformLoc(humidityDisplayProgram, 'colorScalesTex'), 9);
  gl.uniform1f(getUniformLoc(humidityDisplayProgram, 'dryLapse'), dryLapse);

  gl.useProgram(precipDisplayProgram);
  gl.uniform2f(getUniformLoc(precipDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(precipDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(precipDisplayProgram, 'waterTex'), 0);
  gl.uniform1i(getUniformLoc(precipDisplayProgram, 'wallTex'), 2);

  const skyVariants = new Array(4).fill(null);
  function syncBackgroundMediaUniforms(program, viewportWidth, viewportHeight, shakeX = 0, shakeY = 0)
  {
    const media = backgroundMedia;
    const enabled = !!(media && media.ready && backgroundMediaTexture);
    gl.uniform1i(getUniformLoc(program, 'backgroundMediaTex'), 11);
    gl.uniform2f(getUniformLoc(program, 'backgroundMediaSize'), enabled ? media.width : 1, enabled ? media.height : 1);
    gl.uniform2f(getUniformLoc(program, 'backgroundMediaViewportSize'), viewportWidth, viewportHeight);
    gl.uniform2f(getUniformLoc(program, 'backgroundMediaShake'), shakeX, shakeY);
    gl.uniform1i(getUniformLoc(program, 'backgroundMediaEnabled'), enabled);
  }
  function syncSkyDynamicUniforms(program)
  {
    let s = program.__skySynced;
    if (!s)
      s = program.__skySynced = {};
    if (s.minShadowLight !== minShadowLight) {
      gl.uniform1f(getUniformLoc(program, 'minShadowLight'), minShadowLight);
      s.minShadowLight = minShadowLight;
    }
    if (s.px !== cachedPlanePos[0] || s.py !== cachedPlanePos[1] || s.pz !== cachedPlanePos[2]) {
      gl.uniform3f(getUniformLoc(program, 'planePos'), cachedPlanePos[0], cachedPlanePos[1], cachedPlanePos[2]);
      s.px = cachedPlanePos[0];
      s.py = cachedPlanePos[1];
      s.pz = cachedPlanePos[2];
    }
    if (s.dg0 !== cachedPlaneDirGear[0] || s.dg1 !== cachedPlaneDirGear[1]) {
      gl.uniform2f(getUniformLoc(program, 'planeDirectionAndGearPos'), cachedPlaneDirGear[0], cachedPlaneDirGear[1]);
      s.dg0 = cachedPlaneDirGear[0];
      s.dg1 = cachedPlaneDirGear[1];
    }
  }
  function initSkyBackgroundDisplayProgram(program)
  {
    gl.useProgram(program);
    gl.uniform2f(getUniformLoc(program, 'resolution'), sim_res_x, sim_res_y);
    gl.uniform2f(getUniformLoc(program, 'texelSize'), texelSizeX, texelSizeY);
    gl.uniform1f(getUniformLoc(program, 'simHeight'), guiControls.simHeight);
    gl.uniform1i(getUniformLoc(program, 'lightTex'), 3);
    gl.uniform1i(getUniformLoc(program, 'ambientLightTex'), 9);
    gl.uniform1i(getUniformLoc(program, 'precipFeedbackTex'), 7);
    gl.uniform1i(getUniformLoc(program, 'planeTex'), 8);
    gl.uniform1i(getUniformLoc(program, 'planeGearTex'), 10);
    syncBackgroundMediaUniforms(program, canvas.width, canvas.height);
    syncSkyDynamicUniforms(program);
  }
  function selectSkyBackgroundDisplayProgram(noCoverage, noAirplane)
  {
    const key = (noCoverage ? 1 : 0) | (noAirplane ? 2 : 0);
    if (key === 0)
      return baseSkyBackgroundDisplayProgram;
    const defs = [];
    if (noCoverage) defs.push('DISABLE_LIGHTNING_COVERAGE_SKY');
    if (noAirplane) defs.push('DISABLE_AIRPLANE_SKY');
    return lazyFragmentVariant('sky:' + key, skyVariants[key], p => { skyVariants[key] = p; },
      realDispVertexShader, skyBackgroundDisplayShaderSource, defs, 'shaders/fragment/skyBackgroundDisplayShader.frag', initSkyBackgroundDisplayProgram)
      || baseSkyBackgroundDisplayProgram;
  }
  ensureBackgroundMediaTextures();
  gl.useProgram(skyBackgroundDisplayProgram);
  gl.uniform2f(getUniformLoc(skyBackgroundDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(skyBackgroundDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1f(getUniformLoc(skyBackgroundDisplayProgram, 'simHeight'), guiControls.simHeight);
  gl.uniform1f(getUniformLoc(skyBackgroundDisplayProgram, 'minShadowLight'), minShadowLight);
  gl.uniform1i(getUniformLoc(skyBackgroundDisplayProgram, 'lightTex'), 3);
  gl.uniform1i(getUniformLoc(skyBackgroundDisplayProgram, 'ambientLightTex'), 9);
  gl.uniform1i(getUniformLoc(skyBackgroundDisplayProgram, 'precipFeedbackTex'), 7);
  gl.uniform1i(getUniformLoc(skyBackgroundDisplayProgram, 'planeTex'), 8);
  gl.uniform1i(getUniformLoc(skyBackgroundDisplayProgram, 'planeGearTex'), 10);
  syncBackgroundMediaUniforms(skyBackgroundDisplayProgram, canvas.width, canvas.height);
  gl.uniform3f(getUniformLoc(skyBackgroundDisplayProgram, 'planePos'), 0.0, -10.0, 0.0);
  skyVariants[0] = baseSkyBackgroundDisplayProgram;
  // Precompile every sky variant at load time.
  for (let key = 0; key < 4; key++)
    selectSkyBackgroundDisplayProgram(!!(key & 1), !!(key & 2));

  gl.useProgram(universalDisplayProgram);
  gl.uniform2f(getUniformLoc(universalDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(universalDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(universalDisplayProgram, 'anyTex'), 0);
  gl.uniform1i(getUniformLoc(universalDisplayProgram, 'wallTex'), 2);
  gl.uniform1i(getUniformLoc(universalDisplayProgram, 'precipDepositionTex'), 3);
  gl.uniform1f(getUniformLoc(universalDisplayProgram, 'precipUnormMassScale'), 8.0);
  gl.uniform1f(getUniformLoc(universalDisplayProgram, 'fixedPointScale'), 1.0);
  gl.uniform1f(getUniformLoc(universalDisplayProgram, 'precipFeedbackSigned'), 0.0);

  const realisticDisplayVariants = new Array(8).fill(null);
  const realisticDisplayVariantsByKey = new Map();
  const realisticDisplaySolarCache = new WeakMap();
  function initRealisticDisplayProgram(program)
  {
    gl.useProgram(program);
    gl.uniform2f(getUniformLoc(program, 'resolution'), sim_res_x, sim_res_y);
    gl.uniform2f(getUniformLoc(program, 'texelSize'), texelSizeX, texelSizeY);
    gl.uniform1f(getUniformLoc(program, 'sunAngle'), currentRealisticSunAngle);
    gl.uniform1f(getUniformLoc(program, 'minShadowLight'), minShadowLight);
    gl.uniform1i(getUniformLoc(program, 'baseTex'), 0);
    gl.uniform1i(getUniformLoc(program, 'waterTex'), 1);
    gl.uniform1i(getUniformLoc(program, 'wallTex'), 2);
    gl.uniform1i(getUniformLoc(program, 'lightTex'), 3);
    gl.uniform1i(getUniformLoc(program, 'noiseTex'), 4);
    gl.uniform1i(getUniformLoc(program, 'surfaceTextureMap'), 5);
    gl.uniform1i(getUniformLoc(program, 'curlTex'), 6);
    gl.uniform1i(getUniformLoc(program, 'lightningTex'), 7);
    gl.uniform1i(getUniformLoc(program, 'lightningDataTex'), 8);
    gl.uniform1i(getUniformLoc(program, 'lightningRenderStateTex'), 11);
    gl.uniform1i(getUniformLoc(program, 'lightningActiveTex'), 12);
    gl.uniform1i(getUniformLoc(program, 'lightningDetailBoundsTex'), 14);
    gl.uniform1i(getUniformLoc(program, 'lightningDetailOnly'), 0);
    gl.uniform1i(getUniformLoc(program, 'lightningSceneDetailEnabled'), 0);
    gl.uniform1i(getUniformLoc(program, 'lightningIlluminationTex'), 15);
    gl.uniform1i(getUniformLoc(program, 'lightningIlluminationEnabled'), 0);
    gl.uniform2f(getUniformLoc(program, 'lightningIlluminationSceneTexelSize'), 1.0, 1.0);
    gl.uniform1i(getUniformLoc(program, 'powerLineDataTex'), 13);
    gl.uniform1i(getUniformLoc(program, 'powerLineCount'), 0);
    gl.uniform1i(getUniformLoc(program, 'fireworkCount'), 0);
    gl.uniform4fv(getUniformLoc(program, 'fireworkEvents[0]'), fireworkEventUniforms);
    gl.uniform4fv(getUniformLoc(program, 'fireworkStyles[0]'), fireworkStyleUniforms);
    gl.uniform1i(getUniformLoc(program, 'ambientLightTex'), 9);
    gl.uniform1f(getUniformLoc(program, 'dryLapse'), dryLapse);
    gl.uniform1f(getUniformLoc(program, 'cellHeight'), cellHeight);
    realisticDisplaySolarCache.set(program, { sunAngle: currentRealisticSunAngle, minShadowLight });
  }
  // Realistic display variant for a #define set. blocking = true compiles and waits (startup
  // programs used right away); otherwise the lazy path returns null until the variant links.
  function getRealisticDisplayVariant(defs, blocking, starting = false)
  {
    if (!defs.length)
      return realisticDisplayProgram;
    const key = defs.join('|');
    let program = realisticDisplayVariantsByKey.get(key);
    if (program)
      return program;
    const store = p => realisticDisplayVariantsByKey.set(key, p);
    const init = initRealisticDisplayProgram;
    if (blocking) {
      // A lazy compile of this key may already be in flight: take it over instead of compiling twice.
      const pending = lazyFragmentVariants.get('real:' + key);
      if (pending) {
        lazyFragmentVariants.delete('real:' + key);
        gl.deleteProgram(pending.rec.program);
      }
      const rec = startFragmentVariant(realDispVertexShader, realisticDisplayShaderSource, defs, 'shaders/fragment/realisticDisplayShader.frag');
      if (!finishFragmentVariant(rec))
        throw rec.error;
      const bound = gl.getParameter(gl.CURRENT_PROGRAM);
      init(rec.program);
      gl.useProgram(bound);
      store(rec.program);
      return rec.program;
    }
    // A frame never starts a compile: an unbuilt key is queued (first in line) and the caller
    // draws with the layout-matched fallback. Only the build pump passes starting = true.
    if (!starting && !lazyFragmentVariants.has('real:' + key)) {
      queueRealisticBuild(defs, true);
      return null;
    }
    return lazyFragmentVariant('real:' + key, null, store, realDispVertexShader, realisticDisplayShaderSource,
      defs, 'shaders/fragment/realisticDisplayShader.frag', init);
  }
  // Realistic band builds start a couple per frame. On a driver without parallel compile each
  // start is a synchronous compile, so this bounds the frame cost instead of stacking them up.
  const REALISTIC_BUILDS_PER_FRAME = 2;
  const realisticBuildQueue = [];
  const realisticBuildQueued = new Set();
  function queueRealisticBuild(defs, first)
  {
    const key = defs.join('|');
    if (realisticDisplayVariantsByKey.has(key))
      return;
    if (realisticBuildQueued.has(key)) {
      if (first) {
        const i = realisticBuildQueue.findIndex(d => d.join('|') === key);
        if (i > 0) { realisticBuildQueue.splice(i, 1); realisticBuildQueue.unshift(defs); }
      }
      return;
    }
    realisticBuildQueued.add(key);
    if (first) realisticBuildQueue.unshift(defs); else realisticBuildQueue.push(defs);
  }
  function pumpRealisticBuildQueue()
  {
    let started = 0;
    while (realisticBuildQueue.length && started < REALISTIC_BUILDS_PER_FRAME) {
      const defs = realisticBuildQueue.shift();
      const key = defs.join('|');
      realisticBuildQueued.delete(key);
      if (realisticDisplayVariantsByKey.has(key) || lazyFragmentVariants.has('real:' + key))
        continue;
      getRealisticDisplayVariant(defs, false, true);
      started++;
    }
  }
  // Structural flags must match the frame exactly: they change the attachment count or what is
  // drawn at all. Visual flags may fall back to a variant that draws more (costs time) or, only
  // while the exact one compiles, less (drops a layer briefly). Neither changes the output layout.
  const STRUCTURAL_REALISTIC_DEFS = ['SINGLE_MRT_DISPLAY', 'SUBSURFACE_ONLY_DISPLAY', 'DISABLE_SUBSURFACE_DISPLAY', 'DISABLE_ABOVE_SKY_DISPLAY'];
  function realisticFallbackProgram(defs)
  {
    const visual = x => x.startsWith('DISABLE_') && !STRUCTURAL_REALISTIC_DEFS.includes(x);
    let best = null, bestScore = Infinity;
    for (const p of [realisticDisplayProgram, ...realisticDisplayVariantsByKey.values()]) {
      const d = p.__variantDefs || [];
      if (STRUCTURAL_REALISTIC_DEFS.some(x => d.includes(x) !== defs.includes(x)))
        continue;
      // A cached variant is not a safe stand-in for a frame whose state
      // prepass did not run. The base program always remains a valid fallback
      // because its shader contains the row-3 compatibility path.
      if (p !== realisticDisplayProgram && d.includes('LIGHTNING_COLOR_CACHE') &&
          !defs.includes('LIGHTNING_COLOR_CACHE'))
        continue;
      const lost = d.filter(x => visual(x) && !defs.includes(x)).length;   // hides something the frame shows
      const extra = defs.filter(x => visual(x) && !d.includes(x)).length;  // draws something the frame hides
      const score = lost * 100 + extra;
      if (score < bestScore) { bestScore = score; best = p; }
    }
    return best;
  }
  function selectRealisticDisplayProgram(noLightning, noRods, noCursor)
  {
    const key = (noLightning ? 1 : 0) | (noRods ? 2 : 0) | (noCursor ? 4 : 0);
    let program = realisticDisplayVariants[key];
    if (program)
      return program;
    const defs = [];
    if (noLightning) defs.push('DISABLE_LIGHTNING_DISPLAY');
    if (noRods) defs.push('DISABLE_RODS_DISPLAY');
    if (noCursor) defs.push('DISABLE_CURSOR_DISPLAY');
    if (!defs.length) {
      realisticDisplayVariants[key] = realisticDisplayProgram;
      return realisticDisplayProgram;
    }
    // No SINGLE_MRT here, so the full-feature base program is a correct stand-in while it compiles.
    program = getRealisticDisplayVariant(defs, false);
    if (!program)
      return realisticDisplayProgram;
    realisticDisplayVariants[key] = program;
    return program;
  }
  initRealisticDisplayProgram(realisticDisplayProgram);
  // The detail pass uses the full-MRT program so all lightning and coverage
  // outputs retain their original locations, including subsurface/above-sky paths.
  const lightningDetailFallbackDisplayProgram = realisticDisplayProgram;
  realisticDisplayVariants[0] = realisticDisplayProgram;
  const subsurfaceDisplayProgram = getRealisticDisplayVariant(['SUBSURFACE_ONLY_DISPLAY', 'SINGLE_MRT_DISPLAY'], true);
  const subsurfaceDisplayCoverageProgram = getRealisticDisplayVariant(['SUBSURFACE_ONLY_DISPLAY'], true);
  // Precompile every realistic-display band a strike can select. Lightning, rods,
  // the cursor and power lines each toggle on their own. SINGLE_MRT_DISPLAY follows from
  // lightning, because the runtime uses it exactly when no lightning state is
  // needed. The keys come from realisticBandDefs(), the same builder the frame
  // uses, so every precompiled key is one a frame requests. The old list built
  // lightning-off keys without SINGLE_MRT_DISPLAY, which the runtime never asks for,
  // and left the real idle keys uncompiled. Urban, runway and vector display are not keys
  // any more (see realisticBandDefs), so these masks cover every map.
  // The eight structural layouts (SINGLE_MRT, subsurface split, above-sky split) are queued below,
  // with every visual feature on. Each one is a valid fallback for any frame with that layout,
  // so the frame always has something to draw while its exact key is queued.
  const loadPrecompileQueue = [];
  // Queued in this order: the terrain chooser's key first (it draws before any other), then the
  // eight structural layouts. Each is a valid fallback for any frame with that layout while its exact key builds.
  // The chooser draws one key (single MRT, no lightning, rods, cursor, power lines, subsurface split or
  // above-sky split off). The structural builds below use rods, cursor and power on, so that key is
  // not among them. Without it the first mouse move over the chooser compiled it mid-frame (~0.9 s on SwiftShader).
  loadPrecompileQueue.push(() => getRealisticDisplayVariant(realisticBandDefs({
    singleMrt: true, lightning: false, rods: false, cursor: false, power: false, canSplit: false, disableAboveSky: false
  }), true));
  for (const singleMrt of [false, true])
    for (const canSplit of [false, true])
      for (const disableAboveSky of [false, true])
        loadPrecompileQueue.push(() => getRealisticDisplayVariant(realisticBandDefs({
          singleMrt, lightning: !singleMrt, colorCache: !singleMrt, rods: true, cursor: true, power: true, canSplit, disableAboveSky
        }), true));
  // The eight blocking layouts above assume rods and power lines are present. A fresh scene
  // has neither, so the key a frame actually requests there is a different one - and on a
  // driver without KHR_parallel_shader_compile an unbuilt key is a *synchronous* compile on
  // the frame that first needs it, which for the lightning-active key is the frame a strike
  // begins. These are queued on the lazy path instead of blocking here (they are additional
  // keys, not the fallback layouts), and the loader drains them before play starts.
  for (const lightning of [false, true])
    for (const cursor of [false, true])
      for (const canSplit of (cursor ? [false] : [true, false]))
        for (const disableAboveSky of [true, false])
          loadPrecompileQueue.push(() => queueRealisticBuild(realisticBandDefs({
            singleMrt : !lightning, lightning, colorCache: lightning, rods : false, cursor, power : false, canSplit, disableAboveSky
          }), false));
  // One load-time precompile per frame (see the boundary note above).
  function pumpLoadPrecompile()
  {
    const job = loadPrecompileQueue.shift();
    if (job) job();
  }
  // Runs the queue to empty, one job per animation frame. A timer caps each wait, so a background
  // tab (where rAF is paused) still makes progress.
  async function drainLoadPrecompile(bar)
  {
    const total = loadPrecompileQueue.length;
    let rounds = 0;
    // Drain the queued display builds too, not just the blocking jobs: those are the keys a
    // frame will ask for in the first second of play (and the ones a strike asks for), and a
    // driver without KHR_parallel_shader_compile would otherwise compile them inside a frame.
    while (loadPrecompileQueue.length || realisticBuildQueue.length || pendingLazyFragmentVariantCount() > 0) {
      pumpLoadPrecompile();
      pumpRealisticBuildQueue();
      pumpLazyFragmentVariants();
      if (bar && bar.set && total > 0)
        await bar.set(94 + Math.round(5 * (total - loadPrecompileQueue.length) / total), 'Preparing shaders');
      await Promise.race([new Promise(r => requestAnimationFrame(r)), new Promise(r => setTimeout(r, 250))]);
      // A variant that never links must not hang the loader forever (a timer-driven loop in a
      // background tab still gets here, and 4096 rounds is minutes of frames).
      if (++rounds > 4096)
        break;
    }
  }
  // Do not eagerly compile the full 48-key matrix of rod/power/cursor/layout
  // combinations. The common fresh-scene keys (including lightning) above are
  // prepared before play; every other key is requested on demand and draws a
  // structural-layout-safe fallback while its build completes. This avoids
  // spending the loading screen compiling combinations the simulation may never use.

  gl.useProgram(precipitationProgram);
  gl.uniform1i(getUniformLoc(precipitationProgram, 'compactFeedback'), compactPrecipitationFeedback ? 1 : 0);
  const pointSizeRange = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
  const maxPrecipPointSize = pointSizeRange && Number.isFinite(pointSizeRange[1]) ? pointSizeRange[1] : 12;
  const preferredPrecipPointSize = precipitationFixed ? precipitationFixed.splatSize : 12;
  gl.uniform1f(getUniformLoc(precipitationProgram, 'precipPointSize'), Math.max(1, Math.min(preferredPrecipPointSize, maxPrecipPointSize)));
  gl.uniform1i(getUniformLoc(precipitationProgram, 'fixedPointFeedback'), fixedPointPrecipitationFeedback ? 1 : 0);
  gl.uniform1i(getUniformLoc(precipitationProgram, 'precipUnormSigned'), precipitationFixed && precipitationFixed.unormSigned ? 1 : 0);
  // constant on every tier: only read by the UNORM branch of the fragment shader
  gl.uniform1f(getUniformLoc(precipitationProgram, 'precipUnormMassScale'), 8.0);
  if (precipitationFixed) {
    gl.uniform4f(getUniformLoc(precipitationProgram, 'precipFixedChannelScales'),
                 precipitationFixed.channelScales[0], precipitationFixed.channelScales[1],
                 precipitationFixed.channelScales[2], precipitationFixed.channelScales[3]);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'precipFixedDepositionScale'),
                 precipitationFixed.depositionScale);
  }
  gl.uniform1f(getUniformLoc(precipitationProgram, 'inactiveDroplets'), NUM_DROPLETS);
  gl.useProgram(boundaryProgram);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'fixedPointFeedback'), fixedPointPrecipitationFeedback ? 1 : 0);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'precipUnormSigned'), precipitationFixed && precipitationFixed.unormSigned ? 1 : 0);
  gl.uniform1f(getUniformLoc(boundaryProgram, 'precipUnormMassScale'), 8.0);
  if (precipitationFixed) {
    gl.uniform4f(getUniformLoc(boundaryProgram, 'precipFixedChannelScales'),
                 precipitationFixed.channelScales[0], precipitationFixed.channelScales[1],
                 precipitationFixed.channelScales[2], precipitationFixed.channelScales[3]);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'precipFixedDepositionScale'),
                 precipitationFixed.depositionScale);
  }
  const boundaryVariants = new Array(32).fill(null);
  function syncBoundaryDynamicUniforms(program)
  {
    const vapor01 = clamp(guiControls.vaporIntensity, 0.0, 100.0) / 100.0;
    const tipRadius = vaporTipRadiusCells();
    const dynWater = guiControls.dynamicWaterTemperature ? 1.0 : 0.0;
    const waterTempK = CtoK(guiControls.waterTemperature);
    const caves = guiControls.allowCaves ? 1 : 0;
    const wrapTornado = guiControls.wrapHorizontally ? 1 : 0;
    let s = program.__bndSynced;
    if (!s)
      s = program.__bndSynced = {};
    const mphPerRaw = tornadoMphPerRaw();
    if (s.mphPerRaw !== mphPerRaw) {
      gl.uniform1f(getUniformLoc(program, 'mphPerRaw'), mphPerRaw);
      s.mphPerRaw = mphPerRaw;
    }
    if (s.vorticity !== guiControls.vorticity) {
      gl.uniform1f(getUniformLoc(program, 'vorticity'), guiControls.vorticity);
      s.vorticity = guiControls.vorticity;
    }
    if (s.landEvaporation !== guiControls.landEvaporation) {
      gl.uniform1f(getUniformLoc(program, 'landEvaporation'), guiControls.landEvaporation);
      s.landEvaporation = guiControls.landEvaporation;
    }
    if (s.waterEvaporation !== guiControls.waterEvaporation) {
      gl.uniform1f(getUniformLoc(program, 'waterEvaporation'), guiControls.waterEvaporation);
      s.waterEvaporation = guiControls.waterEvaporation;
    }
    if (s.dynWater !== dynWater) {
      gl.uniform1f(getUniformLoc(program, 'dynamicWaterTemperature'), dynWater);
      s.dynWater = dynWater;
    }
    if (s.evapHeat !== guiControls.evapHeat) {
      gl.uniform1f(getUniformLoc(program, 'evapHeat'), guiControls.evapHeat);
      s.evapHeat = guiControls.evapHeat;
    }
    if (s.waterWeight !== guiControls.waterWeight) {
      gl.uniform1f(getUniformLoc(program, 'waterWeight'), guiControls.waterWeight);
      s.waterWeight = guiControls.waterWeight;
    }
    if (s.vapor01 !== vapor01) {
      gl.uniform1f(getUniformLoc(program, 'vaporIntensity01'), vapor01);
      s.vapor01 = vapor01;
    }
    if (s.tipRadius !== tipRadius) {
      gl.uniform1f(getUniformLoc(program, 'vaporTipRadiusCells'), tipRadius);
      s.tipRadius = tipRadius;
    }
    if (s.waterTempK !== waterTempK) {
      gl.uniform1f(getUniformLoc(program, 'waterTemperature'), waterTempK);
      s.waterTempK = waterTempK;
    }
    if (s.caves !== caves) {
      gl.uniform1i(getUniformLoc(program, 'allowCaves'), caves);
      s.caves = caves;
    }
    if (s.sunAngle !== currentBoundarySunAngle) {
      gl.uniform1f(getUniformLoc(program, 'sunAngle'), currentBoundarySunAngle);
      s.sunAngle = currentBoundarySunAngle;
    }
    if (s.wrapTornado !== wrapTornado) {
      gl.uniform1i(getUniformLoc(program, 'tornadoWrapHorizontally'), wrapTornado);
      s.wrapTornado = wrapTornado;
    }
    uploadSevereWeatherUniforms(program);
  }
  function initBoundaryProgram(program)
  {
    gl.useProgram(program);
    gl.uniform1i(getUniformLoc(program, 'baseTex'), 0);
    gl.uniform1i(getUniformLoc(program, 'waterTex'), 1);
    gl.uniform1i(getUniformLoc(program, 'vortForceTex'), 2);
    gl.uniform1i(getUniformLoc(program, 'wallTex'), 3);
    gl.uniform1i(getUniformLoc(program, 'lightTex'), 4);
    gl.uniform1i(getUniformLoc(program, 'precipFeedbackTex'), 5);
    gl.uniform1i(getUniformLoc(program, 'precipDepositionTex'), 6);
    gl.uniform1i(getUniformLoc(program, 'lightningDataTex'), 7);
    gl.uniform2f(getUniformLoc(program, 'resolution'), sim_res_x, sim_res_y);
    gl.uniform2f(getUniformLoc(program, 'texelSize'), texelSizeX, texelSizeY);
    gl.uniform1f(getUniformLoc(program, 'dryLapse'), dryLapse);
    gl.uniform1i(getUniformLoc(program, 'soundingTex'), SOUNDING_TEXTURE_UNIT);
    gl.uniform1i(getUniformLoc(program, 'powerLineDataTex'), 13);
    gl.uniform1i(getUniformLoc(program, 'powerLineCount'), 0);
    gl.uniform1i(getUniformLoc(program, 'severeWeatherDataTex'), 14);
    gl.uniform1i(getUniformLoc(program, 'severeWeatherCount'), 0);
    gl.uniform1i(getUniformLoc(program, 'severeWeatherWrapHorizontally'), guiControls.wrapHorizontally ? 1 : 0);
    gl.uniform1i(getUniformLoc(program, 'fixedPointFeedback'), fixedPointPrecipitationFeedback ? 1 : 0);
    gl.uniform1i(getUniformLoc(program, 'precipUnormSigned'), precipitationFixed && precipitationFixed.unormSigned ? 1 : 0);
    gl.uniform1f(getUniformLoc(program, 'precipUnormMassScale'), 8.0);
    if (precipitationFixed) {
      gl.uniform4f(getUniformLoc(program, 'precipFixedChannelScales'),
                   precipitationFixed.channelScales[0], precipitationFixed.channelScales[1],
                   precipitationFixed.channelScales[2], precipitationFixed.channelScales[3]);
      gl.uniform1f(getUniformLoc(program, 'precipFixedDepositionScale'),
                   precipitationFixed.depositionScale);
    }
    program.__iterNumLoc = getUniformLoc(program, 'iterNum');
    syncBoundaryDynamicUniforms(program);
  }
  function selectBoundaryProgram(noPrecip, noLightningSlots, noRods, noTornado, noBuiltWalls)
  {
    const key = (noPrecip ? 1 : 0) | (noLightningSlots ? 2 : 0) | (noRods ? 4 : 0) |
                (noTornado ? 8 : 0) | (noBuiltWalls ? 16 : 0);
    if (key === 0)
      return baseBoundaryProgram;
    const defs = [];
    if (noPrecip) defs.push('DISABLE_PRECIP_BND');
    if (noLightningSlots) defs.push('DISABLE_LIGHTNING_SLOTS_BND');
    if (noRods) defs.push('DISABLE_RODS_BND');
    if (noTornado) defs.push('DISABLE_TORNADO_BND');
    if (noBuiltWalls) defs.push('DISABLE_BUILT_WALLS_BND');
    // Full-feature base program while the variant compiles (boundary output layout is the same).
    return lazyFragmentVariant('bnd:' + key, boundaryVariants[key], p => { boundaryVariants[key] = p; },
      simVertexShader, boundaryShaderSource, defs, 'shaders/fragment/boundaryShader.frag', initBoundaryProgram)
      || baseBoundaryProgram;
  }
  boundaryVariants[0] = baseBoundaryProgram;
  baseBoundaryProgram.__iterNumLoc = getUniformLoc(baseBoundaryProgram, 'iterNum');
  // Precompile every boundary variant, so a tornado, strike, rod, precipitation or built-wall
  // change during play never compiles one mid-frame. They are started one per frame by
  // pumpLoadPrecompile(), not in one burst here: a burst of 32 starts stalled the terrain chooser.
  // Measured on SwiftShader (12 s window): 79-84 frames with the burst, 545-559 when spread, and the
  // largest stall fell from ~8.7 s to ~2.6 s. Until a variant is ready its lookup falls back to the
  // full-feature program, as it does for any lazy variant.
  for (let key = 1; key < 32; key++)
    loadPrecompileQueue.push(() => selectBoundaryProgram(!!(key & 1), !!(key & 2), !!(key & 4), !!(key & 8), !!(key & 16)));
  gl.useProgram(precipitationProgram);
  gl.uniform1i(getUniformLoc(precipitationProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(precipitationProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(precipitationProgram, 'lightningDataTex'), 2);
  gl.uniform1i(getUniformLoc(precipitationProgram, 'severeWeatherDataTex'), 14);
  gl.uniform1i(getUniformLoc(precipitationProgram, 'severeWeatherCount'), 0);
  gl.uniform1i(getUniformLoc(precipitationProgram, 'severeWeatherWrapHorizontally'), guiControls.wrapHorizontally ? 1 : 0);
  gl.uniform2f(getUniformLoc(precipitationProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(precipitationProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1f(getUniformLoc(precipitationProgram, 'dryLapse'), dryLapse);
  gl.uniform1f(getUniformLoc(precipitationProgram, 'simHeightM'), guiControls.simHeight);
  gl.uniform1f(getUniformLoc(precipitationProgram, 'secondsPerIteration'), 0.288);
  gl.uniform1f(getUniformLoc(precipitationProgram, 'legacyLightningGate'), 1.0);
  const uPrecipSkipInactiveCount = getUniformLoc(precipitationProgram, 'skipInactiveCount');

  gl.useProgram(bloomBlurProgram);
  gl.uniform1i(getUniformLoc(bloomBlurProgram, 'bloomTexture'), 0);
  const uBloomBlurTexelSize = getUniformLoc(bloomBlurProgram, 'texelSize');

  gl.useProgram(lightningRenderStateProgram);
  gl.uniform1i(getUniformLoc(lightningRenderStateProgram, 'lightningDataTex'), 0);
  gl.uniform2f(getUniformLoc(lightningRenderStateProgram, 'resolution'), sim_res_x, sim_res_y);

  gl.useProgram(lightningActiveProgram);
  gl.uniform1i(getUniformLoc(lightningActiveProgram, 'lightningRenderStateTex'), 0);

  if (lightningIlluminationProgram) {
    gl.useProgram(lightningIlluminationProgram);
    gl.uniform1i(getUniformLoc(lightningIlluminationProgram, 'lightningDataTex'), 8);
    gl.uniform1i(getUniformLoc(lightningIlluminationProgram, 'lightningRenderStateTex'), 11);
    gl.uniform1i(getUniformLoc(lightningIlluminationProgram, 'lightningActiveTex'), 12);
    gl.uniform2f(getUniformLoc(lightningIlluminationProgram, 'resolution'), sim_res_x, sim_res_y);
    gl.uniform1f(getUniformLoc(lightningIlluminationProgram, 'cellHeight'), cellHeight);
  }

  gl.useProgram(IRtempDisplayProgram);
  gl.uniform2f(getUniformLoc(IRtempDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(IRtempDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(IRtempDisplayProgram, 'lightTex'), 0);
  gl.uniform1i(getUniformLoc(IRtempDisplayProgram, 'wallTex'), 2);

  gl.useProgram(reflectivityDisplayProgram);
  gl.uniform2f(getUniformLoc(reflectivityDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(reflectivityDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(reflectivityDisplayProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(reflectivityDisplayProgram, 'wallTex'), 2);

  gl.useProgram(capeDisplayProgram);
  gl.uniform2f(getUniformLoc(capeDisplayProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(capeDisplayProgram, 'texelSize'), texelSizeX, texelSizeY);
  gl.uniform1i(getUniformLoc(capeDisplayProgram, 'capeTex'), 3);
  gl.uniform1i(getUniformLoc(capeDisplayProgram, 'wallTex'), 2);

  gl.useProgram(capeColumnProgram);
  gl.uniform2f(getUniformLoc(capeColumnProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform1f(getUniformLoc(capeColumnProgram, 'dryLapse'), dryLapse);
  gl.uniform1f(getUniformLoc(capeColumnProgram, 'simHeight'), guiControls.simHeight);
  gl.uniform1i(getUniformLoc(capeColumnProgram, 'baseTex'), 0);
  gl.uniform1i(getUniformLoc(capeColumnProgram, 'waterTex'), 1);
  gl.uniform1i(getUniformLoc(capeColumnProgram, 'wallTex'), 2);

  // The full post-processing program has no compile-time effect keys.
  //
  // It used to be a family of #define variants keyed on the frame's flags - including
  // lightning coverage and bloom, which flip around *every strike*, and the zoom
  // supersample, which is deliberately held back during a flash. So the frame a strike
  // began could select a program that did not exist yet and compile it inline:
  // gl.compileShader, getShaderParameter(COMPILE_STATUS), linkProgram - all of which block
  // until the driver is done, hundreds of milliseconds on a phone, entirely between two
  // GPU-profiled passes and therefore invisible to the profiler. It also handed the driver
  // a new pipeline mid-strike.
  //
  // Every optional path in the full shader remains a runtime uniform, so strikes and
  // graphics-setting changes never compile it. The separate simplified main below is
  // also linked during loading; draw only selects between these two precompiled programs.
  const postExposureCache = new WeakMap();
  function initPostProcessingProgram(program)
  {
    gl.useProgram(program);
    gl.uniform1i(getUniformLoc(program, 'hdrTex'), 0);
    gl.uniform1i(getUniformLoc(program, 'bloomTex'), 1);
    gl.uniform1i(getUniformLoc(program, 'historyTex'), 2);
    gl.uniform1i(getUniformLoc(program, 'velocityTex'), 3);
    gl.uniform1i(getUniformLoc(program, 'motionBlurWallTex'), 4);
    gl.uniform1i(getUniformLoc(program, 'lightningCoverageTex'), 5);
    gl.uniform1i(getUniformLoc(program, 'lightningBackgroundTex'), 6);
    gl.uniform1i(getUniformLoc(program, 'lightningDetailTex'), 8);
    gl.uniform1i(getUniformLoc(program, 'lightningDetailCoverageTex'), 9);
    gl.uniform1i(getUniformLoc(program, 'lightningDetailEnabled'), 0);
    gl.uniform2f(getUniformLoc(program, 'motionBlurResolution'), sim_res_x, sim_res_y);
    gl.uniform1f(getUniformLoc(program, 'exposure'), guiControls.exposure);
    postExposureCache.set(program, guiControls.exposure);
  }
  // A second, precompiled main path avoids evaluating the zoom/TAA/FXAA/motion-blur
  // branches when they are inactive. It still calls the shared mappedColor function,
  // so bloom, lightning coverage/detail, spatial upscaling, exposure and tone mapping
  // retain their existing behavior. This is deliberately not a uniform early return:
  // software rasterizers can still evaluate those branches.
  function makePostProcessingFastSource(source)
  {
    const mainStart = source.indexOf('void main()');
    if (mainStart < 0)
      throw new Error('Post-processing main function is missing');
    return source.slice(0, mainStart) + `void main()
{
  vec3 outputCol = mappedColor(texCoord);
  fragmentColor = vec4(outputCol, 1.0);
}
`;
  }
  const postProcessingFastProgram = compileFragmentVariant(
    postProcessingVertexShader,
    fullPostProcessingProgram.__postProcessingCompatibility
      ? POST_PROCESSING_COMPATIBILITY_FRAGMENT_SOURCE
      : makePostProcessingFastSource(postProcessingShaderSource), [],
    'shaders/fragment/postProcessingShader.frag (fast path)'
  );
  initPostProcessingProgram(postProcessingProgram);
  gl.uniform1i(getUniformLoc(postProcessingProgram, 'velocityTex'), 3);
  gl.uniform2f(getUniformLoc(postProcessingProgram, 'motionBlurResolution'), sim_res_x, sim_res_y);
  initPostProcessingProgram(postProcessingFastProgram);


  const isolateBrightPartsGateProgram = compileFragmentVariant(
    postProcessingVertexShader, isolateBrightPartsShaderSource, ['BLOOM_DISCARD_DARK'],
    'shaders/fragment/isolateBrightPartsShader.frag'
  );
  gl.useProgram(isolateBrightPartsProgram);
  gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'hdrTex'), 0);
  gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningBackgroundTex'), 1);
  gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningActiveTex'), 2);
  gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningCoverageTex'), 3);
  gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningDetailTex'), 4);
  gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningDetailCoverageTex'), 5);
  gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningDetailEnabled'), 0);
  gl.useProgram(isolateBrightPartsGateProgram);
  gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'hdrTex'), 0);
  gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningBackgroundTex'), 1);
  gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningActiveTex'), 2);
  gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningCoverageTex'), 3);
  gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningDetailTex'), 4);
  gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningDetailCoverageTex'), 5);
  gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningDetailEnabled'), 0);

  const lightningActiveGateProgram = compileFragmentVariant(
    simVertexShader, lightningActiveShaderSource, ['DISCARD_QUIET'],
    'shaders/fragment/lightningActiveShader.frag'
  );
  gl.useProgram(lightningActiveGateProgram);
  gl.uniform1i(getUniformLoc(lightningActiveGateProgram, 'lightningRenderStateTex'), 0);
  gl.useProgram(lightningDetailBoundsProgram);
  gl.uniform1i(getUniformLoc(lightningDetailBoundsProgram, 'lightningRenderStateTex'), 0);

  gl.useProgram(lightningLocationProgram);
  gl.uniform1i(getUniformLoc(lightningLocationProgram, 'compactFeedback'), compactPrecipitationFeedback ? 1 : 0);
  gl.uniform1i(getUniformLoc(lightningLocationProgram, 'fixedPointFeedback'), fixedPointPrecipitationFeedback ? 1 : 0);
  if (precipitationFixed) {
    gl.uniform4f(getUniformLoc(lightningLocationProgram, 'precipFixedChannelScales'),
                 precipitationFixed.channelScales[0], precipitationFixed.channelScales[1],
                 precipitationFixed.channelScales[2], precipitationFixed.channelScales[3]);
  }
  gl.uniform1i(getUniformLoc(lightningLocationProgram, 'precipFeedbackTex'), 0);
  gl.uniform1i(getUniformLoc(lightningLocationProgram, 'lightningDataTex'), 1);
  gl.uniform1i(getUniformLoc(lightningLocationProgram, 'waterTex'), 2);
  gl.uniform1i(getUniformLoc(lightningLocationProgram, 'baseTex'), 3);
  gl.uniform1f(getUniformLoc(lightningLocationProgram, 'dryLapse'), dryLapse);
  gl.uniform1f(getUniformLoc(lightningLocationProgram, 'simHeightMeters'), guiControls.simHeight);
  gl.uniform2f(getUniformLoc(lightningLocationProgram, 'resolution'), sim_res_x, sim_res_y);
  gl.uniform2f(getUniformLoc(lightningLocationProgram, 'texelSize'), texelSizeX, texelSizeY);

  // Every rod occupies a distinct simulation column. Store all rods, sorted
  // by x, in one texture no wider than the already-allocated simulation grid.
  // Sorted data allows the display shader to inspect only nearby masts.
  const rodDataTexture = gl.createTexture();
  const rodTextureData = new Float32Array(sim_res_x * 4);
  let rodTextureVersion = -1;
  const rodUniformLocations = new Map();
  const rodUploadedVersion = new WeakMap();
  const rodThickness = clamp(sim_res_x * 0.0022, 2.2, 24.0);
  const rodHeight = clamp(720.0 / cellHeight, 8.0, 70.0);
  gl.activeTexture(gl.TEXTURE10);
  gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, sim_res_x, 1, 0, gl.RGBA, gl.FLOAT, rodTextureData);

  // Tornado slots: one RGBA texel per active vortex. RGBA = (x, base y,
  // strength, cloud-base y) — strength is 0..1 (EF0..EF5). Uploaded every
  // frame (they evolve continuously, unlike the event-driven rod uploads).
  const tornadoDataTexture = gl.createTexture();
  const tornadoDataBuffer = new Float32Array(MAX_TORNADOES * 4);
  const tornadoFunnelSizeBuffer = new Float32Array(MAX_TORNADOES);
  const tornadoUniformLocations = new Map();
  gl.activeTexture(gl.TEXTURE11);
  gl.bindTexture(gl.TEXTURE_2D, tornadoDataTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, MAX_TORNADOES, 1, 0, gl.RGBA, gl.FLOAT, tornadoDataBuffer);

  function uploadLightningRodUniforms(program)
  {
    if (rodTextureVersion !== lightningRodsVersion) {
      const sorted = lightningRods.map((rod, order) => ({ ...rod, order })).sort((a, b) => a.x - b.x);
      rodTextureData.fill(0);
      for (let i = 0; i < sorted.length; i++) {
        rodTextureData[i * 4] = sorted[i].x;
        rodTextureData[i * 4 + 1] = sorted[i].y;
        rodTextureData[i * 4 + 2] = sorted[i].isVapor ? 3.0 : (sorted[i].isGenerator ? 2.0 : (sorted[i].isSuper ? 1.0 : 0.0)); // device type
        rodTextureData[i * 4 + 3] = sorted[i].order;
      }
      gl.activeTexture(gl.TEXTURE10);
      gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, sim_res_x, 1, gl.RGBA, gl.FLOAT, rodTextureData);
      rodTextureVersion = lightningRodsVersion;
    }
    if (rodUploadedVersion.get(program) === lightningRodsVersion) return;
    let locations = rodUniformLocations.get(program);
    if (!locations) {
      locations = {
        data : getUniformLoc(program, 'rodDataTex'),
        count : getUniformLoc(program, 'rodCount'),
        thickness : getUniformLoc(program, 'rodThickness'),
        height : getUniformLoc(program, 'rodHeight')
      };
      rodUniformLocations.set(program, locations);
    }
    gl.useProgram(program);
    if (locations.data != null) gl.uniform1i(locations.data, program === lightningLocationProgram ? 4 : 10);
    if (locations.count != null) gl.uniform1i(locations.count, lightningRods.length);
    if (locations.thickness != null) gl.uniform1f(locations.thickness, rodThickness);
    if (locations.height != null) gl.uniform1f(locations.height, rodHeight);
    rodUploadedVersion.set(program, lightningRodsVersion);
  }

  // Ship the tornado slot array to the program that needs it. The texture is
  // tiny (4 x RGBA32F); while at least one funnel exists it is re-uploaded
  // every call, but an unchanged run of zero-tornado frames skips the fill
  // and upload entirely (the common case). The samplers are bound once at
  // init (boundaryProgram -> unit 11, realisticDisplayProgram -> 14).
  const tornadoZeroApplied = new WeakSet();
  function uploadTornadoUniforms(program, unit)
  {
    const n0 = Math.min(tornadoes.length, MAX_TORNADOES);
    if (n0 === 0 && tornadoZeroApplied.has(program)) return;
    tornadoDataBuffer.fill(0);
    tornadoFunnelSizeBuffer.fill(0);
    const n = n0;
    for (let i = 0; i < n; i++) {
      const t = tornadoes[i];
      tornadoDataBuffer[i * 4] = t.x;
      tornadoDataBuffer[i * 4 + 1] = t.baseY;
      tornadoDataBuffer[i * 4 + 2] = clamp(t.strength, 0.0, 1.0);
      tornadoDataBuffer[i * 4 + 3] = t.topY;
      tornadoFunnelSizeBuffer[i] = Number.isFinite(t.funnelSize) ? clamp(t.funnelSize, 0.08, 1.0) : 0.5;
    }
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tornadoDataTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAX_TORNADOES, 1, gl.RGBA, gl.FLOAT, tornadoDataBuffer);
    let locations = tornadoUniformLocations.get(program);
    if (!locations) {
      locations = {
        data : getUniformLoc(program, 'tornadoDataTex'),
        count : getUniformLoc(program, 'tornadoCount'),
        sizes : getUniformLoc(program, 'tornadoFunnelSizes'),
      };
      tornadoUniformLocations.set(program, locations);
    }
    gl.useProgram(program);
    if (locations.data != null) gl.uniform1i(locations.data, unit);
    if (locations.count != null) gl.uniform1i(locations.count, n);
    if (locations.sizes != null) gl.uniform4fv(locations.sizes, tornadoFunnelSizeBuffer);
    if (n === 0)
      tornadoZeroApplied.add(program);
    else
      tornadoZeroApplied.delete(program);
  }

  // Persistent Derecho/microburst forcing table. Two texels per event:
  //   0: (x, y, radiusX, radiusY)
  //   1: (kind, topY, bottomY, signed raw strength)
  // kind 0 is a Derecho jet; kind 1 is a microburst downdraft.
  const severeWeatherUniformLocations = new WeakMap();
  function uploadSevereWeatherUniforms(program, unit = 14)
  {
    const n = Math.min(severeWeatherEvents.length, MAX_SEVERE_WEATHER);
    if (severeWeatherUploadedVersion !== severeWeatherVersion) {
      severeWeatherDataBuffer.fill(0);
      for (let i = 0; i < n; i++) {
        const event = severeWeatherEvents[i];
        const offset = i * 8;
        severeWeatherDataBuffer[offset] = event.x;
        severeWeatherDataBuffer[offset + 1] = event.y;
        severeWeatherDataBuffer[offset + 2] = event.radiusX;
        severeWeatherDataBuffer[offset + 3] = event.radiusY;
        severeWeatherDataBuffer[offset + 4] = event.kind === 'derecho' ? 0.0 : 1.0;
        severeWeatherDataBuffer[offset + 5] = event.topY;
        severeWeatherDataBuffer[offset + 6] = event.bottomY;
        severeWeatherDataBuffer[offset + 7] = event.strengthRaw;
      }
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, severeWeatherDataTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAX_SEVERE_WEATHER * 2, 1, gl.RGBA, gl.FLOAT, severeWeatherDataBuffer);
      severeWeatherUploadedVersion = severeWeatherVersion;
    }
    let locations = severeWeatherUniformLocations.get(program);
    if (!locations) {
      locations = {
        data : getUniformLoc(program, 'severeWeatherDataTex'),
        count : getUniformLoc(program, 'severeWeatherCount'),
        wrap : getUniformLoc(program, 'severeWeatherWrapHorizontally')
      };
      severeWeatherUniformLocations.set(program, locations);
    }
    gl.useProgram(program);
    if (locations.data != null) gl.uniform1i(locations.data, unit);
    if (locations.count != null) gl.uniform1i(locations.count, n);
    if (locations.wrap != null) gl.uniform1i(locations.wrap, guiControls.wrapHorizontally ? 1 : 0);
  }

  // Power lines: RGBA32F table (MAX_POWER_LINES x 2) on unit 13.
  // Row 0: (x1, y1, x2, y2); Row 1: (sag, pylonH, state, arcGlow).
  const powerLineDataTexture = gl.createTexture();
  const powerLineTextureData = new Float32Array(MAX_POWER_LINES * 3 * 4);
  let powerLineTextureVersion = -1;
  const powerLineUploadedVersion = new WeakMap();
  const powerLineUniformLocations = new WeakMap();
  gl.activeTexture(gl.TEXTURE13);
  gl.bindTexture(gl.TEXTURE_2D, powerLineDataTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, MAX_POWER_LINES, 3, 0, gl.RGBA, gl.FLOAT, powerLineTextureData);

  function uploadPowerLineUniforms(program)
  {
    const n = Math.min(powerLines.length, MAX_POWER_LINES);
    if (powerLineTextureVersion !== powerLinesVersion) {
      powerLineTextureData.fill(0);
      for (let i = 0; i < n; i++) {
        const p = powerLines[i];
        const row0 = i * 4;
        const row1 = (MAX_POWER_LINES + i) * 4;
        powerLineTextureData[row0] = p.x1;
        powerLineTextureData[row0 + 1] = p.y1;
        powerLineTextureData[row0 + 2] = p.x2 != null ? p.x2 : p.x1;
        powerLineTextureData[row0 + 3] = p.y2 != null ? p.y2 : -1.0;
        powerLineTextureData[row1] = p.sag;
        powerLineTextureData[row1 + 1] = p.pylonH;
        powerLineTextureData[row1 + 2] = p.state;
        powerLineTextureData[row1 + 3] = p.arcGlow;
        // Row 2: the far-end line (the shader's old per-pixel search, precomputed once per
        // change: the next line first, then the first match in list order) and the
        // line's horizontal bounds, which the shader uses to cull pixels early.
        const x2 = p.x2 != null ? p.x2 : p.x1;
        let endIdx = -1;
        if (i + 1 < n && Math.abs(powerLines[i + 1].x1 - x2) < 1e-4) {
          endIdx = i + 1;
        } else {
          for (let j = 0; j < n; j++) {
            if (Math.abs(powerLines[j].x1 - x2) < 1e-4) { endIdx = j; break; }
          }
        }
        const row2 = (2 * MAX_POWER_LINES + i) * 4;
        powerLineTextureData[row2] = endIdx;
        powerLineTextureData[row2 + 1] = Math.min(p.x1, x2);
        powerLineTextureData[row2 + 2] = Math.max(p.x1, x2);
      }
      gl.activeTexture(gl.TEXTURE13);
      gl.bindTexture(gl.TEXTURE_2D, powerLineDataTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAX_POWER_LINES, 3, gl.RGBA, gl.FLOAT, powerLineTextureData);
      powerLineTextureVersion = powerLinesVersion;
    }
    if (powerLineUploadedVersion.get(program) === powerLinesVersion) return;
    let locations = powerLineUniformLocations.get(program);
    if (!locations) {
      locations = {
        data : getUniformLoc(program, 'powerLineDataTex'),
        count : getUniformLoc(program, 'powerLineCount'),
      };
      powerLineUniformLocations.set(program, locations);
    }
    gl.useProgram(program);
    if (locations.data != null) gl.uniform1i(locations.data, program === lightningLocationProgram ? 5 : 13);
    if (locations.count != null) gl.uniform1i(locations.count, n);
    powerLineUploadedVersion.set(program, powerLinesVersion);
  }

  uploadLightningRodUniforms(lightningLocationProgram);
  uploadPowerLineUniforms(lightningLocationProgram);

  // console.time('Set uniforms');
  setGuiUniforms(); // all uniforms changed by gui
  // console.timeEnd('Set uniforms')

  gl.bindVertexArray(fluidVao);

  // if no save file was loaded
  // Use setup shader to set initial conditions
  if (initialWallTex == null) {
    gl.viewport(0, 0, sim_res_x, sim_res_y);
    gl.useProgram(setupProgram);
    // Render to both framebuffers
    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
    gl.drawBuffers([ gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2 ]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
    gl.drawBuffers([ gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2 ]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  if (!SETUP_MODE) {
    startSimulation();
  }

  if (guiControls.sound) {
    soundSystem = new SoundSystem();
  }

  await loadingBar.set(94, 'Loading sounds and preparing the simulation');

  var srcVAO;
  var destTF;
  let lastRealTimeCycleFrameMs = -1;
  let lastLightningSoundIteration = 0;
  let lastPlayedLightningSoundIteration = -1;
  let lastLightningSoundCheckIteration = 0;
  let lightningSoundFrame = 0;
  let lastRodCaptureCheckIteration = 0;
  let rodCaptureFrame = 0;
  // Every shake lasts 2.5 times as long. Decay rates use the inverse scale so
  // each envelope keeps its original shape instead of fading out early.
  const SHAKE_DURATION_SCALE = 2.5;
  const ORDINARY_SHAKE_DURATION_SEC = 0.45 * SHAKE_DURATION_SCALE;
  const ORDINARY_SHAKE_DECAY_PER_SEC = 10.0 / SHAKE_DURATION_SCALE;
  const FIREWORK_SHAKE_DURATION_SEC = 0.32 * SHAKE_DURATION_SCALE;
  const FIREWORK_SHAKE_DECAY_PER_SEC = 13.0 / SHAKE_DURATION_SCALE;
  // Keep the shake well below display refresh to avoid 40 Hz aliasing that
  // could look like a stationary frame on common 40/60/120 Hz displays.
  const SUPERBOLT_SHAKE_HZ = 9.0;
  const SUPERBOLT_SHAKE_DECAY_PER_SEC = 7.5 / SHAKE_DURATION_SCALE;
  const SUPERBOLT_SHAKE_DURATION_MS = 650.0 * SHAKE_DURATION_SCALE;
  const SUPERBOLT_SHAKE_PEAK_AMP = 0.024;
  // A hyperbolt retains its high amplitude and now shakes for 31.25 seconds.
  // Its decay is scaled with the shared lifetime multiplier as well.
  const HYPERBOLT_SHAKE_HZ = 11.0;
  const HYPERBOLT_SHAKE_DECAY_PER_SEC = 0.44 / SHAKE_DURATION_SCALE;
  const HYPERBOLT_SHAKE_DURATION_MS = 12500.0 * SHAKE_DURATION_SCALE;
  const HYPERBOLT_SHAKE_PEAK_AMP = 0.450; // intensity 450 / 1000 of the view height
  const precipitationCountReadback = createPrecipitationCountReadback(gl, NUM_DROPLETS, compactPrecipitationFeedback);
  dropletFollowReadback = createDropletFollowReadback(gl, valsPerDroplet);
  function applyPrecipitationCount(result) {
    if (!result || result.generation !== precipitationBufferGeneration) return;
    if (!Number.isFinite(result.count)) { // never let a bad readback poison the GUI, the spawn rate or a save file
      console.warn('Ignoring non-finite precipitation droplet count:', result.count);
      return;
    }
    const sanitizedCount = Math.min(Math.max(result.count, 0), NUM_DROPLETS);
    guiControls.inactiveDroplets = sanitizedCount;
    gl.useProgram(precipitationProgram);
    gl.uniform1f(getUniformLoc(precipitationProgram, 'inactiveDroplets'), sanitizedCount);
  }
  const countedSlotStartIter = new Float64Array(numLightningSlots);
  const lightningDataValues = new Float32Array(numLightningSlots * 2 * 4);
  const lightningReadback = createLightningReadback(gl, lightningDataValues, numLightningSlots, gpuProfilerEnabled ? gpuProfiler : null, 'lightning');
  const lightningEventGate = createLightningEventGate(gl, lightningEventProgram, lightningActiveFrameBuff, fluidVao);
  lightningEventGate.setRestoreDefaults(fluidVao, [0, 0, sim_res_x, sim_res_y]);
  tornadoGate = createTornadoEventGate(gl, tornadoGateProgram, tornadoGateFrameBuff, fluidVao);
  const manualSlotReadback = new Float32Array(numLightningSlots * 2 * 4);
  const manualLightningReadback = createLightningReadback(gl, manualSlotReadback, numLightningSlots, gpuProfilerEnabled ? gpuProfiler : null, 'manual lightning');
  let manualLightningReadbackPending = false;

  function acknowledgeManualLightning(sample)
  {
    if (!sample) return;
    manualLightningReadbackPending = false;
    if (sample.generation !== lightningReadbackGeneration) return;
    if (sample.strike.fixedSchedule && sample.strike.scheduleRun !== fixedScheduleRun) return;
    let acceptedSlot = -1;
    for (let slot = 0; slot < numLightningSlots; slot++) {
      const metaZ = manualSlotReadback[(numLightningSlots + slot) * 4 + 2];
      const artificialSlot = metaZ < -0.5 || metaZ >= 10.0;
      // Natural storm strikes may share an iteration with the opt-in schedule.
      // Only acknowledge a scheduled event against an artificial slot; a natural
      // flash at the same iteration must not be consumed as the scheduled event.
      if (Math.abs(manualSlotReadback[slot * 4 + 2] - sample.iteration) < 0.5 &&
          (!sample.strike.fixedSchedule || artificialSlot)) {
        acceptedSlot = slot;
        break;
      }
    }
    if (acceptedSlot < 0) return; // all slots were full; retry the queued click
    // Manual strikes bypass the periodic GPU event scan, so trigger their
    // matching camera impulse from this acknowledgement path as well.
    if (sample.strike.variant === 'hyperbolt')
      triggerHyperboltCameraShake();
    else if (sample.strike.variant === 'superbolt')
      triggerSuperboltCameraShake();
    else
      triggerOrdinaryLightningCameraShake();
    if (pendingArtificialLightning[0] === sample.strike) pendingArtificialLightning.shift();
    if (sample.strike.fixedSchedule)
      fixedScheduleHoldUntil = Math.max(fixedScheduleHoldUntil, sample.iteration + 1200);
    artificialLightningStatus.status = pendingArtificialLightning.length ? 'Queued: ' + pendingArtificialLightning.length : 'Ready';
    manualLightningActiveUntil = Math.max(manualLightningActiveUntil, sample.iteration + 504);
    const offset = acceptedSlot * 4;
    const targetX = manualSlotReadback[offset];
    const manualGroundStrike = ['ordinary_cg', 'positive_cg', 'superbolt', 'hyperbolt'].includes(sample.strike.variant);
    if (manualGroundStrike) {
      if (typeof damagePowerLinesFromStrike === 'function')
        damagePowerLinesFromStrike(targetX, sample.iteration, manualSlotReadback[offset + 3]);
      if (countedSlotStartIter[acceptedSlot] !== sample.iteration &&
          lightningRods.some(rod => Math.abs(targetX - rod.x) < 1e-4)) {
        lightningRodCaptures++;
        countedSlotStartIter[acceptedSlot] = sample.iteration;
        updateLightningRodStatus();
      }
    }
    if (guiControls.sound && soundSystem && sample.iteration > lastPlayedLightningSoundIteration) {
      const thunderIntensity = sample.strike.variant === 'lightning_generator'
        ? 0.9 // muffled intra-cloud crack from the cloud base, not a ground strike
        : Math.pow(manualSlotReadback[offset + 3], 2.0);
      soundSystem.soundThunder(targetX, manualSlotReadback[offset + 1], thunderIntensity);
      lastLightningSoundIteration = Math.max(lastLightningSoundIteration, sample.iteration);
      lastPlayedLightningSoundIteration = sample.iteration;
    }
  }

  function hashShakeStep(seed, step)
  {
    const s = Math.sin(seed * 12.9898 + step * 78.233) * 43758.5453123;
    return s - Math.floor(s);
  }

  function triggerOrdinaryLightningCameraShake()
  {
    ordinaryShakeStartTimeMs = performance.now();
    ordinaryShakePhaseSeed = Math.random() * 1000.0;
  }

  function triggerFireworkCameraShake()
  {
    if (!guiControls || guiControls.cameraShakeEnabled === false)
      return;
    fireworkShakeStartTimeMs = performance.now();
    fireworkShakePhaseSeed = Math.random() * 1000.0;
  }

  // Camera shake is evaluated every frame, and every one of these used to
  // return a fresh {x, y} object (four or more per frame, ~250 an second). They
  // write into shared scratch objects instead: same numbers, no garbage in the
  // frame loop. Callers must consume the values before the next call.
  const shakeOffsetZero = { x : 0, y : 0 };
  const ordinaryShakeOffset = { x : 0, y : 0 };
  const superboltShakeOffset = { x : 0, y : 0 };
  const hyperboltShakeOffset = { x : 0, y : 0 };
  const fireworkShakeOffset = { x : 0, y : 0 };
  const lightningShakeOffset = { x : 0, y : 0 };

  function getOrdinaryLightningShakeOffset(nowMs)
  {
    if (ordinaryShakeStartTimeMs < 0 || SETUP_MODE)
      return shakeOffsetZero;
    const elapsedSec = (nowMs - ordinaryShakeStartTimeMs) * 0.001;
    if (elapsedSec < 0 || elapsedSec >= ORDINARY_SHAKE_DURATION_SEC) {
      ordinaryShakeStartTimeMs = -1;
      return shakeOffsetZero;
    }
    const phase = elapsedSec * 8.0;
    const angle = hashShakeStep(ordinaryShakePhaseSeed, Math.floor(phase)) * Math.PI * 2.0;
    const envelope = Math.exp(-ORDINARY_SHAKE_DECAY_PER_SEC * elapsedSec);
    const amp = 0.008 * envelope * (0.45 + 0.55 * Math.abs(Math.sin(2.0 * Math.PI * phase)));
    const denom = Math.max(canvas_aspect, 0.1) * Math.max(cam.curZoom, 0.5);
    ordinaryShakeOffset.x = amp * Math.cos(angle) / denom;
    ordinaryShakeOffset.y = amp * Math.sin(angle) / denom;
    return ordinaryShakeOffset;
  }

  function triggerSuperboltCameraShake()
  {
    superboltShakeStartTimeMs = performance.now();
    superboltShakePhaseSeed = Math.random() * 1000.0;
  }

  function triggerHyperboltCameraShake()
  {
    hyperboltShakeStartTimeMs = performance.now();
    hyperboltShakePhaseSeed = Math.random() * 1000.0;
  }

  function getSuperboltShakeOffset(nowMs)
  {
    if (superboltShakeStartTimeMs < 0 || SETUP_MODE)
      return shakeOffsetZero;
    const elapsedSec = (nowMs - superboltShakeStartTimeMs) * 0.001;
    if (elapsedSec < 0 || elapsedSec * 1000.0 >= SUPERBOLT_SHAKE_DURATION_MS) {
      superboltShakeStartTimeMs = -1;
      return shakeOffsetZero;
    }
    const decay = Math.exp(-SUPERBOLT_SHAKE_DECAY_PER_SEC * elapsedSec);
    const phaseCycles = elapsedSec * SUPERBOLT_SHAKE_HZ;
    const wave = Math.sin(2.0 * Math.PI * phaseCycles);
    const cycleIndex = Math.floor(phaseCycles);
    const angle = hashShakeStep(superboltShakePhaseSeed, cycleIndex) * Math.PI * 2.0;
    const amp = SUPERBOLT_SHAKE_PEAK_AMP * decay * wave;
    const denom = Math.max(canvas_aspect, 0.1) * Math.max(cam.curZoom, 0.5);
    superboltShakeOffset.x = (amp * Math.cos(angle)) / denom;
    superboltShakeOffset.y = (amp * Math.sin(angle)) / denom;
    return superboltShakeOffset;
  }

  function getHyperboltShakeOffset(nowMs)
  {
    if (hyperboltShakeStartTimeMs < 0 || SETUP_MODE)
      return shakeOffsetZero;
    const elapsedSec = (nowMs - hyperboltShakeStartTimeMs) * 0.001;
    if (elapsedSec < 0 || elapsedSec * 1000.0 >= HYPERBOLT_SHAKE_DURATION_MS) {
      hyperboltShakeStartTimeMs = -1;
      return shakeOffsetZero;
    }
    const decay = Math.exp(-HYPERBOLT_SHAKE_DECAY_PER_SEC * elapsedSec);
    const phaseCycles = elapsedSec * HYPERBOLT_SHAKE_HZ;
    const wave = Math.sin(2.0 * Math.PI * phaseCycles);
    const cycleIndex = Math.floor(phaseCycles);
    const angle = hashShakeStep(hyperboltShakePhaseSeed, cycleIndex) * Math.PI * 2.0;
    const amp = HYPERBOLT_SHAKE_PEAK_AMP * decay * wave;
    const denom = Math.max(canvas_aspect, 0.1) * Math.max(cam.curZoom, 0.5);
    hyperboltShakeOffset.x = (amp * Math.cos(angle)) / denom;
    hyperboltShakeOffset.y = (amp * Math.sin(angle)) / denom;
    return hyperboltShakeOffset;
  }

  function getFireworkShakeOffset(nowMs)
  {
    if (fireworkShakeStartTimeMs < 0 || SETUP_MODE)
      return shakeOffsetZero;
    const elapsedSec = (nowMs - fireworkShakeStartTimeMs) * 0.001;
    if (elapsedSec < 0 || elapsedSec >= FIREWORK_SHAKE_DURATION_SEC) {
      fireworkShakeStartTimeMs = -1;
      return shakeOffsetZero;
    }
    const phase = elapsedSec * 10.0;
    const angle = hashShakeStep(fireworkShakePhaseSeed, Math.floor(phase)) * Math.PI * 2.0;
    const envelope = Math.exp(-FIREWORK_SHAKE_DECAY_PER_SEC * elapsedSec);
    const amp = 0.010 * envelope * Math.sin(2.0 * Math.PI * phase);
    const denom = Math.max(canvas_aspect, 0.1) * Math.max(cam.curZoom, 0.5);
    fireworkShakeOffset.x = amp * Math.cos(angle) / denom;
    fireworkShakeOffset.y = amp * Math.sin(angle) / denom;
    return fireworkShakeOffset;
  }

  function getLightningShakeOffset(nowMs)
  {
    // Nothing to evaluate on a quiet frame. Besides avoiding three function
    // calls, this keeps the common frame free of shake bookkeeping entirely.
    const fireworkShakePending = typeof fireworkShakeStartTimeMs !== 'undefined' && fireworkShakeStartTimeMs >= 0;
    if (ordinaryShakeStartTimeMs < 0 && superboltShakeStartTimeMs < 0 && hyperboltShakeStartTimeMs < 0 && !fireworkShakePending)
      return shakeOffsetZero;
    // Master Camera Shake toggle (Camera folder): when off, no shake is ever
    // applied and any pending shake is forgotten, so it cannot flare back up
    // the moment the toggle is flipped back on.
    if (!guiControls || guiControls.cameraShakeEnabled === false) {
      ordinaryShakeStartTimeMs = -1;
      superboltShakeStartTimeMs = -1;
      hyperboltShakeStartTimeMs = -1;
      if (typeof fireworkShakeStartTimeMs !== 'undefined')
        fireworkShakeStartTimeMs = -1;
      return shakeOffsetZero;
    }
    const ordinary = getOrdinaryLightningShakeOffset(nowMs);
    const superbolt = getSuperboltShakeOffset(nowMs);
    const hyperbolt = getHyperboltShakeOffset(nowMs);
    const firework = fireworkShakePending ? getFireworkShakeOffset(nowMs) : shakeOffsetZero;
    lightningShakeOffset.x = ordinary.x + superbolt.x + hyperbolt.x + firework.x;
    lightningShakeOffset.y = ordinary.y + superbolt.y + hyperbolt.y + firework.y;
    return lightningShakeOffset;
  }

  // preload uniform locations for tiny performance gain
  var uniformLocation_boundaryProgram_iterNum = getUniformLoc(boundaryProgram, 'iterNum');
  gl.useProgram(boundaryProgram);
  gl.uniform1i(getUniformLoc(boundaryProgram, 'lightningDataTex'), 7);


  for (const station of weatherStations.slice()) // initial measurement may remove stations on solid terrain
    station.measure();

  // Probe while the initial loading screen is still shown and before the
  // per-frame simulation workload starts, so the probe sees display cadence.
  const animationFrameCeiling = await measureAnimationFrameCeiling();
  let lastFpsSampleTime = performance.now();
  setInterval(calcFps, 1000); // log fps
  // Start the rest of the load-time precompile queue here, one variant per frame, while the loading
  // bar is still up. Left to draw(), these starts landed after the chooser appeared: they stalled
  // the chooser and the first seconds of play (measured on SwiftShader: 2 gaps of ~0.6 s after the click,
  // none on the previous build). The loader keeps animating; the chooser appears once every variant is started.
  await drainLoadPrecompile(loadingBar);
  // The first bolt, just after the loading screen has gone. One worker, and it
  // starts a second late on purpose: the first frames are the expensive ones.
  setTimeout(startLightningTextureWorker, 1200);
  requestAnimationFrame(draw);
  await loadingBar.set(100, 'Simulation ready');
  await loadingBar.remove(true);
  // Apply the latest viewport only after every program used by the resize path
  // has been initialized. Early resize events were deliberately deferred above.
  renderResourcesReady = true;
  resizeSimulationCanvases();

  // Lightning snapshots are harvested at a frame boundary, before this frame's
  // simulation and display commands are queued. Both consumers share one queue
  // decision: a busy GPU defers both downloads, while an idle queue lets the
  // already-fenced snapshots through without waiting for this frame's work.
  function pollLightningReadbacksAtFrameBoundary(lightningActive = false)
  {
    // applyRequestedAtmosphereReset() invalidates these snapshots later in
    // this frame. Do not download the old generation before that reset.
    if (atmosphereResetRequested)
      return null;
    const manualPending = manualLightningReadback.hasPending();
    const naturalPending = !SETUP_MODE && !guiControls.paused && lightningReadback.hasPending();
    // Do not touch the queue/starvation counters on frames with no snapshot to
    // harvest. hasPending() is CPU-only and does not round-trip to the GPU.
    if (!manualPending && !naturalPending)
      return null;
    const deferDownload = gpuDownloadsDeferred();
    // The manual pending flag is part of the strike-active state, but must not
    // become a reason to postpone its own acknowledgement. The queue gate still
    // bounds both downloads and its starvation guard forces progress.
    if (manualPending)
      acknowledgeManualLightning(manualLightningReadback.poll(deferDownload));
    // The natural event consumer previously ran only in an unpaused live
    // simulation and stayed staged while a flash was active. Keep both rules so
    // setup, pause, and strike-frame timing do not change.
    return !SETUP_MODE && !guiControls.paused ? lightningReadback.poll(lightningActive || deferDownload) : null;
  }

  function pollPendingGpuReadbacks()
  {
    // This whole batch exists to harvest downloads, and a download on a frame whose GPU
    // work is still queued is a pipeline flush (see gpuDownloadsDeferred). Nothing here is
    // time-critical: skipping the batch for a frame or two only makes a storm label or a
    // tornado scan land later, and the starve guard bounds that.
    if (gpuDownloadsDeferred())
      return;
    acknowledgeManualLightning(manualLightningReadback.poll());
    // This batch runs on cap/fence-skipped ticks, which return before a frame
    // fence is added. Do not poll tornadoGate() here: a completed gate can
    // dispatch another scan, and that new query would otherwise be polled again
    // on the next skipped tick with gpuQueueBusy still false.
    // The rendered-frame path below owns both harvesting and dispatching it.
    pollTornadoScan();
    if (pendingTerrainColumnReads.length)
      pollTerrainColumnReads();
    pollTornadoSteering();
    pollTornadoDamage();
    pollStormLabelScan();
    pollWeatherStationReadback();
    pollCapeHoverReadback();
    pollGeneratorRodReadback();
    if (!guiControls.paused)
      applyPrecipitationCount(precipitationCountReadback.poll());
  }

  function draw(frameTimestamp)
  { // Runs for every animation-frame callback
    if (graphicsContextLost) // nothing left to draw with; the overlay explains why
      return;

    // Queue the next frame before doing any work: an exception inside a frame
    // must never stop the loop. A stopped loop is a permanently black canvas
    // with no visible symptom, which is exactly the failure this guards.
    requestAnimationFrame(draw);
    rafTickCount++;

    // Non-blocking GPU queue pacing: keep the unfinished frames in Chromium's command
    // queue within gpuFrameWindow so a slow GPU never builds a multi-hundred-millisecond
    // backlog. The window widens when a fence is not ready in time and narrows again
    // while frames complete promptly (see widenGpuFrameWindow), because a fixed
    // two-frame window costs real display ticks on any device whose GPU pipeline is
    // longer than that.
    //
    // Each pass of this loop is a synchronous round trip to the GPU process, so it runs
    // every other frame while the queue is within its window (half the round trips, at
    // most one extra frame of latency on the fence bookkeeping) and always when the
    // queue has reached the window, because that is the answer the gate below needs.
    if (gpuFrameFences.length > 0 && (rafTickCount % 2 === 0 || gpuFrameFences.length >= gpuFrameWindow)) {
      // Drain every fence that has already signalled, not just the oldest: a fence left
      // in the list would push the gate over its window and cost a frame that was free.
      while (gpuFrameFences.length > 0) {
        const status = gl.clientWaitSync(gpuFrameFences[0], 0, 0);
        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
          gl.deleteSync(gpuFrameFences.shift());
        } else if (status === gl.WAIT_FAILED) {
          clearGpuFrameFences();
          break;
        } else {
          break;
        }
      }
    }
    // One pointer update per frame (see the mousemove listener): everything downstream
    // reads mouseX/mouseY, from the brush to the CAPE hover.
    applyPendingPointerPosition();
    // Firework age is wall-clock based, so pause, frame caps and simulation-rate
    // changes cannot stretch or freeze the requested 2.5 s display event.
    updateFireworks(performance.now());
    // Everything queued by earlier frames has completed exactly when the fence list is
    // empty, so this is the one honest "the driver is idle" signal available to script.
    // Download sites consult it through gpuDownloadsDeferred().
    gpuQueueBusy = gpuFrameFences.length > 0;
    gpuDeferralLoggedThisFrame = false;
    gpuDownloadForcedThisFrame = false;
    pollDropletFollow();
    pollWeatherBalloonReadback();
    const renderCap = maximumFrameRateValue(guiControls.maxFrameRate);
    // A target at or above the rate the display actually delivers is not a cap, it is a
    // second clock: pacing 60 onto a 60 Hz panel makes the app skip its own ticks whenever a
    // timestamp jitters, which shows up as dropped frames for no gain. The display's rate is
    // measured once at startup (measureAnimationFrameCeiling).
    const displayRate = Number.isFinite(animationFrameCeiling) && animationFrameCeiling > 0 ? animationFrameCeiling : 0;
    const capIsBelowDisplay = renderCap && !(displayRate && renderCap >= displayRate * 0.98);
    frameCappingActive = !!capIsBelowDisplay;
    if (capIsBelowDisplay && Number.isFinite(frameTimestamp)) {
      const decision = scheduleCappedFrame(nextRenderFrameAt, frameTimestamp, 1000 / renderCap);
      if (!decision.render) {
        frameCapSkips++;
        frameCapSkipsTotal++;
        pollPendingGpuReadbacks();
        return;
      }
      nextRenderFrameAt = decision.deadline;
    } else {
      nextRenderFrameAt = 0;
    }
    if (gpuFrameFences.length >= gpuFrameWindow) {
      // The GPU is genuinely behind: this display tick cannot be used. Widen the window
      // one step so the next tick is not lost to the same backlog (and count it, so a
      // report can say whether this gate is what is costing frames).
      widenGpuFrameWindow();
      pollPendingGpuReadbacks();
      return;
    }

    // Harvest both lightning snapshots now, before simulation or display submits
    // new work. Include a pending activity probe: its answer may not have arrived
    // yet, but a strike may already be visible. The later event consumer uses this
    // saved sample; it must not poll and potentially flush the GPU again after
    // the simulation batch.
    const lightningActiveAtFrameBoundary = !SETUP_MODE && (
      iterNum <= manualLightningActiveUntil || pendingArtificialLightning.length > 0 ||
      manualLightningReadbackPending || lightningActiveDetected || lightActQueryPending);
    let completedLightning = pollLightningReadbacksAtFrameBoundary(lightningActiveAtFrameBoundary);

    // This frame will actually render, so its spacing is what the user sees. Frames
    // skipped by the cap or the fence gate are not recorded, which is the point: the
    // ring measures presented frames, not animation-frame callbacks.
    recordFrameInterval(frameTimestamp);
    // Frames this close to a detected strike are the ones the report must judge separately:
    // an average over a whole session hides a 250 ms frame that happens once per flash.
    if (lastRecordedFrameIntervalMs > 0 && frameNum - lastStrikeFrameNum <= STRIKE_FRAME_WINDOW) {
      strikeFrameStats.frames++;
      if (lastRecordedFrameIntervalMs > strikeFrameStats.frameIntervalMaxMs)
        strikeFrameStats.frameIntervalMaxMs = lastRecordedFrameIntervalMs;
    }

    if (gpuCommands)
      gpuCommands.beginFrame();
    const strikeLikelyForProfiler = !SETUP_MODE && (lightningActiveDetected ||
      iterNum <= manualLightningActiveUntil || pendingArtificialLightning.length > 0 || manualLightningReadbackPending);
    gpuProfiler.frame(frameNum, strikeLikelyForProfiler);
    // The whole frame's GPU span, so the stage breakdown can be reconciled against a
    // total instead of being read as if it were one (see createGpuPerformanceProfiler).
    // begin() is a no-op unless the frame timer was the one selected this frame.
    gpuProfiler.begin('frame');
    try {

    applyRequestedAtmosphereReset();

    let motionBlurSimulationSteps = 0;
    let artificialAttemptedThisFrame = false;
    // Query answers are collected on a fixed four-frame rotation (see gpuProbeDue) because
    // each status read is a synchronous round trip through the GPU process. The rotation is
    // right for the answers that only feed a latch, but two of them decide an *expensive*
    // pass: slot 1 says whether a strike is animating (which turns on the coverage
    // attachments and forces the bloom pyramid) and slot 3 says whether anything in the
    // frame is bright (which decides whether the pyramid runs at all). A rotation slot can
    // be three frames away, so a bolt could be on screen for three frames before either
    // answer said so - the flash's glow and its coverage resolve started late, which is
    // lightning lagging behind itself.
    //
    // A frame whose fence list is empty has no GPU work in flight, and every earlier frame
    // has completed, so a pending query is ready by definition: collecting it waits for
    // nothing. That is the same "the queue has drained" reasoning that gates downloads
    // (gpuDownloadsDeferred). So those two answers are collected on the very next frame
    // whenever the queue has drained, and on the normal rotation otherwise. A frame that is
    // behind the GPU gains no round trip it would have to pay for.
    const gpuQueueDrained = !gpuQueueBusy;
    // A completed query is useful even while older frames are still queued.
    // Availability is deliberately only read on the existing rotation or on a
    // drained queue: asking the GPU process for status on every busy frame would
    // itself become a stall. The answer, whenever harvested, is consumed at
    // once by the frame's active-state calculation below.
    const lightningProbeEarly = lightActQueryPending && gpuQueueDrained && !gpuProbeDue(1);
    if (lightActQueryPending && (gpuProbeDue(1) || gpuQueueDrained) &&
        gl.getQueryParameter(lightActQuery, gl.QUERY_RESULT_AVAILABLE)) {
      lightningActiveDetected = Boolean(gl.getQueryParameter(lightActQuery, gl.QUERY_RESULT));
      lightActQueryPending = false;
      if (lightningActiveDetected)
        fireOrBuiltTransient = true;
      if (lightningProbeEarly)
        earlyProbeAnswers.lightningActive++;
    }
    const bloomProbeEarly = bloomQueryPending && gpuQueueDrained && !gpuProbeDue(3);
    if (bloomQueryPending && (gpuProbeDue(3) || gpuQueueDrained) &&
        gl.getQueryParameter(bloomQuery, gl.QUERY_RESULT_AVAILABLE)) {
      bloomDetectedBright = Boolean(gl.getQueryParameter(bloomQuery, gl.QUERY_RESULT));
      bloomQueryPending = false;
      if (bloomProbeEarly)
        earlyProbeAnswers.bloomBright++;
    }
    if (precipQueryPending && gpuProbeDue(2) && gl.getQueryParameter(precipQuery, gl.QUERY_RESULT_AVAILABLE)) {
      precipFeedbackActiveDetected = Boolean(gl.getQueryParameter(precipQuery, gl.QUERY_RESULT));
      precipQueryPending = false;
    }
    const lightningActiveForFrame = !SETUP_MODE && (iterNum <= manualLightningActiveUntil || pendingArtificialLightning.length > 0 || manualLightningReadbackPending || lightningActiveDetected);
    if (lightningActiveForFrame) {
      gpuProfiler.markStrikeFrame();
      lightningCoverageHold = LIGHTNING_COVERAGE_HOLD_FRAMES;
    }
    const lightningCoverageHeldForFrame = lightningCoverageHold > 0;
    if (!lightningActiveForFrame && lightningCoverageHold > 0)
      lightningCoverageHold--;
    if (lightningActiveForFrame)
      fireOrBuiltTransient = true;
    // The scene and its optional lightning targets share the same strike/coverage lifetime.
    // Keep that state available before target selection; the detail pass is bounded by it.
    const lightningStateNeeded = !SETUP_MODE && (lightningActiveForFrame || lightningCoverageHeldForFrame);
    let camPanSpeed = guiControls.camSpeed;

    if (rightCtrlPressed) {
      camPanSpeed *= 0.2;
    }

    if (!airplaneMode) {
      if (upPressed) {
        // ^
        cam.changeViewYpos(-camPanSpeed / cam.curZoom);
      }
      if (downPressed) {
        // v
        cam.changeViewYpos(camPanSpeed / cam.curZoom);
      }
    }
    if (leftPressed) {
      // <
      cam.changeViewXpos(camPanSpeed / cam.curZoom);
    }
    if (rightPressed) {
      // >
      cam.changeViewXpos(-camPanSpeed / cam.curZoom);
    }
    if (plusPressed) {
      // +
      cam.changeViewZoom(camPanSpeed);
    }
    if (minusPressed) {
      // -
      cam.changeViewZoom(-camPanSpeed);
    }

    cam.move();

    prevMouseXinSim = mouseXinSim;
    prevMouseYinSim = mouseYinSim;

    mouseXinSim = screenToSimX(mouseX);
    mouseYinSim = screenToSimY(mouseY);

    if (SETUP_MODE) {
      gl.disable(gl.BLEND);
      gl.viewport(0, 0, sim_res_x, sim_res_y);
      gl.useProgram(setupProgram);
      // The setup shader uses pixel-space fragCoord for its terrain noise.
      // Restore the simulation quad explicitly: a preceding post/display pass
      // may have left its normalized-UV quad bound on the previous frame.
      gl.bindVertexArray(fluidVao);
      const setupSeed = Number.isFinite(mouseXinSim) ? mouseXinSim : sim_res_x * 0.5;
      gl.uniform1f(getUniformLoc(setupProgram, 'seed'), setupSeed);
      const displayHeight = getCanvasDisplayHeight();
      const setupHeightMult = Number.isFinite(mouseY) && Number.isFinite(displayHeight) && displayHeight > 0
        ? clamp(((displayHeight - mouseY) / displayHeight) * 2.0, 0.0, 2.0)
        : 0.5;
      gl.uniform1f(getUniformLoc(setupProgram, 'heightMult'), setupHeightMult);
      // Render to both framebuffers
      gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
      gl.drawBuffers([ gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2 ]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
      gl.drawBuffers([ gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2 ]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      // NOT SETUP MODE:

      // gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.BLEND);

      var inputType = -1;
      if (leftMousePressed) {
        if (guiControls.tool == 'TOOL_NONE')
          inputType = 0; // only flashlight on
        else if (guiControls.tool == 'TOOL_TEMPERATURE')
          inputType = 1;
        else if (guiControls.tool == 'TOOL_WATER')
          inputType = 2;
        else if (guiControls.tool == 'TOOL_SMOKE') {
          inputType = 3;
          if (!ctrlPressed && guiControls.brushIntensity > 4.5)
            fireOrBuiltTransient = true;
        } else if (guiControls.tool == 'TOOL_WIND')
          inputType = 4;
        else if (guiControls.tool == 'TOOL_WIND_PUSH')
          inputType = 5;
        else if (guiControls.tool == 'TOOL_WALL')
          inputType = 10;
        else if (guiControls.tool == 'TOOL_WALL_LAND')
          inputType = 11;
        else if (guiControls.tool == 'TOOL_WALL_SEA')
          inputType = 12;
        else if (guiControls.tool == 'TOOL_SUPER_LAKE')
          inputType = 24;
        else if (guiControls.tool == 'TOOL_SUPER_LAND')
          inputType = 25;
        else if (guiControls.tool == 'TOOL_WALL_FIRE')
          inputType = 13;
        else if (guiControls.tool == 'TOOL_WALL_URBAN')
          inputType = 14;
        else if (guiControls.tool == 'TOOL_WALL_RUNWAY')
          inputType = 15;
        else if (guiControls.tool == 'TOOL_WALL_INDUSTRIAL')
          inputType = 16;

        // Surface environment modifiers
        else if (guiControls.tool == 'TOOL_WALL_MOIST')
          inputType = 20;
        else if (guiControls.tool == 'TOOL_WALL_SNOW')
          inputType = 21;
        else if (guiControls.tool == 'TOOL_VEGETATION')
          inputType = 22;

        // Precipitation tool: paint rain/snow into the air
        else if (guiControls.tool == 'TOOL_PRECIPITATION')
          inputType = 23;

        if (inputType === 13)
          hasFireOrBuiltWalls = true;
        else if (inputType === 14 || inputType === 16) {
          hasFireOrBuiltWalls = true;
          hasUrbanIndusWalls = true;
        } else if (inputType === 15) {
          hasFireOrBuiltWalls = true;
          hasRunwayWalls = true;
        } else if (inputType === 3 && !ctrlPressed && guiControls.brushIntensity > 4.5) {
          fireOrBuiltTransient = true;
        }
      }

      // Flashlight (tool NONE, inputType 0) affects display only. Keep the
      // user-input shader disabled for it instead of selecting the brush-capable
      // variant while the mouse is held.
      const noUserInputAdv = !leftMousePressed || inputType <= 0;
      const noAirplaneAdv = !airplaneMode || (!airplane.hasCrashed() && !zPressed);
      const noSoundingAdv = effectiveSoundingForcing() === 0;
      const noGlobalAdv = guiControls.globalDrying === 0 && guiControls.globalHeating === 0 && effectiveSoundingForcing() === 0;
      advectionProgram = selectAdvectionProgram(noUserInputAdv, noAirplaneAdv, noSoundingAdv, noGlobalAdv);
      gl.useProgram(advectionProgram);
      syncAdvectionDynamicUniforms(advectionProgram);

      if (leftMousePressed) {
        var intensity = guiControls.brushIntensity;

        if (ctrlPressed) {
          intensity *= -1;
        }

        var posXinSim;

        if (guiControls.wrapHorizontally)
          posXinSim = mod(mouseXinSim, 1.0); // wrap mouse position around borders
        else
          posXinSim = clamp(mouseXinSim, 0.0, 1.0);


        let moveX = mouseXinSim - prevMouseXinSim;
        let moveY = mouseYinSim - prevMouseYinSim;

        gl.uniform4f(getUniformLoc(advectionProgram, 'userInputValues'), posXinSim, mouseYinSim, intensity, guiControls.brushSize * 0.5);
        gl.uniform1i(getUniformLoc(advectionProgram, 'wholeWidthBrush'), guiControls.wholeWidth);
        gl.uniform1f(getUniformLoc(advectionProgram, 'wholeWidthBrushWidth'), guiControls.wholeWidthBrushWidth * 0.01);
        gl.uniform1f(getUniformLoc(advectionProgram, 'windPushVelocity'), msToRawVelocity(guiControls.windPushStrengthMph * 0.44704));
        gl.uniform1f(getUniformLoc(advectionProgram, 'windPushDirection'), guiControls.windPushDirection == 'left' ? -1.0 : 1.0);
        gl.uniform1i(getUniformLoc(advectionProgram, 'windPushSetTemperature'), guiControls.windPushSetTemperature);
        gl.uniform1f(getUniformLoc(advectionProgram, 'windPushAirTemperatureC'), guiControls.windPushAirTemperatureC);
        gl.uniform1i(getUniformLoc(advectionProgram, 'windPushSetHumidity'), guiControls.windPushSetHumidity);
        gl.uniform1f(getUniformLoc(advectionProgram, 'windPushRelativeHumidity'), guiControls.windPushRelativeHumidity * 0.01);
        gl.uniform1f(getUniformLoc(advectionProgram, 'windPushVerticalVelocity'), msToRawVelocity(guiControls.windPushVerticalStrengthMph * 0.44704));
        gl.uniform1f(getUniformLoc(advectionProgram, 'windPushVapor'), clamp(guiControls.windPushVapor, 0.0, 100.0));
        gl.uniform1f(getUniformLoc(advectionProgram, 'windPushWidth'), guiControls.wholeWidthBrushWidth * 0.01);
        gl.uniform1f(getUniformLoc(advectionProgram, 'windPushDepth'), guiControls.brushSize / sim_res_y);
        gl.uniform2f(getUniformLoc(advectionProgram, 'userInputMove'), moveX, moveY);
        gl.uniform1i(getUniformLoc(advectionProgram, 'wrapHorizontally'), guiControls.wrapHorizontally);
      }
      if (inputType >= 10 && inputType !== 23)
        tornadoMaxSurfaceRow = -1;
      if (advectionProgram.__lastInputType !== inputType) {
        gl.uniform1i(getUniformLoc(advectionProgram, 'userInputType'), inputType);
        advectionProgram.__lastInputType = inputType;
      }


      // guiControls.IterPerFrame = 1.0 / timePerIteration * 3600 / 60.0;


      // Harvest fenced tornado readbacks regardless of the pause state, so a
      // batch requested just before the pause can never strand itself. Both
      // polls are a single clientWaitSync when nothing is in flight. Use the
      // same per-frame download decision as the skipped-frame batch: polling
      // these statuses on every busy rendered frame reintroduces the stall.
      if (!gpuDownloadsDeferred()) {
        gpuProfiler.cpuBegin('tornado readbacks');
        pollTornadoGate();
        pollTornadoScan();
        pollTornadoSteering();
        pollTornadoDamage();
        pollStormLabelScan();
        gpuProfiler.cpuEnd('tornado readbacks');
      }

      if (!guiControls.paused) { // Simulation part

        gpuProfiler.cpuBegin('precipitation readback poll');
        if (!gpuDownloadsDeferred())
          applyPrecipitationCount(precipitationCountReadback.poll());
        gpuProfiler.cpuEnd('precipitation readback poll');
        const sunAngle = guiControls.sunAngle;
        let nightAccelerationActive = !airplaneMode && guiControls.dayNightCycle && guiControls.accelerateNight && !guiControls.realTimeCycle && (sunAngle < 0. || sunAngle > 180.);

        if (guiControls.dayNightCycle) {
          if (airplaneMode) {
            updateSunlight(1.0 / 3600.0 / 60);                                                                    // increase solar time at real speed: 1/60 seconds per frame
          } else if (guiControls.realTimeCycle) {
            const nowMs = Date.now(); // wall-clock sync: the sim sun tracks the user's real clock and date
            lastRealTimeCycleFrameMs = nowMs;
            simDateTime = new Date(nowMs); // full date+time sync, so the seasonal tilt matches too
            updateSunlight(0);             // recompute the angle from the synced simDateTime without advancing it
            guiControls.month = Math.min(guiControls.month, 12.99); // keep the month slider in range on Dec 31
          } else {
            lastRealTimeCycleFrameMs = -1;
            updateSunlight(timePerIteration * guiControls.IterPerFrame * (nightAccelerationActive ? 10.0 : 1.0)); // increase solar time
          }
        } else {
          lastRealTimeCycleFrameMs = -1;
        }

        gl.useProgram(lightingProgram);
        gl.uniform1f(getUniformLoc(lightingProgram, 'IR_rate'), guiControls.IR_rate * (nightAccelerationActive ? 10.0 : 1.0));

        gl.viewport(0, 0, sim_res_x, sim_res_y);
        gl.clearColor(0.0, 0.0, 0.0, 0.0);

        if (!airplaneMode || airplane.hasCrashed() || frameNum % 17 == 0) { // update every 17 frames because 60 * 0.288 secs per iteration = 17.28
          let numIterations = guiControls.IterPerFrame;
          if (airplaneMode)
            numIterations = 1;
          const hasVaporGeneratorsBnd = lightningRods.some(rod => rod.isVapor);
          const hasTornadoBnd = tornadoes.length > 0;
          const hasSevereWeatherBnd = hasActiveSevereWeather();
          if (hasSevereWeatherBnd)
            severePrecipForcedUntil = iterNum + 3600;
          const precipitationNeedsBoundary = guiControls.enablePrecipitation || iterNum <= precipToolForcedUntil ||
                                             iterNum <= severePrecipForcedUntil || hasSevereWeatherBnd;
          const hasLightningSlotsBnd = guiControls.enablePrecipitation || pendingArtificialLightning.length > 0 ||
                                       fixedLightningDemo.enabled || iterNum <= manualLightningActiveUntil || iterNum <= lastLightningSlotIter + 4;
          const canSkipPrecipBnd = !hasSevereWeatherBnd && iterNum > severePrecipForcedUntil &&
                                   ((precipFeedbackCleared && !guiControls.enablePrecipitation && iterNum > precipToolForcedUntil) ||
                                    (numIterations === 1 && !precipQueryPending && !precipFeedbackActiveDetected &&
                                     !(leftMousePressed && guiControls.tool === 'TOOL_PRECIPITATION')));
          const hasFaultedPowerLines = powerLines.some(p => p.state >= 1 || p.arcGlow > 0.01);
          if (hasFaultedPowerLines)
            fireOrBuiltTransient = true;
          boundaryProgram = selectBoundaryProgram(
            canSkipPrecipBnd,
            !hasLightningSlotsBnd,
            !hasVaporGeneratorsBnd,
            !hasTornadoBnd,
            !(hasFireOrBuiltWalls || fireOrBuiltTransient)
          );
          uniformLocation_boundaryProgram_iterNum = boundaryProgram.__iterNumLoc;
          gl.useProgram(boundaryProgram);
          syncBoundaryDynamicUniforms(boundaryProgram);
          gl.uniform1i(getUniformLoc(boundaryProgram, 'tornadoWrapHorizontally'), guiControls.wrapHorizontally);
          uploadLightningRodUniforms(boundaryProgram); // vapor generators emit at the tip (cheap no-op unless the mast list changed)
          uploadPowerLineUniforms(boundaryProgram); // downed/arcing lines emit arc heat/smoke and can ignite dry brush

          gpuProfiler.begin('simulation batch');
          for (var i = 0; i < numIterations; i++) { // Simulation loop
            motionBlurSimulationSteps++;
            // calc and apply velocity
            gl.useProgram(velocityProgram);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, baseTexture_0);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
            gl.bindFramebuffer(gl.FRAMEBUFFER, velocityFrameBuff);
            gl.drawBuffers([ gl.COLOR_ATTACHMENT0 ]);
            if (i === 0) gpuProfiler.begin('velocity');
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            if (i === 0) gpuProfiler.end('velocity');

            // calc curl
            gl.useProgram(curlProgram);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
            gl.bindFramebuffer(gl.FRAMEBUFFER, curlFrameBuff);
            gl.drawBuffers([ gl.COLOR_ATTACHMENT0 ]);
            if (i === 0) gpuProfiler.begin('curl');
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            if (i === 0) gpuProfiler.end('curl');

            // calculate vorticity
            gl.useProgram(vorticityProgram);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, curlTexture);
            gl.bindFramebuffer(gl.FRAMEBUFFER, vortForceFrameBuff);
            gl.drawBuffers([ gl.COLOR_ATTACHMENT0 ]);
            if (i === 0) gpuProfiler.begin('vorticity');
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            if (i === 0) gpuProfiler.end('vorticity');

            // apply vorticity, boundary conditions and user input
            gl.useProgram(boundaryProgram);
            gl.uniform1f(uniformLocation_boundaryProgram_iterNum, iterNum);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, vortForceTexture);
            gl.activeTexture(gl.TEXTURE3);
            gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
            gl.activeTexture(gl.TEXTURE4);
            gl.bindTexture(gl.TEXTURE_2D, currentLightTexture());
            gl.activeTexture(gl.TEXTURE5);
            gl.bindTexture(gl.TEXTURE_2D, precipitationFeedbackTexture);
            gl.activeTexture(gl.TEXTURE6);
            gl.bindTexture(gl.TEXTURE_2D, precipitationDepositionTexture);
            gl.activeTexture(gl.TEXTURE7); // lightning slot array: the boundary pass ignites tree crowns from CG strokes
            gl.bindTexture(gl.TEXTURE_2D, lightningDataTextures[lightningDataSrc]);
            gl.activeTexture(gl.TEXTURE10); // rod slot array (vapor generators emit; sampler set before batch)
            gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
            gl.activeTexture(gl.TEXTURE11);
            gl.bindTexture(gl.TEXTURE_2D, tornadoDataTexture);
            gl.activeTexture(gl.TEXTURE14);
            gl.bindTexture(gl.TEXTURE_2D, severeWeatherDataTexture);
            if (powerLines.length > 0) {
              gl.activeTexture(gl.TEXTURE13);
              gl.bindTexture(gl.TEXTURE_2D, powerLineDataTexture);
            }
            if (i === 0) uploadTornadoUniforms(boundaryProgram, 11); // tornadoes: inflow, updraft, cyclostrophic suction, debris

            gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
            gl.drawBuffers([ gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2 ]);
            if (i === 0) gpuProfiler.begin('boundary');
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            if (i === 0) gpuProfiler.end('boundary');

            // calc and apply advection
            gl.useProgram(advectionProgram);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, baseTexture_0);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, waterTexture_0);
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, wallTexture_0);
            gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
            gl.drawBuffers([ gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2 ]);
            if (i === 0) gpuProfiler.begin('advection');
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            if (i === 0) gpuProfiler.end('advection');

            // calc and apply pressure
            gl.useProgram(pressureProgram);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
            gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
            gl.drawBuffers([ gl.COLOR_ATTACHMENT0, gl.NONE, gl.NONE ]);
            if (i === 0) gpuProfiler.begin('pressure');
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            if (i === 0) gpuProfiler.end('pressure');

            // calc light
            gl.useProgram(lightingProgram);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
            gl.activeTexture(gl.TEXTURE3);

            if (lightEven) {
              gl.bindTexture(gl.TEXTURE_2D, lightTexture_0);
              gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_1);
            } else {
              gl.bindTexture(gl.TEXTURE_2D, lightTexture_1);
              gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_0);
            }
            lightEven = !lightEven;

            gl.drawBuffers([ gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1 ]); // calc light
            if (i === 0) gpuProfiler.begin('lighting');
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            if (i === 0) gpuProfiler.end('lighting');
            ambientLightDirty = true;


            // move precipitation (HUGE PERFORMANCE BOTTLENECK). The Precipitation
            // tool paints real droplets, so painting forces the pass on, and it
            // stays on for a full-column fall time after the last stroke so
            // painted droplets always land.
            const paintingPrecipNow = leftMousePressed && guiControls.tool == 'TOOL_PRECIPITATION' && iterNum > 0;
            if (paintingPrecipNow)
              precipToolForcedUntil = iterNum + 3600;
            if (precipitationNeedsBoundary || !precipFeedbackCleared) {
              gl.bindFramebuffer(gl.FRAMEBUFFER, precipitationFeedbackFrameBuff);
              gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
              gl.clearBufferfv(gl.COLOR, 0, zeroColorClearValue);
              gl.clearBufferfv(gl.COLOR, 1, zeroColorClearValue);
              precipFeedbackCleared = !precipitationNeedsBoundary;
            }
            if (precipitationNeedsBoundary) {
              precipFeedbackCleared = false;
              if (precipitationEven) {
                srcVAO = precipitationVao_0;
                destTF = precipitationTF_1;
              } else {
                srcVAO = precipitationVao_1;
                destTF = precipitationTF_0;
              }

              gl.useProgram(precipitationProgram);
              uploadSevereWeatherUniforms(precipitationProgram, 14);
              gl.uniform1f(getUniformLoc(precipitationProgram, 'iterNum'), iterNum);
              gl.uniform1i(uPrecipSkipInactiveCount, (iterNum % 600 === 0) ? 0 : 1);
              // Precipitation tool: release droplets inside the brush even without
              // cloud cover, so painting the tool makes it rain/snow there. Ctrl
              // erases the painted precipitation field instead.
              const precipToolPainting = leftMousePressed && guiControls.tool == 'TOOL_PRECIPITATION' && iterNum > 0;
              if (precipToolPainting || lastPrecipBrushActive !== 0) {
                const precipBrushX = guiControls.wrapHorizontally ? mod(mouseXinSim, 1.0) : clamp(mouseXinSim, 0.0, 1.0);
                const precipBrushIntensity = ctrlPressed ? -guiControls.brushIntensity : guiControls.brushIntensity;
                gl.uniform4f(getUniformLoc(precipitationProgram, 'precipBrush'),
                             precipToolPainting ? precipBrushX : 0.0, precipToolPainting ? mouseYinSim : 0.0,
                             guiControls.brushSize * 0.5, precipToolPainting ? precipBrushIntensity : 0.0);
                gl.uniform1i(getUniformLoc(precipitationProgram, 'precipBrushActive'), precipToolPainting ? 1 : 0);
                gl.uniform1i(getUniformLoc(precipitationProgram, 'precipBrushWrap'), guiControls.wrapHorizontally ? 1 : 0);
                lastPrecipBrushActive = precipToolPainting ? 1 : 0;
              }
              gl.enable(gl.BLEND);
              gl.blendFunc(gl.ONE, gl.ONE); // add everything together
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
              gl.activeTexture(gl.TEXTURE1);
              gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
              gl.activeTexture(gl.TEXTURE2);
              gl.bindTexture(gl.TEXTURE_2D, lightningDataTextures[lightningDataSrc]);
              gl.activeTexture(gl.TEXTURE14);
              gl.bindTexture(gl.TEXTURE_2D, severeWeatherDataTexture);

              gl.bindVertexArray(srcVAO);
              gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, destTF);
              gl.beginTransformFeedback(gl.POINTS);
              gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
              if (i === 0) gpuProfiler.begin('precipitation');
              if (drawGateQuerySupported && !precipQueryPending && i === numIterations - 1 && !precipQuery)
                precipQuery = gl.createQuery();
              const pq = drawGateQuerySupported && !precipQueryPending && i === numIterations - 1 ? precipQuery : null;
              if (pq) gl.beginQuery(gl.ANY_SAMPLES_PASSED, pq);
              gl.drawArrays(gl.POINTS, 0, NUM_DROPLETS);
              if (pq) {
                gl.endQuery(gl.ANY_SAMPLES_PASSED);
                precipQueryPending = true;
              }
              if (i === 0) gpuProfiler.end('precipitation');
              gl.endTransformFeedback();
              gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);

              // Queue a snapshot without forcing this frame to wait for the GPU.
              if (iterNum % 600 == 0) {
                const source = precipitationEven ? precipVertexBuffer_1 : precipVertexBuffer_0;
                gpuProfiler.cpuBegin('precipitation readback request');
                applyPrecipitationCount(precipitationCountReadback.request(source, precipitationBufferGeneration));
                gpuProfiler.cpuEnd('precipitation readback request');
              }

              gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
              gl.disable(gl.BLEND);
              gl.bindVertexArray(fluidVao); // set screenfilling rect again
              precipitationEven = !precipitationEven;


            }

            // Queue due demo events before deciding whether the slot pass is needed.
            updateFixedLightningSchedule();
            // The slot pass also runs for manually queued strikes when rain is off.
            if (guiControls.enablePrecipitation || pendingArtificialLightning.length > 0) {
              // Strike slot manager: a new strike takes a free slot and every
              // running strike keeps its own until its animation is over, so
              // strikes never cut each other short. Ping-pong the slot array.
              gl.bindVertexArray(fluidVao);
              gl.disable(gl.BLEND);
              const lightningDst = 1 - lightningDataSrc;
              gl.useProgram(lightningLocationProgram);
              gl.uniform1f(getUniformLoc(lightningLocationProgram, 'iterNum'), iterNum);
              const manualStrike = !artificialAttemptedThisFrame && !manualLightningReadbackPending && iterNum > 0 ? pendingArtificialLightning[0] : null;
              gl.uniform4f(getUniformLoc(lightningLocationProgram, 'artificialStrike'),
                           manualStrike ? manualStrike.x : 0, manualStrike ? manualStrike.y : 0, 2.8, manualStrike ? 1 : 0);
              gl.uniform1f(getUniformLoc(lightningLocationProgram, 'artificialStrikeVariant'),
                           artificialVariantUniforms[manualStrike ? manualStrike.variant : guiControls.artificialLightningVariant] ?? 0);
              // A lightning-generator strike carries its cloud source and tip Y
              gl.uniform2f(getUniformLoc(lightningLocationProgram, 'artificialExtras'),
                           manualStrike && manualStrike.variant === 'lightning_generator' && manualStrike.cloudSource ? manualStrike.cloudSource.x : 0,
                           manualStrike && manualStrike.variant === 'lightning_generator' && manualStrike.tipY !== undefined ? manualStrike.tipY : -1.0);
              uploadLightningRodUniforms(lightningLocationProgram); // rods capture CG strikes
              uploadPowerLineUniforms(lightningLocationProgram); // power pylons & spans also attract nearby CG strikes

              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, precipitationFeedbackTexture);
              gl.activeTexture(gl.TEXTURE1);
              gl.bindTexture(gl.TEXTURE_2D, lightningDataTextures[lightningDataSrc]);
              gl.activeTexture(gl.TEXTURE2);
              gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
              gl.activeTexture(gl.TEXTURE3);
              gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
              gl.activeTexture(gl.TEXTURE4);
              gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
              if (powerLines.length > 0) {
                gl.activeTexture(gl.TEXTURE5);
                gl.bindTexture(gl.TEXTURE_2D, powerLineDataTexture);
              }
              gl.bindFramebuffer(gl.FRAMEBUFFER, lightningDataFrameBuffs[lightningDst]);
              gl.viewport(0, 0, numLightningSlots, 2);
              gl.drawBuffers([ gl.COLOR_ATTACHMENT0 ]);
              if (i === 0) gpuProfiler.begin('lightning slots');
              gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
              if (i === 0) gpuProfiler.end('lightning slots');
              gl.viewport(0, 0, sim_res_x, sim_res_y);
              lightningDataSrc = lightningDst;
              lastLightningSlotIter = iterNum;
              lightningRenderStateCleared = false;
              if (manualStrike) {
                artificialAttemptedThisFrame = true;
                // The click has passed its coordinate/terrain checks and the
                // slot pass has been submitted. Start the quiet crackle now,
                // rather than waiting for the fenced slot download. A full
                // slot array can still reject it; that optimistic sound is the
                // deliberate immediate-audio policy. Thunder stays fenced.
                if (guiControls.sound && soundSystem && !playedManualFlashStrikes.has(manualStrike)) {
                  soundSystem.soundLightningFlash?.(manualStrike.x, manualStrike.y,
                    manualFlashSoundIntensity(manualStrike));
                  playedManualFlashStrikes.add(manualStrike);
                }
                // Keep the click queued until its fenced GPU snapshot confirms
                // whether the slot was accepted. Never issue it twice in flight.
                const sample = {strike: manualStrike, iteration: iterNum, generation: lightningReadbackGeneration};
                gpuProfiler.cpuBegin('manual lightning readback request');
                const request = manualLightningReadback.request(lightningDataFrameBuffs[lightningDataSrc], sample);
                gpuProfiler.cpuEnd('manual lightning readback request');
                if (request.accepted) {
                  manualLightningReadbackPending = !request.result;
                  acknowledgeManualLightning(request.result);
                }
              }

            }

            if (iterNum % 208 == 0) { // ~every 60 in game seconds:  0.00008 *3600 * 208 = 59.9
              gpuProfiler.cpuBegin('station readback');
              measureWeatherStations();
              updateWeatherBalloons();
              gpuProfiler.cpuEnd('station readback');
            }
            if (!airplaneMode) {
              iterNum++;
            }
          }
          gpuProfiler.end('simulation batch');

        }

        if (airplaneMode) {
          iterNum++; // make sure iterNum increases every frame for nice lightning
          airplane.takeUserInput();
          airplane.move();
        }

        // Poll an earlier GPU snapshot without blocking the render loop. One
        // reusable pack buffer is sufficient; do not overwrite an in-flight read.
        const lightningReadbackTick = !SETUP_MODE && (guiControls.enablePrecipitation || iterNum <= manualLightningActiveUntil) &&
                                      iterNum != lastSuperboltCheckIteration &&
                                      (superboltCheckFrame++ % 6) === 0;
        const lightningSoundDue = guiControls.sound && lightningReadbackTick;
        // No consumer needs the regular lightning snapshot when thunder,
        // camera shake and rod capture are all disabled. Manual strike
        // acknowledgements have their own independent readback.
        const superboltCheckDue = guiControls.cameraShakeEnabled !== false && lightningReadbackTick;
        if (guiControls.cameraShakeEnabled === false) {
          lastOrdinaryShakeIteration = iterNum;
          lastSuperboltShakeIteration = iterNum;
          lastHyperboltShakeIteration = iterNum;
        }
        const hasPowerLines = typeof powerLines !== 'undefined' && powerLines.length > 0;
        // Power lines poll the lightning readback only while lightning is active; idle lines no longer force it.
        const strikePollReady = (lightningRods.length > 0 || (hasPowerLines && lightningActiveForFrame)) &&
                                (guiControls.enablePrecipitation || iterNum <= manualLightningActiveUntil) &&
                                iterNum != lastRodCaptureCheckIteration &&
                                (rodCaptureFrame++ % 4) === 0;
        const rodCaptureCheckDue = lightningRods.length > 0 && strikePollReady;
        gpuProfiler.cpuBegin('station readback poll');
        if (!gpuDownloadsDeferred())
          pollWeatherStationReadback(); // fence-polled; never blocks
        gpuProfiler.cpuEnd('station readback poll');
        const powerLineStrikeDue = hasPowerLines && strikePollReady;
        // completedLightning was harvested at the frame boundary, before this
        // frame's simulation and display commands were queued.
        if (completedLightning && completedLightning.generation !== lightningReadbackGeneration)
          completedLightning = null; // a simulation reset superseded this snapshot
        gpuProfiler.cpuBegin('lightning event query poll');
        // Slot 0 of the GPU probe cycle: the gate's answer only decides whether a slot
        // readback is worth requesting, so it is asked on its own frame rather than every one.
        const lightningEventReady = lightningEventGate.poll(lightningReadbackGeneration,
          lightningSoundDue || rodCaptureCheckDue || powerLineStrikeDue || superboltCheckDue,
          gpuProbeDue(0));
        gpuProfiler.cpuEnd('lightning event query poll');
        if (lightningSoundDue || rodCaptureCheckDue || powerLineStrikeDue || superboltCheckDue) {
          gpuProfiler.cpuBegin('lightning event query request');
          // The same asynchronous event snapshot feeds ordinary, superbolt and
          // hyperbolt camera impulses and power-line damage; never filter the GPU
          // predicate to exceptional strike classes, or ordinary strikes are lost.
          lightningEventGate.request(lightningDataTextures[lightningDataSrc], iterNum, lightningReadbackGeneration, false);
          gpuProfiler.cpuEnd('lightning event query request');
        }
        if (!completedLightning && lightningEventReady &&
            (guiControls.sound || guiControls.cameraShakeEnabled !== false || lightningRods.length > 0 || hasPowerLines)) {
          gpuProfiler.cpuBegin('lightning readback request');
          const request = lightningReadback.request(lightningDataFrameBuffs[lightningDataSrc], {
            sound: guiControls.sound, superbolt: guiControls.cameraShakeEnabled !== false, iteration: iterNum,
            generation: lightningReadbackGeneration
          });
          gpuProfiler.cpuEnd('lightning readback request');
          if (request.accepted) {
            lightningEventGate.accepted(iterNum);
            if (guiControls.sound) lastLightningSoundCheckIteration = iterNum;
            if (guiControls.cameraShakeEnabled !== false) lastSuperboltCheckIteration = iterNum;
            lastRodCaptureCheckIteration = iterNum;
            completedLightning = request.result;
          }
        }
        if (completedLightning) {
          strikeFrameStats.strikes++;
          lastStrikeFrameNum = frameNum;
          if (completedLightning.superbolt) {
            let newestOrdinaryIter = lastOrdinaryShakeIteration;
            let newestSuperboltIter = lastSuperboltShakeIteration;
            let newestHyperboltIter = lastHyperboltShakeIteration;
            for (let slot = 0; slot < numLightningSlots; slot++) {
              const start = Math.round(lightningDataValues[slot * 4 + START_ITERNUM_INDEX]);
              if (start > completedLightning.iteration)
                continue;
              const metaOffset = (numLightningSlots + slot) * 4;
              const strikeClass = lightningDataValues[metaOffset + 3];
              if (strikeClass < 0.5 && start > newestOrdinaryIter)
                newestOrdinaryIter = start;
              if (strikeClass >= 1.5) {
                if (start > newestHyperboltIter)
                  newestHyperboltIter = start;
              } else if (strikeClass >= 0.5) {
                if (start > newestSuperboltIter)
                  newestSuperboltIter = start;
              }
            }
            if (newestOrdinaryIter > lastOrdinaryShakeIteration) {
              lastOrdinaryShakeIteration = newestOrdinaryIter;
              triggerOrdinaryLightningCameraShake();
            }
            if (newestHyperboltIter > lastHyperboltShakeIteration) {
              lastHyperboltShakeIteration = newestHyperboltIter;
              triggerHyperboltCameraShake(); // hyperbolt alone, not stacked on the superbolt shake
            } else if (newestSuperboltIter > lastSuperboltShakeIteration) {
              lastSuperboltShakeIteration = newestSuperboltIter;
              triggerSuperboltCameraShake();
            }
          }

          if (lightningRods.length > 0 || powerLines.length > 0) {
            let capturesUpdated = false;
            for (let slot = 0; slot < numLightningSlots; slot++) {
              const start = Math.round(lightningDataValues[slot * 4 + START_ITERNUM_INDEX]);
              if (start <= 0 || start > completedLightning.iteration || countedSlotStartIter[slot] === start)
                continue;
              countedSlotStartIter[slot] = start;
              const targetX = lightningDataValues[slot * 4 + 0];
              const strikeIntensity = lightningDataValues[slot * 4 + 3];
              const metaType = lightningDataValues[(numLightningSlots + slot) * 4 + 1];
              const isCGStrike = strikeIntensity > 1.0 && Math.abs(metaType - 2.0) >= 0.5 && metaType < 3.5;
              if (isCGStrike) {
                if (powerLines.length > 0)
                  damagePowerLinesFromStrike(targetX, start, strikeIntensity);
                if (lightningRods.some(rod => Math.abs(targetX - rod.x) < 1e-4)) {
                  lightningRodCaptures++;
                  capturesUpdated = true;
                }
              }
            }
            if (capturesUpdated)
              updateLightningRodStatus();
          }

          if (completedLightning.sound && guiControls.sound) {
            gpuProfiler.cpuBegin('lightning sound');
            // thunder belongs to the newest strike in the slot array that we have
            // not heard yet (several strikes can be in flight at once now)
            let newestSlot = -1;
            let newestIteration = lastLightningSoundIteration;
            for (let slot = 0; slot < numLightningSlots; slot++) {
              const start = Math.round(lightningDataValues[slot * 4 + START_ITERNUM_INDEX]);
              const metaZ = lightningDataValues[(numLightningSlots + slot) * 4 + 2];
              // Manual clicks already have an immediate crackle and their own
              // fenced thunder acknowledgement; do not consume them twice here.
              if (metaZ < -0.5 || metaZ >= 10.0)
                continue;
              if (start > newestIteration && start <= completedLightning.iteration) {
                newestIteration = start;
                newestSlot = slot;
              }
            }
            if (newestSlot >= 0) {
              const targetX = lightningDataValues[newestSlot * 4 + 0];
              const originY = lightningDataValues[newestSlot * 4 + 1];
              const strikeIntensity = lightningDataValues[newestSlot * 4 + 3];
              const metaOffset = (numLightningSlots + newestSlot) * 4;
              const originX = lightningDataValues[metaOffset + 0];
              const metaType = lightningDataValues[metaOffset + 1];
              const targetY = lightningDataValues[metaOffset + 2];
              const strikeClassMetaW = lightningDataValues[metaOffset + 3];
              const isSuperbolt = strikeClassMetaW >= 0.5;
              const strikeSoundMult = strikeClassMetaW >= 1.5 ? 2.5 : (isSuperbolt ? 1.5 : 1.0);
              if (Math.abs(metaType - 5.0) >= 0.25)
                soundSystem.soundLightningFlash?.(targetX, originY, strikeIntensity);
              if (Math.abs(metaType - 5.0) < 0.25) {
                // Ignore legacy upward-leader slots from older saved simulations.
              } else if (metaType >= 3.5) {
                // Positive intra-cloud flash: strong cloud rumble at the origin cell via cc*.mp3.
                soundSystem.soundThunder(targetX, originY, Math.min(Math.pow(strikeIntensity, 2.0), 1.0));
              } else if (metaType >= 1.5) {
                // Cloud-to-cloud endpoints stay in one tile; sound follows their actual midpoint.
                const midX = 0.5 * (targetX + originX);
                const midY = 0.5 * (originY + targetY);
                const ccThunderGain = metaType >= 2.5 ? 1.0 : 0.67; // +CC ~50% stronger than -CC while staying in cc*.mp3
                soundSystem.soundThunder(midX, midY, ccThunderGain);
              } else if (Math.abs(metaType - 1.0) < 0.25) {
                // External positive CG: normalize [4.6, 5.4] slot tag back to normal-CG thunder scale.
                const extBaseIntensity = clamp(1.8 + (strikeIntensity - 4.6) * 2.0, 1.8, 3.4);
                soundSystem.soundThunder(targetX, originY, Math.pow(extBaseIntensity, 2.0) * 1.5 * strikeSoundMult);
              } else {
                soundSystem.soundThunder(targetX, originY, Math.pow(strikeIntensity, 2.0) * strikeSoundMult);
              }
              lastLightningSoundIteration = newestIteration;
              lastPlayedLightningSoundIteration = newestIteration;
            }
            gpuProfiler.cpuEnd('lightning sound');
          }
        } else if (!guiControls.sound || (!guiControls.enablePrecipitation && iterNum > manualLightningActiveUntil && !manualLightningReadbackPending)) {
          lastLightningSoundIteration = iterNum;
          lastLightningSoundCheckIteration = iterNum;
        }

        // Lightning generator rods: once a frame, see whether a cloud has
        // drifted over any placed generator. If one has, queue the discharge —
        // the slot manager pulls it from the bounded artificial queue and the
        // strike lands on the rod's tip. Runs once per frame (not per
        // iteration), throttled further by the per-rod cooldown.
        if (!gpuDownloadsDeferred())
          pollGeneratorRodReadback();
        if (iterNum > lastLightningGeneratorScanIteration + 2 && iterNum % 15 === 0) {
          lastLightningGeneratorScanIteration = iterNum;
          tryLightningGeneratorStrike();
        }

        // Tornado lifecycle: spin fed vortices up, spun-down ones rope out, and
        // every few hundred iterations scan the whole column to see whether deep
        // convection + wind shear + low-level rotation demand a new one.
        updateTornadoes(iterNum);
        updatePowerLines(iterNum);
        if (guiControls.tornadoFormation && iterNum >= lastTornadoScanIteration + TORNADO_SCAN_INTERVAL &&
            performance.now() - lastTornadoScanTime >= TORNADO_SCAN_MIN_MS) {
          lastTornadoScanIteration = iterNum;
          lastTornadoScanTime = performance.now();
          tornadoFormationScan(iterNum);
        } else if (!guiControls.tornadoFormation && guiControls.showStormLabels &&
                   iterNum >= lastStormScanIteration + TORNADO_SCAN_INTERVAL &&
                   performance.now() - lastStormScanTime >= TORNADO_SCAN_MIN_MS) {
          lastStormScanIteration = iterNum;
          lastStormScanTime = performance.now();
          runStormLabelScan(iterNum);
        }

      } // end of simulation part

      if (guiControls.showGraph) {
        gpuProfiler.cpuBegin('sounding graph');
        soundingGraph.draw(Math.floor(Math.abs(mod(mouseXinSim * sim_res_x, sim_res_x))), Math.floor(mouseYinSim * sim_res_y));
        gpuProfiler.cpuEnd('sounding graph');
      }

    } // END OF NOT SETUP MODE


    let cursorType = 1.0; // normal circular brush
    windPushControlsVisibilityUpdater();
    if (guiControls.tool == 'TOOL_WIND_PUSH') {
      cursorType = 3.0; // configurable wind push area
    } else if (!SETUP_MODE && (guiControls.tool == 'TOOL_DERECHO' || guiControls.tool == 'TOOL_MICROBURST')) {
      cursorType = 0; // placement is a click, not a continuous brush stroke
    } else if (!SETUP_MODE && guiControls.tool == 'TOOL_POWER_LINE') {
      cursorType = 8.0; // power line pylon placement preview
    } else if (!SETUP_MODE && guiControls.tool == 'TOOL_SUPER_LIGHTNING_ROD') {
      cursorType = 5.0;
    } else if (!SETUP_MODE && guiControls.tool == 'TOOL_VAPOR_GENERATOR') {
      cursorType = 6.0; // vent stack & ~12 px vapor production circle preview
    } else if (!SETUP_MODE && guiControls.tool == 'TOOL_TORNADO') {
      cursorType = 7.0; // funnel outline: debris tip at the base flaring to cloud base
    } else if (!SETUP_MODE && (guiControls.tool == 'TOOL_LIGHTNING_ROD' || guiControls.tool == 'TOOL_LIGHTNING_GENERATOR')) {
      cursorType = 4.0; // lightning rod mast & protection reach preview
    } else if (guiControls.wholeWidth) {
      cursorType = 2.0;   // cursor whole width brush
    } else if (SETUP_MODE || (inputType <= 0 && !bPressed && (guiControls.tool == 'TOOL_NONE' || guiControls.tool == 'TOOL_STATION' || guiControls.tool == 'TOOL_BALLOON'))) {
      cursorType = 0;     // cursor off sig
    }

    gl.useProgram(postProcessingProgram);

    if (cursorType != 0 && cursorType < 4.0 && !sunIsUp) {
      // working at night
      gl.uniform1f(getUniformLoc(postProcessingProgram, 'exposure'), 2.0);
    } else {
      gl.uniform1f(getUniformLoc(postProcessingProgram, 'exposure'), guiControls.exposure);
    }

    if (inputType == 0) {
      // clicking while tool is set to flashlight(NONE)
      // enable flashlight
      cursorType += 0.55;
    }

    // Follow droplet at the old 10 Hz request rate, but stage the vertex and
    // defer its download through the shared GPU queue policy. The fence snapshot
    // is consumed on a later frame; the previous overlay and camera position
    // remain visible until then.
    if (dropletFollowID >= 0 && dropletFollowReadback) {
      const dropletFollowNowMs = performance.now();
      if (dropletFollowNowMs - lastDropletFollowUpdateMs >= 100 && !dropletFollowReadback.hasPending()) {
        lastDropletFollowUpdateMs = dropletFollowNowMs;
        const source = precipitationEven ? precipVertexBuffer_0 : precipVertexBuffer_1;
        const sample = dropletFollowReadback.request(source, dropletFollowID, precipitationBufferGeneration);
        applyDropletFollowSample(sample);
      }
    }

    if (airplaneMode) {
      airplane.display();
    }

    // render to canvas
    gl.useProgram(realisticDisplayProgram);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); // null is canvas. Realistic modes rebind to the HDR target; the diagnostic display modes below draw straight into this binding, so it must stay.
    gl.viewport(0, 0, canvas.width, canvas.height);
    // The realistic post pass covers the canvas. Diagnostic world meshes may
    // not; their conditional clear is performed after the view is calculated.


    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);

    if (!SETUP_MODE && guiControls.displayMode == 'DISP_CAPE' &&
        frameNum - lastCapeColumnUpdateFrame >= 30) {
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, capeColumnFBO.frameBuffer);
      gl.drawBuffers([ gl.COLOR_ATTACHMENT0 ]);
      gl.viewport(0, 0, capeColumnFBO.width, capeColumnFBO.height);
      gl.useProgram(capeColumnProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
      gl.bindVertexArray(fluidVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      lastCapeColumnUpdateFrame = frameNum;
    }

    const shakeOffset = getLightningShakeOffset(performance.now());
    const renderViewX = cam.curXpos + shakeOffset.x;
    const renderViewY = cam.curYpos + shakeOffset.y;

    // The previous view is compared field by field and then overwritten in
    // place: this used to allocate a fresh three-element array plus a closure
    // for .some() on every frame, for a three-number comparison.
    const previousTemporalView = temporalPreviousView;
    const postProcessingViewChanged = SETUP_MODE || guiControls.displayMode != 'DISP_REAL' ||
        temporalPreviousDisplayMode != guiControls.displayMode ||
        !previousTemporalView ||
        renderViewX != previousTemporalView[0] ||
        renderViewY != previousTemporalView[1] ||
        cam.curZoom != previousTemporalView[2];
    if (!guiControls.temporalAAEnabled || postProcessingViewChanged) {
      temporalHistoryValid = false;
    }
    // The lightweight shutter keeps only the previous view, not a framebuffer.
    // Reprojection remains valid through camera moves; setup and display-mode
    // switches invalidate it for one frame so the next shutter starts cleanly.
    // At zero strength skip even the velocity fetch and view bookkeeping.
    const motionBlurConsuming = guiControls.motionBlurEnabled && guiControls.motionBlurIntensity > 0;
    const motionBlurViewChanged = SETUP_MODE || temporalPreviousDisplayMode != guiControls.displayMode || !motionBlurPreviousView;
    motionBlurHistoryValid = motionBlurConsuming && !motionBlurViewChanged;
    if (previousTemporalView) {
      previousTemporalView[0] = renderViewX;
      previousTemporalView[1] = renderViewY;
      previousTemporalView[2] = cam.curZoom;
    } else {
      temporalPreviousView = [renderViewX, renderViewY, cam.curZoom];
    }
    temporalPreviousDisplayMode = guiControls.displayMode;

    const sceneHdrFBO = selectZoomHdrFBO(cam.curZoom, guiControls.displayMode == 'DISP_REAL' && !SETUP_MODE,
                                         lightningStateNeeded);
    // Keep the illumination cache on the ordinary HDR target, not the temporary
    // zoom/strike scene target. Scene sampling is normalized to that target's
    // screen rectangle, so alternating scene targets must not dispose and
    // reallocate this cache on every strike. A real HDR resize still replaces it.
    const lightningIlluminationTarget = guiControls.displayMode == 'DISP_REAL' && !SETUP_MODE
      ? ensureLightningIlluminationTarget(hdrFBO || sceneHdrFBO) : null;
    let lightningIlluminationUpdatedThisFrame = false;
    // A cached display variant is safe only after this frame's state draw has
    // written all six rows. Otherwise the default shader keeps its fallback.
    let lightningColorCacheReady = false;
    // Resolve every actual 2x HDR target in display space, including the user-selected
    // HDR scale. Averaging bright HDR samples before clipping makes thin channels
    // fill a whole output pixel, regardless of the extra source resolution.
    const zoomSupersampleActive = sceneHdrFBO.width >= canvas.width * 2 && sceneHdrFBO.height >= canvas.height * 2;
    if (zoomSupersampleActive !== previousZoomSupersampleActive) {
      temporalHistoryValid = false;
      motionBlurHistoryValid = false;
    }
    previousZoomSupersampleActive = zoomSupersampleActive;
    if (guiControls.displayMode == 'DISP_REAL') {
      // Held, not literal: see LIGHTNING_COVERAGE_HOLD_FRAMES.
      if (!SETUP_MODE && (lightningStateNeeded || guiControls.enablePrecipitation || iterNum <= lastLightningSlotIter + 2048 || !lightningRenderStateCleared || lightningRenderStateRodVersion !== lightningRodsVersion)) {
        // Only 36 fragments compute strike age, lifetime, flicker, intensity,
        // variant curves, colour and channel bounds; scene pixels consume that state directly.
        gl.bindVertexArray(fluidVao);
        gl.disable(gl.BLEND);
        gl.useProgram(lightningRenderStateProgram);
        gl.uniform1f(getUniformLoc(lightningRenderStateProgram, 'iterNum'), iterNum);
        gl.uniform2f(getUniformLoc(lightningRenderStateProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform1f(getUniformLoc(lightningRenderStateProgram, 'cellHeight'), cellHeight);
        uploadLightningRodUniforms(lightningRenderStateProgram);
        lightningRenderStateRodVersion = lightningRodsVersion;
        gl.activeTexture(gl.TEXTURE10);
        gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, lightningDataTextures[lightningDataSrc]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, lightningRenderStateFrameBuff);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        gl.viewport(0, 0, numLightningSlots, 6);
        gpuProfiler.begin('lightning render state');
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gpuProfiler.end('lightning render state');
        lightningColorCacheReady = true;

        // Fold the six slot states into a 1 x 1 flag the full-screen scene pass
        // can test with a single texelFetch instead of scanning every slot per
        // pixel. Cheap (six taps on a 1 x 1 target) and exact.
        gl.bindFramebuffer(gl.FRAMEBUFFER, lightningActiveFrameBuff);
        gl.viewport(0, 0, 1, 1);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        gl.clearBufferfv(gl.COLOR, 0, clearLightningBloom);
        gl.useProgram(lightningActiveGateProgram);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, lightningRenderStateTexture);
        if (drawGateQuerySupported && !lightActQueryPending && !lightActQuery)
          lightActQuery = gl.createQuery();
        const lq = drawGateQuerySupported && !lightActQueryPending ? lightActQuery : null;
        if (lq) gl.beginQuery(gl.ANY_SAMPLES_PASSED, lq);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (lq) {
          gl.endQuery(gl.ANY_SAMPLES_PASSED);
          lightActQueryPending = true;
        }

        // Bounds have their own single-attachment target and program. In
        // particular, never add COLOR_ATTACHMENT1 to the active/event FBO.
        if (lightningDetailBoundsReady) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, lightningDetailBoundsFrameBuff);
          gl.viewport(0, 0, 1, 1);
          gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
          gl.clearBufferfv(gl.COLOR, 0, zeroColorClearValue);
          gl.useProgram(lightningDetailBoundsProgram);
          gl.bindTexture(gl.TEXTURE_2D, lightningRenderStateTexture);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, lightningActiveFrameBuff);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        if (lightningIlluminationTarget && lightningStateNeeded) {
          gl.disable(gl.SCISSOR_TEST);
          gl.bindVertexArray(fluidVao);
          gl.useProgram(lightningIlluminationProgram);
          gl.uniform2f(getUniformLoc(lightningIlluminationProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
          gl.uniform3f(getUniformLoc(lightningIlluminationProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
          gl.uniform1f(getUniformLoc(lightningIlluminationProgram, 'Xmult'), horizontalDisplayMult);
          gl.uniform2f(getUniformLoc(lightningIlluminationProgram, 'texelSize'), texelSizeX, texelSizeY);
          gl.uniform2f(getUniformLoc(lightningIlluminationProgram, 'resolution'), sim_res_x, sim_res_y);
          gl.uniform1f(getUniformLoc(lightningIlluminationProgram, 'cellHeight'), cellHeight);
          gl.activeTexture(gl.TEXTURE8);
          gl.bindTexture(gl.TEXTURE_2D, lightningDataTextures[lightningDataSrc]);
          gl.activeTexture(gl.TEXTURE11);
          gl.bindTexture(gl.TEXTURE_2D, lightningRenderStateTexture);
          gl.activeTexture(gl.TEXTURE12);
          gl.bindTexture(gl.TEXTURE_2D, lightningActiveTexture);
          gl.bindFramebuffer(gl.FRAMEBUFFER, lightningIlluminationTarget.frameBuffer);
          gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
          gl.viewport(0, 0, lightningIlluminationTarget.width, lightningIlluminationTarget.height);
          gl.disable(gl.BLEND);
          gpuProfiler.begin('lightning illumination');
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          gpuProfiler.end('lightning illumination');
          lightningIlluminationUpdatedThisFrame = true;
        }
        lightningRenderStateCleared = !(lightningStateNeeded || guiControls.enablePrecipitation || iterNum <= lastLightningSlotIter + 2048);
      }

      if (ambientLightDirty) { //  Ambient Light Calculation
        // Half-res emitted-light pyramid (1000x150 base -> ~240x135..2x1): pass 0
        // step 0 overwrites ambientLightFBOs[0] directly without a prior clear,
        // eliminating full-res clears and 75% of pyramid fillrate cleanly.
        if (frameNum % 2 === 0) {
        gpuProfiler.begin('ambient blur');
        gl.bindVertexArray(postProcessingVao);

        if (ambientLightFBOs.length) {
        let prevFBO = emittedLightFBO; // the previous FBO

        gl.useProgram(bloomBlurProgram);
        gl.disable(gl.BLEND);

        for (let blurTimes = 0; blurTimes < 2; blurTimes++) { // blur twice for smoother result

          // downsample
          for (let i = (blurTimes === 0 ? 0 : 1); i < ambientLightFBOs.length; i++) {
            let destFBO = ambientLightFBOs[i];
            gl.uniform2f(uBloomBlurTexelSize, prevFBO.texelSizeX, prevFBO.texelSizeY);

            gl.viewport(0, 0, destFBO.width, destFBO.height);

            // bind texture
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, prevFBO.texture);

            gl.bindFramebuffer(gl.FRAMEBUFFER, destFBO.frameBuffer);
            // gl.drawBuffers([ gl.BACK ]);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // draw to destFBO

            prevFBO = destFBO;
          }

          // upsample and add
          gl.blendFunc(gl.ONE, gl.ONE); // add to the existing texture in the framebuffer
          gl.enable(gl.BLEND);

          for (let i = ambientLightFBOs.length - 2; i >= 0; i--) {
            let destFBO = ambientLightFBOs[i];

            gl.uniform2f(uBloomBlurTexelSize, prevFBO.texelSizeX, prevFBO.texelSizeY);

            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, prevFBO.texture);

            gl.viewport(0, 0, destFBO.width, destFBO.height);
            gl.bindFramebuffer(gl.FRAMEBUFFER, destFBO.frameBuffer);
            // gl.drawBuffers([ gl.BACK ]);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // draw to destFBO

            prevFBO = destFBO;
          }
          gl.disable(gl.BLEND);
        }
        }
        gl.bindVertexArray(fluidVao);
        gpuProfiler.end('ambient blur');
        ambientLightDirty = false;
        }
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, sceneHdrFBO.frameBuffer); // render to hdr framebuffer
      // gl.viewport(0, 0, sim_res_x, sim_res_y);
      gl.viewport(0, 0, sceneHdrFBO.width, sceneHdrFBO.height);
      // Bloom reads the shared HDR scene directly; there is no separate
      // full-resolution lightning-bloom attachment.
      let hasLightningCoverage = false;
      if (lightningStateNeeded) {
        const coverageStartMs = performance.now();
        hasLightningCoverage = ensureLightningCoverageTarget(sceneHdrFBO);
        strikeFrameStats.coverageAllocMs += performance.now() - coverageStartMs;
      }
      if (hasLightningCoverage !== lightningCoverageOn) {
        // One of these per strike is unavoidable (the scene pass needs three attachments
        // while a bolt is on screen). More than that is the flapping this round removed.
        lightningCoverageOn = hasLightningCoverage;
        strikeFrameStats.coverageTransitions++;
      }
      // Allocate/reallocate on a quiet frame when possible. A strike then reuses
      // the cached target instead of paying a first-flash allocation hitch.
      if (!SETUP_MODE && !lightningStateNeeded && lightningDetailBoundsReady)
        selectLightningDetailFBO(true, true, hdrFBO);
      // Foreground overlays stay on the ordinary scene path. The detail target
      // is only for clear-air channel pixels, where it cannot erase a rod,
      // power line, cursor or aircraft.
      const lightningDetailSceneSafe = lightningRods.length === 0 && powerLines.length === 0 &&
                                       cursorType === 0 && !airplaneMode;
      const lightningDetailTarget = lightningStateNeeded && hasLightningCoverage && lightningDetailSceneSafe
        ? selectLightningDetailFBO(true, lightningDetailBoundsReady, hdrFBO) : null;
      const lightningDetailActive = !!lightningDetailTarget && lightningStateNeeded && lightningDetailSceneSafe;
      // Target creation may have bound its own FBO and viewport. Restore the
      // scene target before any clear or display draw in this frame.
      gl.bindFramebuffer(gl.FRAMEBUFFER, sceneHdrFBO.frameBuffer);
      gl.viewport(0, 0, sceneHdrFBO.width, sceneHdrFBO.height);
      const skyCoversViewport = displayMeshCoversViewport(renderViewX, renderViewY, cam.curZoom,
        horizontalDisplayMult, 45.0, sim_aspect, canvas_aspect);
      if (!skyCoversViewport) {
        // The sky uses a transformed world mesh, not a fullscreen pass. Clear
        // both scene and lightning background where that mesh cannot draw.
        gl.drawBuffers(hasLightningCoverage ? [gl.COLOR_ATTACHMENT0, gl.NONE, gl.COLOR_ATTACHMENT2] : [gl.COLOR_ATTACHMENT0]);
        gl.clearBufferfv(gl.COLOR, 0, clearDisplayBackground);
        if (hasLightningCoverage) gl.clearBufferfv(gl.COLOR, 2, clearDisplayBackground);
      }
      if (hasLightningCoverage) {
        // Attachment 2 is cleared above only when the sky does not cover it.
        // Attachment 3
        // (coverage mask) is written only by the realistic pass with alpha
        // exactly 0.0 under ONE, ONE_MINUS_SRC_ALPHA blending — i.e. an
        // additive accumulation onto the previous content — so it MUST start
        // from zeros every frame.
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3]);
        gl.clearBufferfv(gl.COLOR, 3, clearLightningBloom);
      }
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      // Covered views need no extra clear; uncovered views were cleared above.

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, currentLightTexture());
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, noiseTexture);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, surfaceTextureMap);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, curlTexture);
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, precipitationFeedbackTexture);


      // draw background
      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_2D, airplane.directionIsLeft ? A380Texture : A380_R_Texture); // A380Texture
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, ambientLightFBOs[0].texture);
      gl.activeTexture(gl.TEXTURE10);
      gl.bindTexture(gl.TEXTURE_2D, A380GearTexture);

      skyBackgroundDisplayProgram = selectSkyBackgroundDisplayProgram(!hasLightningCoverage, !airplaneMode);
      updateBackgroundMediaTexture();
      ensureBackgroundMediaTextures();
      gl.useProgram(skyBackgroundDisplayProgram);
      // Convert the world-space shake into the same screen-UV direction as the
      // transformed sky mesh. Uploaded media otherwise stays screen-fitted.
      syncBackgroundMediaUniforms(skyBackgroundDisplayProgram, sceneHdrFBO.width, sceneHdrFBO.height,
        shakeOffset.x * cam.curZoom * 0.5,
        shakeOffset.y * canvas_aspect * cam.curZoom * 0.5);
      syncSkyDynamicUniforms(skyBackgroundDisplayProgram);
      gl.uniform2f(getUniformLoc(skyBackgroundDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
      gl.uniform3f(getUniformLoc(skyBackgroundDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
      gl.uniform1f(getUniformLoc(skyBackgroundDisplayProgram, 'Xmult'), horizontalDisplayMult);
      gl.uniform1f(getUniformLoc(skyBackgroundDisplayProgram, 'iterNum'), iterNum);
      gl.uniform1f(getUniformLoc(skyBackgroundDisplayProgram, 'sunAngle'), (guiControls.sunAngle - 90.0) * degToRad);

      gl.drawBuffers(hasLightningCoverage ? [gl.COLOR_ATTACHMENT0, gl.NONE, gl.COLOR_ATTACHMENT2] : [gl.COLOR_ATTACHMENT0]);

      const simNdcY0 = (-1.0 + renderViewY * sim_aspect) * cam.curZoom * (canvas_aspect / sim_aspect);
      const simNdcY1 = (1.0 + renderViewY * sim_aspect) * cam.curZoom * (canvas_aspect / sim_aspect);
      const simBottomPx = Math.max(0, Math.min(sceneHdrFBO.height, Math.floor((simNdcY0 * 0.5 + 0.5) * sceneHdrFBO.height)));
      const simTopPx = Math.max(0, Math.min(sceneHdrFBO.height, Math.ceil((simNdcY1 * 0.5 + 0.5) * sceneHdrFBO.height)));
      const hasValidBand = simBottomPx <= simTopPx;
      const rodsActiveNow = lightningRods.length > 0;
      const aboveSkyVisible = simTopPx < sceneHdrFBO.height &&
        (rodsActiveNow || powerLines.length > 0 || cursorType !== 0 || fireworksActiveForFrame);
      const bandTopPx = aboveSkyVisible ? sceneHdrFBO.height : Math.min(sceneHdrFBO.height, simTopPx + 1);
      const skyScissorActive = !SETUP_MODE && skyCoversViewport && hasValidBand && simBottomPx > 1;
      if (skyScissorActive) {
        const skyScissorY = Math.max(0, simBottomPx - 1);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, skyScissorY, sceneHdrFBO.width, sceneHdrFBO.height - skyScissorY);
      }
      gpuProfiler.begin('sky');
      const skyMediaTexture = backgroundMedia && backgroundMedia.ready && backgroundMediaTexture
        ? backgroundMediaTexture : backgroundMediaPlaceholderTexture;
      withBackgroundMediaTextureBinding(skyMediaTexture, () => {
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // draw to hdrFramebuffer
      });
      gpuProfiler.end('sky');
      if (skyScissorActive)
        gl.disable(gl.SCISSOR_TEST);

      gl.enable(gl.BLEND);
      // Premultiplied alpha: the realistic display premultiplies its surface
      // colour by coverage and adds the lightning's emitted light with alpha 0,
      // so a bolt brightens whatever is behind it instead of darkening by (1 - a).
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);


      // draw clouds and terrain
      const vectorsActiveNow = cam.curZoom / sim_res_x > 0.003 && displayVectorField !== 0.0;
      const singleMrtNow = !hasLightningCoverage;
      const canSplitSubsurface = !SETUP_MODE && hasValidBand && simBottomPx > 0 && simBottomPx < bandTopPx && cursorType === 0;
      // Fireworks need the complete scene band, including above-sky fragments;
      // keep the original split predicate intact for all quiet frames.
      const splitSubsurfaceForFrame = canSplitSubsurface && !fireworksActiveForFrame;
      // Artwork still arriving: one band per frame (see pumpLightningTextureUpload).
      pumpLightningTextureUpload();
      const wantedLightningTexNum = Math.floor(iterNum / 400) % numLightningTextures;
      if (wantedLightningTexNum >= lightningTexturesReady)
        startLightningTextureWorker();
      // Only a *completed* tile is ever sampled. With the banded upload, tile 0 spends
      // its first frames as uninitialized memory, so while nothing is ready at all the
      // 1x1 placeholder is bound instead (see lightningPlaceholderTexture).
      const lightningTexReady = lightningTexturesReady > 0;
      const lightningTexNum = lightningTexReady
        ? Math.min(wantedLightningTexNum, lightningTexturesReady - 1) : 0;

      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, lightningTexReady ? lightningTextures[lightningTexNum] : lightningPlaceholderTexture);
      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_2D, lightningDataTextures[lightningDataSrc]);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, ambientLightFBOs[0].texture);
      gl.activeTexture(gl.TEXTURE10);
      gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
      gl.activeTexture(gl.TEXTURE11);
      gl.bindTexture(gl.TEXTURE_2D, lightningRenderStateTexture);
      gl.activeTexture(gl.TEXTURE12);
      gl.bindTexture(gl.TEXTURE_2D, lightningActiveTexture);
      gl.activeTexture(gl.TEXTURE14);
      gl.bindTexture(gl.TEXTURE_2D, lightningDetailBoundsTexture);
      gl.activeTexture(gl.TEXTURE13);
      gl.bindTexture(gl.TEXTURE_2D, powerLineDataTexture);
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, lightningIlluminationTarget
        ? lightningIlluminationTarget.texture : baseTexture_1);
      if (hasLightningCoverage)
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3]);

      const bindRealisticCommonUniforms = (prog, detailOnly = false) => {
        gl.useProgram(prog);
        gl.uniform1i(getUniformLoc(prog, 'lightningDetailOnly'), detailOnly ? 1 : 0);
        gl.uniform1i(getUniformLoc(prog, 'lightningSceneDetailEnabled'), !detailOnly && lightningDetailActive ? 1 : 0);
        const prevRealisticSolar = realisticDisplaySolarCache.get(prog);
        if (!prevRealisticSolar || prevRealisticSolar.sunAngle !== currentRealisticSunAngle || prevRealisticSolar.minShadowLight !== minShadowLight) {
          gl.uniform1f(getUniformLoc(prog, 'sunAngle'), currentRealisticSunAngle);
          gl.uniform1f(getUniformLoc(prog, 'minShadowLight'), minShadowLight);
          realisticDisplaySolarCache.set(prog, { sunAngle: currentRealisticSunAngle, minShadowLight });
        }
        gl.uniform2f(getUniformLoc(prog, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(prog, 'view'), renderViewX, renderViewY, cam.curZoom);
        gl.uniform1f(getUniformLoc(prog, 'Xmult'), horizontalDisplayMult);
        gl.uniform1f(getUniformLoc(prog, 'iterNum'), iterNum);
        gl.uniform1i(getUniformLoc(prog, 'lightningIlluminationEnabled'),
                     lightningIlluminationUpdatedThisFrame && !!lightningIlluminationTarget ? 1 : 0);
        gl.uniform2f(getUniformLoc(prog, 'lightningIlluminationSceneTexelSize'),
                     1.0 / sceneHdrFBO.width, 1.0 / sceneHdrFBO.height);
        // The detail pass is a lightning channel target, never a firework
        // target. Ordinary scene variants share this bounded event table.
        gl.uniform1i(getUniformLoc(prog, 'fireworkCount'), (!detailOnly && !SETUP_MODE) ? fireworkEvents.length : 0);
        gl.uniform4fv(getUniformLoc(prog, 'fireworkEvents[0]'), fireworkEventUniforms);
        gl.uniform4fv(getUniformLoc(prog, 'fireworkStyles[0]'), fireworkStyleUniforms);
      };

      pumpLazyFragmentVariants();
      pumpRealisticBuildQueue();
      pumpLoadPrecompile();

      const bandDefs = realisticBandDefs({
        singleMrt: singleMrtNow, lightning: lightningStateNeeded, colorCache: lightningColorCacheReady,
        rods: rodsActiveNow, cursor: cursorType !== 0, power: powerLines.length > 0,
        canSplit: splitSubsurfaceForFrame, disableAboveSky: !aboveSkyVisible && !SETUP_MODE && hasValidBand
      });

      // A band variant that is still compiling draws with the closest linked variant that has
      // the same output layout; the frame never waits on a compile.
      const realisticDisplayProgram = bandDefs.length
        ? (getRealisticDisplayVariant(bandDefs, false) || realisticFallbackProgram(bandDefs) || getRealisticDisplayVariant(bandDefs, true))
        : selectRealisticDisplayProgram(false, false, false);

      gpuProfiler.begin('scene');
      if (splitSubsurfaceForFrame) {
        const subProg = singleMrtNow ? subsurfaceDisplayProgram : subsurfaceDisplayCoverageProgram;
        bindRealisticCommonUniforms(subProg);
        const subH = Math.min(sceneHdrFBO.height, simBottomPx + 1);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, 0, sceneHdrFBO.width, subH);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        bindRealisticCommonUniforms(realisticDisplayProgram);
        if (cursorType !== 0) setBrushCursor(realisticDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1f(getUniformLoc(realisticDisplayProgram, 'displayVectorField'), vectorsActiveNow ? displayVectorField : 0.0);
        if (lightningStateNeeded) {
          gl.uniform1f(getUniformLoc(realisticDisplayProgram, 'originalBoltBottomU'), originalBoltBottomUs[lightningTexNum]);
          gl.uniform4fv(getUniformLoc(realisticDisplayProgram, 'lightningPath'), lightningPaths[lightningTexNum]);
        }
        if (rodsActiveNow) {
          uploadLightningRodUniforms(realisticDisplayProgram);
          gl.activeTexture(gl.TEXTURE10);
          gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
        }
        if (powerLines.length > 0) {
          uploadPowerLineUniforms(realisticDisplayProgram);
          gl.activeTexture(gl.TEXTURE13);
          gl.bindTexture(gl.TEXTURE_2D, powerLineDataTexture);
        }
        const airStart = Math.max(0, simBottomPx - 1);
        gl.scissor(0, airStart, sceneHdrFBO.width, Math.max(1, bandTopPx - airStart));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disable(gl.SCISSOR_TEST);
      } else {
        bindRealisticCommonUniforms(realisticDisplayProgram);
        setBrushCursor(realisticDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1f(getUniformLoc(realisticDisplayProgram, 'displayVectorField'), vectorsActiveNow ? displayVectorField : 0.0);
        if (lightningStateNeeded) {
          gl.uniform1f(getUniformLoc(realisticDisplayProgram, 'originalBoltBottomU'), originalBoltBottomUs[lightningTexNum]);
          gl.uniform4fv(getUniformLoc(realisticDisplayProgram, 'lightningPath'), lightningPaths[lightningTexNum]);
        }
        if (rodsActiveNow) {
          uploadLightningRodUniforms(realisticDisplayProgram);
          gl.activeTexture(gl.TEXTURE10);
          gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
        }
        if (powerLines.length > 0) {
          uploadPowerLineUniforms(realisticDisplayProgram);
          gl.activeTexture(gl.TEXTURE13);
          gl.bindTexture(gl.TEXTURE_2D, powerLineDataTexture);
        }
        const fullScissor = !SETUP_MODE && hasValidBand && bandTopPx < sceneHdrFBO.height && !fireworksActiveForFrame;
        if (fullScissor) {
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(0, 0, sceneHdrFBO.width, Math.max(1, bandTopPx));
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // draw to hdr framebuffer
        if (fullScissor)
          gl.disable(gl.SCISSOR_TEST);
      }
      gpuProfiler.end('scene');

      if (lightningDetailActive) {
        // The detail pass needs the full-MRT layout. Use its precompiled cached
        // variant only when this frame's state prepass made row 5 available;
        // otherwise retain the compatible full-MRT fallback program.
        const lightningDetailDisplayProgram = lightningColorCacheReady
          ? (realisticDisplayVariantsByKey.get('LIGHTNING_COLOR_CACHE') || lightningDetailFallbackDisplayProgram)
          : lightningDetailFallbackDisplayProgram;
        // Channel/coverage only: no sky or terrain color is written to this target.
        // The active bounds gate makes fragments outside the strike cheap and the
        // final composite samples this target only where coverage is nonzero.
        gl.bindFramebuffer(gl.FRAMEBUFFER, lightningDetailTarget.frameBuffer);
        gl.viewport(0, 0, lightningDetailTarget.width, lightningDetailTarget.height);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE, gl.NONE, gl.COLOR_ATTACHMENT3]);
        gl.clearBufferfv(gl.COLOR, 0, clearLightningBloom);
        gl.clearBufferfv(gl.COLOR, 3, clearLightningBloom);
        gl.disable(gl.SCISSOR_TEST);
        gl.disable(gl.BLEND);
        bindRealisticCommonUniforms(lightningDetailDisplayProgram, true);
        setBrushCursor(lightningDetailDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1f(getUniformLoc(lightningDetailDisplayProgram, 'displayVectorField'), vectorsActiveNow ? displayVectorField : 0.0);
        gl.uniform1f(getUniformLoc(lightningDetailDisplayProgram, 'originalBoltBottomU'), originalBoltBottomUs[lightningTexNum]);
        const detailPathLocation = getUniformLoc(lightningDetailDisplayProgram, 'lightningPath');
        gl.uniform4fv(detailPathLocation, lightningPaths[lightningTexNum]);
        if (rodsActiveNow) {
          uploadLightningRodUniforms(lightningDetailDisplayProgram);
          gl.activeTexture(gl.TEXTURE10);
          gl.bindTexture(gl.TEXTURE_2D, rodDataTexture);
        }
        if (powerLines.length > 0) {
          uploadPowerLineUniforms(lightningDetailDisplayProgram);
          gl.activeTexture(gl.TEXTURE13);
          gl.bindTexture(gl.TEXTURE_2D, powerLineDataTexture);
        }
        gpuProfiler.begin('lightning detail');
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gpuProfiler.end('lightning detail');
        gl.bindFramebuffer(gl.FRAMEBUFFER, sceneHdrFBO.frameBuffer);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      }
      if (hasLightningCoverage)
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

      gl.disable(gl.BLEND);

      // Post processing:

      gl.bindVertexArray(postProcessingVao);

      // Clear transient fire/wall demand for the next frame. It no longer
      // forces bloom; the HDR bright-pass query alone decides that.
      fireOrBuiltTransient = false;
      let bloomActiveThisFrame = false;
      // Terrain setup is a construction preview, not a live HDR scene: skip
      // bloom completely there. Lightning, aircraft, fire and tool selection
      // never force the pyramid; the HDR query decides from actual scene content.
      if (!SETUP_MODE && guiControls.bloomEnabled) {
        if (bloomFBOs.length) {
        // The asynchronous bright-pass answer is the only reason to rebuild
        // the pyramid on devices with queries. Without query support, retain
        // the ordinary always-on fallback.
        const bloomFullNeeded = bloomDetectedBright || !drawGateQuerySupported;
        const useUngatedBrightPass = !drawGateQuerySupported;
        const pyramidAge = bloomPyramidFrameNum < 0 ? Infinity : frameNum - bloomPyramidFrameNum;
        gpuProfiler.begin('bloom');
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, sceneHdrFBO.texture);
        gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFBOs[0].frameBuffer); // brightPartsFrameBuffer
        gl.viewport(0, 0, bloomFBOs[0].width, bloomFBOs[0].height);
        gl.drawBuffers([ gl.COLOR_ATTACHMENT0 ]);
        // Bolt-free background on unit 1 (the scene itself when no coverage target exists).
        const bloomLightningScale = hasLightningCoverage ? LIGHTNING_BLOOM_SCALE : 1.0;
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, hasLightningCoverage ? sceneHdrFBO.lightningBackgroundTexture : sceneHdrFBO.texture);
        // Without that target the bright pass reads the strike gate to know a bolt is in the scene.
        const bloomLightningInScene = !SETUP_MODE && !hasLightningCoverage;
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, lightningActiveTexture);
        // Each strike type's glow strength. Without the target there is no bolt to scale.
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, hasLightningCoverage ? sceneHdrFBO.lightningCoverageTexture : sceneHdrFBO.texture);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, lightningDetailActive ? lightningDetailTarget.texture : sceneHdrFBO.texture);
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, lightningDetailActive && lightningDetailTarget.lightningCoverageTexture
          ? lightningDetailTarget.lightningCoverageTexture : sceneHdrFBO.texture);
        gl.activeTexture(gl.TEXTURE0);

        // The scene pass scissors itself to the simulation band; bloom must not inherit
        // that. A scissored bright pass leaves zero outside the band, which cuts a straight
        // line through the glow of anything near the edge.
        gl.disable(gl.SCISSOR_TEST);
        // The bright pass always defines the WHOLE target, every frame it runs, and it
        // always runs unscissored. It used to be an optimisation - clear only
        // occasionally, then discard the dark pixels and write only the simulation band -
        // and the two cuts could be seen on screen: the base outside the band was zero,
        // so the bloom of anything near a band edge was sliced off along a straight line,
        // and a target that was not cleared kept bright texels from earlier frames. Both
        // read as hard-edged white rectangles that came and went with a moving light.
        // The saving that matters is skipping the pyramid below; held frames also
        // skip this pass because its destination is the pyramid being reused. The
        // band scissor and the "already zeroed?" bookkeeping bought a quarter-screen
        // of half-resolution fill and cost correctness in exchange.
        // bloomFBOs[0] is both the bright-pass destination and the base of a
        // completed pyramid. Do not overwrite it while that pyramid is being
        // held for composition; the pending query can still be collected at the
        // frame boundary, and normal probing resumes when the hold expires.
        if (!bloomFullNeeded && pyramidAge <= BLOOM_PYRAMID_HOLD_FRAMES) {
          // Reuse the completed pyramid without running the bright pass.
        } else if (useUngatedBrightPass) {
          bloomGateFrames.forced++;
          // Without queries there is no asynchronous gate; write every pixel.
          gl.useProgram(isolateBrightPartsProgram);
          gl.uniform1f(getUniformLoc(isolateBrightPartsProgram, 'lightningBloomScale'), bloomLightningScale);
          gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningInScene'), bloomLightningInScene);
          gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningCoverageEnabled'), hasLightningCoverage);
          gl.uniform1i(getUniformLoc(isolateBrightPartsProgram, 'lightningDetailEnabled'), lightningDetailActive);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // render bright parts to seperate texture
        } else {
          bloomGateFrames.gated++;
          // The gated path discards its dark pixels, so every pixel it does not write has
          // to be zeroed here - every frame, not once. A clear is a fast clear of a
          // half-resolution 16F target, which is cheaper than the extra fill it replaces.
          gl.clearBufferfv(gl.COLOR, 0, clearLightningBloom);
          // The discard variant is still what makes the occlusion query mean "something
          // on screen is bright" rather than "something is on screen": dark fragments are
          // discarded before they reach the query.
          gl.useProgram(isolateBrightPartsGateProgram);
          gl.uniform1f(getUniformLoc(isolateBrightPartsGateProgram, 'lightningBloomScale'), bloomLightningScale);
          gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningInScene'), bloomLightningInScene);
          gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningCoverageEnabled'), hasLightningCoverage);
          gl.uniform1i(getUniformLoc(isolateBrightPartsGateProgram, 'lightningDetailEnabled'), lightningDetailActive);
          if (drawGateQuerySupported && !bloomQueryPending && !bloomQuery)
            bloomQuery = gl.createQuery();
          const q = drawGateQuerySupported && !bloomQueryPending ? bloomQuery : null;
          if (q) gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          if (q) {
            gl.endQuery(gl.ANY_SAMPLES_PASSED);
            bloomQueryPending = true;
          }
        }

        // Fireworks are known-bright HDR content, so do not wait for the
        // asynchronous bright-pass answer to discover them on their first frame.
        // The ordinary query remains the source of truth after the event ends.
        if (fireworksActiveForFrame)
          bloomDetectedBright = true;
        // "Nothing is bright" is an answer about a frame one probe cycle old, so trusting it
        // on its own drops the glow while the scene is still emitting light. A pyramid this
        // recent is reused instead (see BLOOM_PYRAMID_HOLD_FRAMES); past the hold the gate
        // skips exactly as before.
        if (!bloomFullNeeded && pyramidAge <= BLOOM_PYRAMID_HOLD_FRAMES) {
          bloomActiveThisFrame = true;
          bloomGateFrames.heldPyramid++;
          bloomGateFrames.reusedPyramid++;
          gpuProfiler.end('bloom');
        } else if (!bloomFullNeeded) {
          bloomActiveThisFrame = false;
          bloomGateFrames.skippedNoBloom++;
          gpuProfiler.end('bloom');
        } else {
          bloomActiveThisFrame = true;
          bloomPyramidView[0] = renderViewX;
          bloomPyramidView[1] = renderViewY;
          bloomPyramidView[2] = cam.curZoom;
          // BLOOM
          let prevFBO = bloomFBOs[0]; // the previous FBO

          gl.useProgram(bloomBlurProgram);

          // downsample
          for (let i = 1; i < bloomFBOs.length; i++) {
            let destFBO = bloomFBOs[i];
            gl.uniform2f(uBloomBlurTexelSize, prevFBO.texelSizeX, prevFBO.texelSizeY);

            gl.viewport(0, 0, destFBO.width, destFBO.height);

            // bind texture
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, prevFBO.texture);

            gl.bindFramebuffer(gl.FRAMEBUFFER, destFBO.frameBuffer);
            // gl.drawBuffers([ gl.BACK ]);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // draw to destFBO

            prevFBO = destFBO;
          }

          // upsample and add
          // Every level adds at full weight. The bright pass keeps lightning bounded, so the
          // coarse levels' wide tail cannot turn a thin channel into a white oval.
          gl.blendFunc(gl.ONE, gl.ONE); // add to the existing texture (Niels747's original)
          gl.enable(gl.BLEND);

          for (let i = bloomFBOs.length - 2; i >= 0; i--) {
            let destFBO = bloomFBOs[i];

            gl.uniform2f(uBloomBlurTexelSize, prevFBO.texelSizeX, prevFBO.texelSizeY);

            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, prevFBO.texture);

            gl.viewport(0, 0, destFBO.width, destFBO.height);
            gl.bindFramebuffer(gl.FRAMEBUFFER, destFBO.frameBuffer);
            // gl.drawBuffers([ gl.BACK ]);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // draw to destFBO

            prevFBO = destFBO;
          }

          gl.disable(gl.BLEND);
          bloomPyramidFrameNum = frameNum;
          gpuProfiler.end('bloom');
        }
        }
      }
      if (guiControls.temporalAAEnabled && !temporalHistoryTexture)
        createTemporalHistoryTexture();
      // Both post programs are precompiled. Selecting between them never compiles a
      // shader here, including on a strike or a graphics-settings change.
      const targetPostExposure = SETUP_MODE ? SETUP_POST_EXPOSURE : ((cursorType != 0 && cursorType < 4.0 && !sunIsUp) ? 2.0 : guiControls.exposure);
      // Both programs were linked during loading. In this state the full shader's
      // zoom branch is its else branch and its TAA/FXAA/motion-blur conditions are
      // false, so the simplified main is exactly the same output. Any effect requiring
      // the full main keeps the original program; source effects remain in mappedColor.
      const useFastPostProcessing = !zoomSupersampleActive &&
        !guiControls.temporalAAEnabled && !guiControls.fxaaEnabled && !motionBlurConsuming;
      postProcessingProgram = useFastPostProcessing ? postProcessingFastProgram : fullPostProcessingProgram;
      gl.useProgram(postProcessingProgram);
      if (postExposureCache.get(postProcessingProgram) !== targetPostExposure) {
        gl.uniform1f(getUniformLoc(postProcessingProgram, 'exposure'), targetPostExposure);
        postExposureCache.set(postProcessingProgram, targetPostExposure);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sceneHdrFBO.texture);
      // draw-time sampler validation covers every statically used sampler, even
      // ones this frame never actually taps (TAA is off by default, and the
      // motion-blur trail is gated on motionBlurHistoryValid). Units 1 and 2
      // can still hold the textures
      // the HDR pass bound — and unit 2 can hold the signed-integer wall
      // texture (RGBA8I). A float sampler sampling an integer texture is
      // GL_INVALID_OPERATION at draw time, the whole fullscreen draw is
      // discarded and the canvas stays black. Never leave a non-float texture
      // on those units.
      gl.activeTexture(gl.TEXTURE1);
      if (bloomFBOs.length) // bloom may have been turned off if its target is not renderable
        gl.bindTexture(gl.TEXTURE_2D, bloomFBOs[0].texture);
      else
        gl.bindTexture(gl.TEXTURE_2D, sceneHdrFBO.texture);
      gl.activeTexture(gl.TEXTURE2);
      if (temporalHistoryTexture)
        gl.bindTexture(gl.TEXTURE_2D, temporalHistoryTexture);
      else
        gl.bindTexture(gl.TEXTURE_2D, sceneHdrFBO.texture);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, baseTexture_1); // fluid state: scene velocity for motion blur
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, hasLightningCoverage ? sceneHdrFBO.lightningCoverageTexture : sceneHdrFBO.texture);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, hasLightningCoverage ? sceneHdrFBO.lightningBackgroundTexture : sceneHdrFBO.texture);
      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_2D, lightningDetailActive ? lightningDetailTarget.texture : sceneHdrFBO.texture);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, lightningDetailActive && lightningDetailTarget.lightningCoverageTexture
        ? lightningDetailTarget.lightningCoverageTexture : sceneHdrFBO.texture);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'lightningCoverageEnabled'), hasLightningCoverage);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'lightningDetailEnabled'), lightningDetailActive);
      gl.uniform1f(getUniformLoc(postProcessingProgram, 'motionBlurIterPerFrame'), motionBlurSimulationSteps);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'motionBlurWrap'), guiControls.wrapHorizontally);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'bloomEnabled'), bloomActiveThisFrame);
      // A pyramid reused from the previous view is in that view's screen space: without
      // this remap a zoom, pan or shake leaves its glow beside the bolt as a ghost.
      let bloomScale = 0, bloomOffsetX = 0, bloomOffsetY = 0;
      if (bloomActiveThisFrame && bloomPyramidFrameNum >= 0 && bloomPyramidFrameNum !== frameNum) {
        // A held pyramid belongs to the view in which it was built. Reproject
        // it for any camera move, not just an alternate lightning frame.
        bloomScale = bloomPyramidView[2] / cam.curZoom - 1;
        let dx = bloomPyramidView[0] - renderViewX;
        dx -= 2 * Math.round(dx / 2); // the horizontal view position wraps
        const dy = bloomPyramidView[1] - renderViewY;
        bloomOffsetX = 0.5 * (dx * bloomPyramidView[2] - bloomScale);
        bloomOffsetY = 0.5 * (dy * canvas_aspect * bloomPyramidView[2] - bloomScale);
      }
      gl.uniform4f(getUniformLoc(postProcessingProgram, 'bloomReprojection'), bloomScale, bloomScale, bloomOffsetX, bloomOffsetY);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'toneMappingEnabled'), guiControls.filmicToneMapping);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'zoomSupersampleEnabled'), zoomSupersampleActive);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'spatialUpscalingEnabled'), guiControls.spatialUpscalingEnabled && (sceneHdrFBO.width < canvas.width || sceneHdrFBO.height < canvas.height));
      gl.uniform2f(getUniformLoc(postProcessingProgram, 'canvasTexelSize'), 1.0 / canvas.width, 1.0 / canvas.height);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'fxaaEnabled'), guiControls.fxaaEnabled);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'temporalAAEnabled'), guiControls.temporalAAEnabled);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'temporalHistoryValid'), temporalHistoryValid);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'motionBlurEnabled'), motionBlurConsuming);
      gl.uniform1i(getUniformLoc(postProcessingProgram, 'motionBlurHistoryValid'), motionBlurHistoryValid);
      gl.uniform1f(getUniformLoc(postProcessingProgram, 'motionBlurStrength'), guiControls.motionBlurIntensity);
      // Neighborhood clamp and FXAA must step by the *source* (HDR) texel,
      // which is finer than one canvas pixel when HDR is supersampled.
      gl.uniform2f(getUniformLoc(postProcessingProgram, 'outputTexelSize'), 1.0 / sceneHdrFBO.width, 1.0 / sceneHdrFBO.height);
      gl.uniform3f(getUniformLoc(postProcessingProgram, 'motionBlurView'), renderViewX, renderViewY, cam.curZoom);
      const mbPrev = motionBlurPreviousView || [renderViewX, renderViewY, cam.curZoom];
      gl.uniform3f(getUniformLoc(postProcessingProgram, 'motionBlurPrevView'), mbPrev[0], mbPrev[1], mbPrev[2]);
      gl.uniform2f(getUniformLoc(postProcessingProgram, 'motionBlurAspects'), sim_aspect, canvas_aspect);

      if (SETUP_MODE) {
        gl.uniform1f(getUniformLoc(postProcessingProgram, 'exposure'), SETUP_POST_EXPOSURE);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null); // null is canvas
      gl.viewport(0, 0, canvas.width, canvas.height);
      // No clear here: the post pass writes every fragment of the fullscreen quad.

      gl.drawBuffers([ gl.BACK ]);
      gpuProfiler.begin('post');
      // One post pass is enough: the lightweight shutter samples the current
      // mapped scene directly and needs no unblurred canvas capture or copy.
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // draw to canvas
      gpuProfiler.end('post');

      // TAA alone needs a canvas history copy. Motion blur has no recursive
      // exposure: it reprojects the current scene with the previous view only.
      if (guiControls.temporalAAEnabled && !SETUP_MODE && temporalHistoryTexture) {
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, temporalHistoryTexture);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, canvas.width, canvas.height);
        temporalHistoryValid = true;
      } else {
        temporalHistoryValid = false;
      }

      if (motionBlurConsuming && !SETUP_MODE) {
        motionBlurPreviousView = [renderViewX, renderViewY, cam.curZoom];
      } else {
        motionBlurHistoryValid = false;
        motionBlurPreviousView = null;
      }

      gl.bindVertexArray(fluidVao);

      if (guiControls.showDrops) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        // These droplets are drawn straight to the default framebuffer at canvas
        // resolution and were the only full-screen pass outside every timer, so a
        // profiled frame could not say whether they were cheap or half the frame.
        gpuProfiler.begin('precipitation display');
        // draw drops over clouds
        // draw precipitation
        gl.useProgram(precipDisplayProgram);
        gl.uniform2f(getUniformLoc(precipDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(precipDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        gl.bindVertexArray(precipitationEven ? precipitationVao_0 : precipitationVao_1);
        gl.drawArrays(gl.POINTS, 0, NUM_DROPLETS);
        gl.bindVertexArray(fluidVao); // set screenfilling rect again
        gl.disable(gl.BLEND);
        gpuProfiler.end('precipitation display');
      }



    } else {
      // Diagnostics draw a transformed one-height world mesh directly to the
      // default framebuffer; clear uncovered margins instead of showing old frames.
      if (!displayMeshCoversViewport(renderViewX, renderViewY, cam.curZoom,
                                    horizontalDisplayMult, 1.0, sim_aspect, canvas_aspect)) {
        gl.drawBuffers([gl.BACK]);
        gl.clearBufferfv(gl.COLOR, 0, clearDisplayBackground);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, baseTexture_1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, wallTexture_1);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, colorScalesTexture);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, precipitationDepositionTexture); // unit 3: mass channel lives here on the UNORM tier


      if (guiControls.displayMode == 'DISP_REFLECTIVITY') {
        gl.useProgram(reflectivityDisplayProgram);
        gl.uniform2f(getUniformLoc(reflectivityDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(reflectivityDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        gl.uniform1f(getUniformLoc(reflectivityDisplayProgram, 'Xmult'), horizontalDisplayMult);
        setBrushCursor(reflectivityDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
      } else if (guiControls.displayMode == 'DISP_CAPE') {
        gl.useProgram(capeDisplayProgram);
        gl.uniform2f(getUniformLoc(capeDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(capeDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        gl.uniform1f(getUniformLoc(capeDisplayProgram, 'Xmult'), horizontalDisplayMult);
        setBrushCursor(capeDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, capeColumnFBO.texture);
      } else if (guiControls.displayMode == 'DISP_TEMPERATURE') {
        gl.useProgram(temperatureDisplayProgram);
        gl.uniform2f(getUniformLoc(temperatureDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(temperatureDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        setBrushCursor(temperatureDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1f(getUniformLoc(temperatureDisplayProgram, 'Xmult'), horizontalDisplayMult);


        // Don't display vectors when zoomed out because you would just see
        // noise
        if (cam.curZoom / sim_res_x > 0.003) {
          gl.uniform1f(getUniformLoc(temperatureDisplayProgram, 'displayVectorField'), displayVectorField);
        } else {
          gl.uniform1f(getUniformLoc(temperatureDisplayProgram, 'displayVectorField'), 0.0);
        }

      } else if (guiControls.displayMode == 'DISP_AIRQUALITY') {
        gl.useProgram(airQualityDisplayProgram);
        gl.uniform2f(getUniformLoc(airQualityDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(airQualityDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        setBrushCursor(airQualityDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1f(getUniformLoc(airQualityDisplayProgram, 'Xmult'), horizontalDisplayMult);

      } else if (guiControls.displayMode == 'DISP_HUMD') {
        gl.useProgram(humidityDisplayProgram);
        gl.uniform2f(getUniformLoc(humidityDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(humidityDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        setBrushCursor(humidityDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1f(getUniformLoc(humidityDisplayProgram, 'Xmult'), horizontalDisplayMult);

      } else if (guiControls.displayMode == 'DISP_IRDOWNTEMP') {
        gl.useProgram(IRtempDisplayProgram);
        gl.uniform2f(getUniformLoc(IRtempDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(IRtempDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        setBrushCursor(IRtempDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1i(getUniformLoc(IRtempDisplayProgram, 'upOrDown'), 0);
        gl.uniform1f(getUniformLoc(IRtempDisplayProgram, 'Xmult'), horizontalDisplayMult);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, currentLightTexture());
      } else if (guiControls.displayMode == 'DISP_IRUPTEMP') {
        gl.useProgram(IRtempDisplayProgram);
        gl.uniform2f(getUniformLoc(IRtempDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(IRtempDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        setBrushCursor(IRtempDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1i(getUniformLoc(IRtempDisplayProgram, 'upOrDown'), 1);
        gl.uniform1f(getUniformLoc(IRtempDisplayProgram, 'Xmult'), horizontalDisplayMult);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, currentLightTexture());
      } else {
        gl.useProgram(universalDisplayProgram);
        gl.uniform2f(getUniformLoc(universalDisplayProgram, 'aspectRatios'), sim_aspect, canvas_aspect);
        gl.uniform3f(getUniformLoc(universalDisplayProgram, 'view'), renderViewX, renderViewY, cam.curZoom);
        setBrushCursor(universalDisplayProgram, cursorType, mouseXinSim, mouseYinSim);
        gl.uniform1f(getUniformLoc(universalDisplayProgram, 'Xmult'), horizontalDisplayMult);
        gl.uniform1f(getUniformLoc(universalDisplayProgram, 'fixedPointScale'), 1.0);
        gl.uniform1f(getUniformLoc(universalDisplayProgram, 'precipFeedbackSigned'), 0.0);

        switch (guiControls.displayMode) {
        case 'DISP_WINDSPEED':
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 4);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 100.0);
          break;
        case 'DISP_WINDDIRECTION':
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 5);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 1.0);
          break;
        case 'DISP_HORIVEL':
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 10.0); // 20.0
          break;
        case 'DISP_VERTVEL':
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 1);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 10.0); // 20.0
          break;
        case 'DISP_WATER':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, waterTexture_1);
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), -0.06); // negative number so positive amount is blue
          break;
        case 'DISP_IRHEATING':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, currentLightTexture());
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 1);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 50000.0);
          break;
        case 'DISP_PRECIPFEEDBACK_MASS':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, precipitationFeedbackTexture);
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 0.3);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'fixedPointScale'), precipitationFixed && precipitationFixed.unormSigned ? 8.0 : (precipitationFixed ? precipitationFixed.channelScales[0] : 1.0));
          if (precipitationFixed && precipitationFixed.unormSigned)
            gl.uniform1f(getUniformLoc(universalDisplayProgram, 'precipFeedbackSigned'), 1.0);
          break;
        case 'DISP_PRECIPFEEDBACK_HEAT':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, precipitationFeedbackTexture);
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 1);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 500.0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'fixedPointScale'), precipitationFixed ? precipitationFixed.channelScales[1] : 1.0);
          if (precipitationFixed && precipitationFixed.unormSigned)
            gl.uniform1f(getUniformLoc(universalDisplayProgram, 'precipFeedbackSigned'), 1.0);
          break;
        case 'DISP_PRECIPFEEDBACK_VAPOR':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, precipitationFeedbackTexture);
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 2);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 500.0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'fixedPointScale'), precipitationFixed ? precipitationFixed.channelScales[2] : 1.0);
          if (precipitationFixed && precipitationFixed.unormSigned)
            gl.uniform1f(getUniformLoc(universalDisplayProgram, 'precipFeedbackSigned'), 1.0);
          break;
        case 'DISP_PRECIPFEEDBACK_RAIN':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, precipitationDepositionTexture);
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 1.0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'fixedPointScale'), precipitationFixed ? precipitationFixed.depositionScale : 1.0);
          break;
        case 'DISP_PRECIPFEEDBACK_SNOW':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, precipitationDepositionTexture);
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 1);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 1.0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'fixedPointScale'), precipitationFixed ? precipitationFixed.depositionScale : 1.0);
          break;
        case 'DISP_SOIL_MOISTURE':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, waterTexture_0);
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 2);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 0.02);
          break;
        case 'DISP_CURL':
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, curlTexture);
          gl.uniform1i(getUniformLoc(universalDisplayProgram, 'quantityIndex'), 0);
          gl.uniform1f(getUniformLoc(universalDisplayProgram, 'dispMultiplier'), 7.0);
          break;
        }
      }

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); // draw to canvas
    }

    gpuProfiler.cpuBegin('station UI and contrast');
    gpuProfiler.cpuBegin('station UI');
    if (displayWeatherStations) {
      for (let i = 0; i < weatherStations.length; i++) {
        weatherStations[i].updateCanvas(); // update weather stations
      }
      for (const balloon of weatherBalloons)
        balloon.updateCanvas();
    }
    renderStormLabels();
    gpuProfiler.cpuEnd('station UI');
    gpuProfiler.cpuEnd('station UI and contrast');

    updateDiagnosticOverlays();
    if (setupStartPending && SETUP_MODE) {
      setupStartPending = false;
      startSimulation();
    }
    frameNum++;
    drawFrameErrorStreak = 0;
    const frameFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (frameFence)
      gpuFrameFences.push(frameFence);
    } catch (error) {
      drawFrameErrorStreak++;
      console.error('draw() failed (consecutive frames: ' + drawFrameErrorStreak + ')', error);
      if (drawFrameErrorStreak == 120)
        showDrawLoopErrorOverlay();
    } finally {
      gpuProfiler.finish();
      if (gpuCommands)
        gpuCommands.frame();
    }
  }

  // Shown only when every frame fails for a long stretch: one bad frame is a
  // hiccup; 120 in a row is a dead render. Says so instead of a black tab.
  function showDrawLoopErrorOverlay()
  {
    if (document.getElementById('drawLoopError'))
      return;
    const note = document.createElement('div');
    note.id = 'drawLoopError';
    note.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;' +
      'background:rgba(6,9,12,0.92);color:#e8eef6;font:16px/1.5 Arial,sans-serif;text-align:center;padding:24px;';
    note.innerHTML = '<div style="max-width:560px">' +
      '<h2 style="margin:0 0 12px;font-size:20px">The simulation stopped rendering</h2>' +
      '<p style="margin:0 0 18px;color:#b9c6d4">The simulation is running but the display failed 120 ' +
      'frames in a row. Reloading usually recovers it. If it happens again, lower the HDR and bloom ' +
      'resolution in the Performance folder.</p>' +
      '<button id="drawLoopErrorReload" style="padding:10px 18px;border-radius:8px;border:1px solid #3a4a5c;' +
      'background:#182430;color:#e8eef6;font:inherit;cursor:pointer">Reload</button></div>';
    document.body.appendChild(note);
    const button = note.querySelector('#drawLoopErrorReload');
    if (button)
      button.addEventListener('click', () => location.reload());
  }

  //////////////////////////////////////////////////////// functions:

  // Asynchronous weather-station sampling -------------------------------
  // gl.readPixels is synchronous: it waits until the GPU has executed
  // everything queued before it, which used to hitch the frame when the
  // stations sampled from inside the iteration batch. Each sample now goes
  // into PIXEL_PACK_BUFFERs behind a fence; pollWeatherStationReadback()
  // harvests it on a later frame once the fence signaled. Stations keep the
  // previous measurement until the new one lands — invisible at one sample
  // per ~60 in-game seconds. If pack buffers are unavailable the sampler
  // falls back to the original synchronous reads.
  var weatherStationReadback = { sync : null, batch : null, syncCapable : true };

  function computeStationSamplingGeometry(stations)
  {
    let minStationX = sim_res_x - 1;
    let maxStationX = 0;
    let minStationY = sim_res_y - 1;
    let maxStationY = 0;
    for (const station of stations) {
      minStationX = Math.min(minStationX, station.getXpos());
      maxStationX = Math.max(maxStationX, station.getXpos());
      minStationY = Math.min(minStationY, station.getYpos());
      maxStationY = Math.max(maxStationY, station.getYpos());
    }
    const xStart = minStationX;
    const xEnd = maxStationX;
    const yStart = Math.max(0, minStationY - 1);
    const yEnd = Math.min(sim_res_y - 1, maxStationY + 1);
    const width = xEnd - xStart + 1;
    const height = yEnd - yStart + 1;

    const cloudRadius = stationCloudCoverRadiusCells;
    let cloudXStart = Math.max(0, minStationX - cloudRadius);
    let cloudXEnd = Math.min(sim_res_x - 1, maxStationX + cloudRadius);
    if (guiControls.wrapHorizontally &&
        stations.some(station => station.getXpos() - cloudRadius < 0 ||
          station.getXpos() + cloudRadius >= sim_res_x)) {
      cloudXStart = 0;
      cloudXEnd = sim_res_x - 1;
    }
    const cloudWidth = cloudXEnd - cloudXStart + 1;

    // Rain gauges: each station's surroundings, merged into non-overlapping
    // regions so the readback is one pass per region instead of per station.
    const rainRadius = guiControls.wrapHorizontally
      ? Math.min(Math.ceil(2500 / cellHeight), Math.floor((sim_res_x - 1) / 2))
      : Math.max(1, Math.ceil(2500 / cellHeight));
    const rainRegions = [];
    if (guiControls.enablePrecipitation) {
      for (const station of stations) {
        const stationX = station.getXpos();
        const stationY = station.getYpos();
        const wraps = guiControls.wrapHorizontally && (stationX - rainRadius < 0 || stationX + rainRadius >= sim_res_x);
        const box = {
          xStart : wraps ? 0 : Math.max(0, stationX - rainRadius),
          xEnd : wraps ? sim_res_x - 1 : Math.min(sim_res_x - 1, stationX + rainRadius),
          yStart : Math.max(0, stationY - rainRadius),
          yEnd : Math.min(sim_res_y - 1, stationY + rainRadius),
          stations : [station]
        };

        let merged = true;
        while (merged) {
          merged = false;
          for (let regionIndex = rainRegions.length - 1; regionIndex >= 0; regionIndex--) {
            const region = rainRegions[regionIndex];
            const overlaps = box.xStart <= region.xEnd && box.xEnd >= region.xStart &&
              box.yStart <= region.yEnd && box.yEnd >= region.yStart;
            if (overlaps) {
              box.xStart = Math.min(box.xStart, region.xStart);
              box.xEnd = Math.max(box.xEnd, region.xEnd);
              box.yStart = Math.min(box.yStart, region.yStart);
              box.yEnd = Math.max(box.yEnd, region.yEnd);
              box.stations.push(...region.stations);
              rainRegions.splice(regionIndex, 1);
              merged = true;
            }
          }
        }
        rainRegions.push(box);
      }
    }

    return { stations, xStart, yStart, width, height, yEnd,
             cloudXStart, cloudWidth, rainRegions };
  }

  function resetStationReadbackPool()
  {
    if (!stationReadbackPool) return;
    for (const slot of stationReadbackPool.slots) {
      if (slot && slot.pbo) gl.deleteBuffer(slot.pbo);
    }
    stationReadbackPool = null;
  }

  function acquireStationSlot(index, ArrayCtor, length)
  {
    if (!stationReadbackPool)
      stationReadbackPool = { slots : [] };
    let slot = stationReadbackPool.slots[index];
    if (!slot) {
      const pbo = gl.createBuffer();
      if (!pbo) return null;
      slot = { pbo, array : null, byteCapacity : 0 };
      stationReadbackPool.slots[index] = slot;
    }
    if (!slot.array || slot.array.constructor !== ArrayCtor || slot.array.length < length) {
      slot.array = new ArrayCtor(length);
      if (slot.array.byteLength > slot.byteCapacity) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, slot.array.byteLength, gl.STREAM_READ);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        slot.byteCapacity = slot.array.byteLength;
      }
    }
    const array = slot.array.length === length ? slot.array : slot.array.subarray(0, length);
    return { array, pbo : slot.pbo };
  }

  function abortStationBatch(batch)
  {
    for (const pack of batch.packs) {
      if (!pack.reusable)
        gl.deleteBuffer(pack.pbo);
    }
    resetStationReadbackPool();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    weatherStationReadback.syncCapable = false; // one failure is enough: sample synchronously from now on
    return false;
  }

  // Enqueue every read of a sample into persistent pack buffers and fence
  // them. Returns false when a buffer cannot be created (the caller then
  // samples synchronously instead).
  function tryEnqueueWeatherStationReadback(geometry)
  {
    const batch = Object.assign({ packs : [] }, geometry);
    const pendingSlots = [];
    let slotIndex = 0;
    const allocSlot = (ArrayCtor, length) => {
      const slot = acquireStationSlot(slotIndex++, ArrayCtor, length);
      if (!slot) return null;
      pendingSlots.push(slot);
      return slot.array;
    };
    const enqueueRead = (array, framebuffer, attachment, format, type, x, y, w, h) => {
      // The pack buffer sized for this array. Reads are not in allocation order.
      const slot = pendingSlots.find(s => s.array === array);
      if (!array || !slot) return false;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.readBuffer(attachment);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
      gl.readPixels(x, y, w, h, format, type, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      batch.packs.push({ array : slot.array, pbo : slot.pbo, reusable : true });
      return true;
    };

    const stationDataLength = geometry.width * geometry.height * 4;
    const baseData = allocSlot(Float32Array, stationDataLength);
    const waterData = allocSlot(Float32Array, stationDataLength);
    const lightData = allocSlot(Float32Array, stationDataLength);
    if (!baseData || !waterData || !lightData) return abortStationBatch(batch);
    if (!enqueueRead(baseData, frameBuff_0, gl.COLOR_ATTACHMENT0, gl.RGBA, gl.FLOAT,
                     geometry.xStart, geometry.yStart, geometry.width, geometry.height)) return abortStationBatch(batch);
    if (!enqueueRead(waterData, frameBuff_0, gl.COLOR_ATTACHMENT1, gl.RGBA, gl.FLOAT,
                     geometry.xStart, geometry.yStart, geometry.width, geometry.height)) return abortStationBatch(batch);

    const cloudDataLength = geometry.cloudWidth * sim_res_y * 4;
    const cloudWaterData = allocSlot(Float32Array, cloudDataLength);
    const cloudWallData = allocSlot(Int8Array, cloudDataLength);
    if (!cloudWaterData || !cloudWallData) return abortStationBatch(batch);
    // overhead-cloud channel: the water texture's cloud component, like the
    // synchronous sampler (water attachment of frameBuff_0)
    if (!enqueueRead(cloudWaterData, frameBuff_0, gl.COLOR_ATTACHMENT1, gl.RGBA, gl.FLOAT,
                     geometry.cloudXStart, 0, geometry.cloudWidth, sim_res_y)) return abortStationBatch(batch);
    if (!enqueueRead(cloudWallData, wallFrameBuff, gl.COLOR_ATTACHMENT2, gl.RGBA_INTEGER, gl.BYTE,
                     geometry.cloudXStart, 0, geometry.cloudWidth, sim_res_y)) return abortStationBatch(batch);

    if (!enqueueRead(lightData, lightFrameBuff_0, gl.COLOR_ATTACHMENT0, gl.RGBA, gl.FLOAT,
                     geometry.xStart, geometry.yStart, geometry.width, geometry.height)) return abortStationBatch(batch);

    for (const region of geometry.rainRegions) {
      const width = region.xEnd - region.xStart + 1;
      const height = region.yEnd - region.yStart + 1;
      // RGBA on every tier: the gauge is RGBA32F or fixed-point RGBA, and WebGL2 rejects RED reads of it.
      const dataLength = width * height * 4;
      const FixedArray = globalThis[precipitationFixed ? precipitationFixed.arrayType : 'Float32Array'];
      const regionData = allocSlot(precipitationFixed ? FixedArray : Float32Array, dataLength);
      if (!enqueueRead(regionData, precipitationFeedbackFrameBuff, gl.COLOR_ATTACHMENT2, gl.RGBA,
                       precipitationFixed ? gl[precipitationFixed.type] : gl.FLOAT,
                       region.xStart, region.yStart, width, height)) return abortStationBatch(batch);
      region.data = regionData;
      region.width = width;
      region.height = height;
    }

    batch.baseData = baseData;
    batch.waterData = waterData;
    batch.lightData = lightData;
    batch.cloudWaterData = cloudWaterData;
    batch.cloudWallData = cloudWallData;

    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) return abortStationBatch(batch);
    batch.sync = sync;
    weatherStationReadback.batch = batch;
    clearRainGaugeAccumulation(); // queue-ordered after the reads, like the synchronous sampler
    return true;
  }

  // Synchronous fallback, used only when pack buffers cannot be allocated.
  function measureWeatherStationsSync(geometry)
  {
    const { stations, xStart, yStart, width, height, yEnd, cloudXStart, cloudWidth, rainRegions } = geometry;
    const stationDataLength = width * height * 4;
    const baseData = new Float32Array(stationDataLength);
    const waterData = new Float32Array(stationDataLength);
    const lightData = new Float32Array(stationDataLength);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(xStart, yStart, width, height, gl.RGBA, gl.FLOAT, baseData);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(xStart, yStart, width, height, gl.RGBA, gl.FLOAT, waterData);

    const cloudDataLength = cloudWidth * sim_res_y * 4;
    const cloudWaterData = new Float32Array(cloudDataLength);
    const cloudWallData = new Int8Array(cloudDataLength);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(cloudXStart, 0, cloudWidth, sim_res_y, gl.RGBA, gl.FLOAT, cloudWaterData);
    gl.bindFramebuffer(gl.FRAMEBUFFER, wallFrameBuff);
    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    gl.readPixels(cloudXStart, 0, cloudWidth, sim_res_y, gl.RGBA_INTEGER, gl.BYTE, cloudWallData);

    gl.bindFramebuffer(gl.FRAMEBUFFER, lightFrameBuff_0);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(xStart, yStart, width, height, gl.RGBA, gl.FLOAT, lightData);

    for (const region of rainRegions) {
      const width = region.xEnd - region.xStart + 1;
      const height = region.yEnd - region.yStart + 1;
      const dataLength = width * height * 4;
      const FixedArray = globalThis[precipitationFixed ? precipitationFixed.arrayType : 'Float32Array'];
      region.data = precipitationFixed ? new FixedArray(dataLength) : new Float32Array(dataLength);
      region.width = width;
      region.height = height;
      gl.bindFramebuffer(gl.FRAMEBUFFER, precipitationFeedbackFrameBuff);
      gl.readBuffer(gl.COLOR_ATTACHMENT2);
      gl.readPixels(region.xStart, region.yStart, width, height, gl.RGBA,
                    precipitationFixed ? gl[precipitationFixed.type] : gl.FLOAT, region.data);
    }
    clearRainGaugeAccumulation();

    processWeatherStationSample({ stations, xStart, yStart, width, height, yEnd,
                                  cloudXStart, cloudWidth, rainRegions,
                                  baseData, waterData, lightData, cloudWaterData, cloudWallData });
    return stations;
  }

  // Harvest an in-flight sample once its fence signaled. Called from the
  // per-frame loop and from measureWeatherStations itself. Never blocks.
  function pollWeatherStationReadback()
  {
    const pending = weatherStationReadback.batch;
    if (!pending)
      return true;
    const status = gl.clientWaitSync(pending.sync, 0, 0);
    if (status === gl.WAIT_FAILED) {
      for (const pack of pending.packs) {
        if (!pack.reusable)
          gl.deleteBuffer(pack.pbo);
      }
      resetStationReadbackPool();
      gl.deleteSync(pending.sync);
      weatherStationReadback.batch = null;
      weatherStationReadback.syncCapable = false;
      return true; // treat as drained; the next sample goes synchronous
    }
    if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED)
      return false; // still in flight

    for (const pack of pending.packs) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pack.array);
      if (!pack.reusable)
        gl.deleteBuffer(pack.pbo);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteSync(pending.sync);
    weatherStationReadback.batch = null;

    processWeatherStationSample(pending);
    return true;
  }

  // CPU half of the sample: rain-rate prefixes and the station callbacks.
  // Runs on the frame the fence signaled, with the harvested data.
  function processWeatherStationSample(sample)
  {
    const { stations, xStart, yStart, width, height, yEnd, cloudXStart, cloudWidth, rainRegions } = sample;

    // rain-rate prefix sums, one per region
    const stationRainRegions = new Map();
    for (let regionIndex = 0; regionIndex < rainRegions.length; regionIndex++) {
      const region = rainRegions[regionIndex];
      const regionWidth = region.width;
      const regionHeight = region.height;
      const rainSource = fixedPointPrecipitationFeedback
        ? decodeFixedPrecipitationAccumulation(region.data, regionWidth, regionHeight,
                                               precipitationFixed.depositionScale, precipitationFixed.denominator)
        : region.data;
      const rainReadChannels = fixedPointPrecipitationFeedback ? 1 : 4; // the decoder keeps R only
      region.data = rainSource;
      const prefixLength = regionHeight * (regionWidth + 1);
      const prefixes = new Float64Array(prefixLength);
      for (let y = 0; y < regionHeight; y++) {
        const rowStart = y * (regionWidth + 1);
        const dataStart = y * regionWidth;
        prefixes[rowStart] = 0;
        for (let x = 0; x < regionWidth; x++) {
          prefixes[rowStart + x + 1] = prefixes[rowStart + x] + rainSource[(dataStart + x) * rainReadChannels];
        }
      }
      region.prefixes = prefixes;
      for (const station of region.stations)
        stationRainRegions.set(station, region);
    }

    function pixelOffset(stationX, stationY)
    {
      const sampleY = Math.max(0, Math.min(sim_res_y - 1, stationY));
      if (sampleY < yStart || sampleY > yEnd) {
        return -1;
      }
      return ((sampleY - yStart) * width + stationX - xStart) * 4;
    }

    for (const station of stations) {
      const stationX = station.getXpos();
      const stationY = station.getYpos();
      station.measure({
        baseData : sample.baseData,
        waterData : sample.waterData,
        lightData : sample.lightData,
        baseRow0Offset : pixelOffset(stationX, stationY - 1),
        baseRow1Offset : pixelOffset(stationX, stationY),
        baseRow2Offset : pixelOffset(stationX, stationY + 1)
      });
      station.calculateOverheadClouds(sample.cloudWaterData, sample.cloudWallData, cloudWidth, sim_res_y,
                                      stationX - cloudXStart, stationY, cellHeight);
      station.measureRain(stationRainRegions.get(station) || null);
    }
  }

  function measureWeatherStations()
  {
    pollWeatherStationReadback(); // harvest an in-flight sample if the fence signaled
    if (weatherStationReadback.batch)
      return weatherStations.slice(); // previous sample still settling; gauges keep their data

    const stations = weatherStations.slice();
    if (stations.length == 0) {
      clearRainGaugeAccumulation();
      return stations;
    }
    const geometry = computeStationSamplingGeometry(stations);
    if (weatherStationReadback.syncCapable && tryEnqueueWeatherStationReadback(geometry))
      return stations; // sample in flight; pollWeatherStationReadback() harvests it
    return measureWeatherStationsSync(geometry);
  }

  function clearRainGaugeAccumulation()
  {
    gl.bindFramebuffer(gl.FRAMEBUFFER, precipitationFeedbackFrameBuff);
    gl.drawBuffers([gl.NONE, gl.NONE, gl.COLOR_ATTACHMENT2]);
    gl.clearBufferfv(gl.COLOR, 2, zeroColorClearValue);
  }

  function updateClockDisplay()
  {
    if (!clockEl)
      return;
    clockEl.hidden = !guiControls.dayNightCycle;
    if (clockEl.hidden)
      return;

    // Check primitive values before invoking the relatively costly locale formatters.
    const key = [simDateTime.getFullYear(), simDateTime.getMonth(), simDateTime.getDate(),
      simDateTime.getHours(), simDateTime.getMinutes(), guiControls.twelveHourClock].join('|');
    if (key === lastClockTextKey)
      return;
    lastClockTextKey = key;
    const time = guiControls.twelveHourClock
      ? simDateTime.toLocaleString('en-US', {hour12: true, hour: 'numeric', minute: 'numeric'})
      : simDateTime.toLocaleString('nl-NL', {hour12: false, hour: 'numeric', minute: 'numeric'});
    const date = simDateTime.toLocaleString('en-US', {month: 'short', day: 'numeric'});
    clockEl.textContent = time + '\u00a0 ' + date;
  }

  function onUpdateTimeOfDaySlider()
  {
    let minutes = (guiControls.timeOfDay % 1) * 60;
    simDateTime.setHours(guiControls.timeOfDay, minutes);
    updateSunlight();
  }

  function onUpdateMonthSlider()
  {
    let month = guiControls.month - 0.96;
    let date = (month % 1) * 30;
    simDateTime.setMonth(month, date);
    updateSunlight();
  }

  function updateSunlight(deltaT_hours)
  {
    if (deltaT_hours != 'MANUAL_ANGLE') {
      if (deltaT_hours != null) {                                                   // increment time
        simDateTime = new Date(simDateTime.getTime() + deltaT_hours * 3600 * 1000); // convert hours to ms and add to current date
        guiControls.timeOfDay = simDateTime.getHours() + simDateTime.getMinutes() / 60. + simDateTime.getSeconds() / 3600.;
        guiControls.month = simDateTime.getMonth() + 1 + simDateTime.getDate() / 30.5 + simDateTime.getHours() / 720.;
      } else {
        for (let i = 0; i < weatherStations.length; i++) {
          weatherStations[i].clearChart();
        }
      }

      let timeOfDayRad = (guiControls.timeOfDay / 24.0) * 2.0 * Math.PI; // convert to radians

      timeOfDayRad -= Math.PI / 2.0;

      let tiltDeg = Math.sin(guiControls.month * 0.5236 - 1.92) * 23.5; // axis tilt
      let t = tiltDeg * degToRad;                                       // axis tilt in radians
      let l = guiControls.latitude * degToRad;                          // latitude

      // sin(t)sin(l) + cos(t)cos(l)sin(phase) can round slightly past ±1 in floating point;
      // clamp like the hourAngleSin calculation above so the sun angle can't become NaN.
      const sunAsinArg = Math.min(1.0, Math.max(-1.0, Math.sin(t) * Math.sin(l) + Math.cos(t) * Math.cos(l) * Math.sin(timeOfDayRad)));
      guiControls.sunAngle = Math.asin(sunAsinArg) * radToDeg;

      if (guiControls.latitude - tiltDeg < 0.0) {
        // If sun is to the north, flip angle
        guiControls.sunAngle = 180.0 - guiControls.sunAngle;
      }
    }
    let solarZenithAngleDeg = (guiControls.sunAngle - 90);
    let solarZenithAngle = solarZenithAngleDeg * degToRad; // Solar zenith angle centered around 0. (0 = vertical)
    // Calculations visualized: https://www.desmos.com/calculator/kzr76zj5hq
    if (Math.abs(solarZenithAngle) < 85.0 * degToRad) {
      sunIsUp = true;
    } else {
      sunIsUp = false;
    }
    //		console.log(solarZenithAngle, sunIsUp);
    //	let sunIntensity = guiControls.sunIntensity *
    // Math.pow(Math.max(Math.sin((90.0 - Math.abs(guiControls.sunAngle)) *
    // degToRad) - 0.1, 0.0) * 1.111, 0.4);
    let sunIntensity = guiControls.sunIntensity * Math.pow(Math.max(Math.sin((180.0 - guiControls.sunAngle) * degToRad), 0.0), 0.1) * 1300.0; // max 1300 w/m2 at 12 km
    // console.log('sunIntensity: ', sunIntensity);

    // minShadowLight = clamp(((90 + 10) - Math.abs(solarZenithAngleDeg)) * 0.006, 0.005, 0.040); // decrease until the sun goes 10 deg below the horizon

    minShadowLight = map_range_C(Math.abs(solarZenithAngleDeg), 100.0, 85.0, 0.005, 0.040); // decrease until the sun goes 10 deg below the horizon

    currentBoundarySunAngle = solarZenithAngle;
    gl.useProgram(boundaryProgram);
    gl.uniform1f(getUniformLoc(boundaryProgram, 'sunAngle'), solarZenithAngle);
    gl.useProgram(lightingProgram);
    gl.uniform1f(getUniformLoc(lightingProgram, 'sunIntensity'), sunIntensity);
    gl.uniform1f(getUniformLoc(lightingProgram, 'sunAngle'), solarZenithAngle);
    currentRealisticSunAngle = solarZenithAngle;
    gl.useProgram(realisticDisplayProgram);
    gl.uniform1f(getUniformLoc(realisticDisplayProgram, 'sunAngle'), solarZenithAngle);
    gl.uniform1f(getUniformLoc(realisticDisplayProgram, 'minShadowLight'), minShadowLight);
    realisticDisplaySolarCache.set(realisticDisplayProgram, { sunAngle: solarZenithAngle, minShadowLight });
    gl.useProgram(skyBackgroundDisplayProgram);
    gl.uniform1f(getUniformLoc(skyBackgroundDisplayProgram, 'minShadowLight'), minShadowLight);
    if (skyBackgroundDisplayProgram.__skySynced)
      skyBackgroundDisplayProgram.__skySynced.minShadowLight = minShadowLight;

    updateClockDisplay();
  }


  async function createSaveFileBlob()
  {
    gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_0);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    let baseTextureValues = new Float32Array(4 * sim_res_x * sim_res_y);
    gl.readPixels(0, 0, sim_res_x, sim_res_y, gl.RGBA, gl.FLOAT, baseTextureValues);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    let waterTextureValues = new Float32Array(4 * sim_res_x * sim_res_y);
    gl.readPixels(0, 0, sim_res_x, sim_res_y, gl.RGBA, gl.FLOAT, waterTextureValues);
    gl.bindFramebuffer(gl.FRAMEBUFFER, wallFrameBuff);
    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    let wallTextureValues = new Int8Array(4 * sim_res_x * sim_res_y);
    gl.readPixels(0, 0, sim_res_x, sim_res_y, gl.RGBA_INTEGER, gl.BYTE, wallTextureValues);

    let precipBufferValues = new ArrayBuffer(rainDrops.length * Float32Array.BYTES_PER_ELEMENT);
    gl.bindBuffer(gl.ARRAY_BUFFER, precipitationEven ? precipVertexBuffer_0 : precipVertexBuffer_1);
    gl.getBufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(precipBufferValues));
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    let weatherStationsPositions = new Int16Array(weatherStations.length * 2);
    for (let i = 0; i < weatherStations.length; i++) {
      weatherStationsPositions[i * 2] = weatherStations[i].getXpos();
      weatherStationsPositions[i * 2 + 1] = weatherStations[i].getYpos();
    }

    // JSON.stringify emits raw NaN/Infinity tokens for non-finite numbers, which JSON.parse
    // then rejects — the save would be unloadable. Fall back to the default for the offending key.
    const saveGuiPayload = { ...guiControls };
    if (powerLines.length > 0) {
      saveGuiPayload._powerLines = powerLines.map(p => ({
        x1 : p.x1,
        y1 : p.y1,
        x2 : p.x2,
        y2 : p.y2,
        sag : p.sag,
        pylonH : p.pylonH,
        state : p.state >= 1.5 ? 2 : (p.state >= 0.5 ? 1 : 0),
      }));
    }
    let strGuiControls = JSON.stringify(saveGuiPayload, (key, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        const fallback = guiControls_default[key];
        return (typeof fallback === 'number' && Number.isFinite(fallback)) ? fallback : 0;
      }
      return value;
    });
    let saveDataArray = [
      Uint16Array.of(sim_res_x), Uint16Array.of(sim_res_y), baseTextureValues, waterTextureValues, wallTextureValues,
      precipBufferValues, Uint16Array.of(weatherStations.length), weatherStationsPositions, strGuiControls
    ];
    let blob = new Blob(saveDataArray);
    let arr = new Uint8Array(await blob.arrayBuffer());
    let compressed = window.pako.deflate(arr);
    return new Blob([ Uint32Array.of(saveFileVersionID), compressed ], {type : 'application/x-binary'});
  }

  async function prepareDownload()
  {
    let newFileName = prompt('Please enter a file name. Can not include \'.\'', saveFileName);
    if (newFileName == null)
      return;
    if (newFileName == '' || newFileName.includes('.')) {
      alert('You didn\'t enter a valid file name!');
      return;
    }

    saveFileName = newFileName;
    let saveBlob = await createSaveFileBlob();
    download(saveFileName + '.weathersandbox', saveBlob);
    lastSaveTime = new Date();
  }

  function createPostProcessingCompatibilityProgram(vertexShader)
  {
    let fragmentShader = null;
    let program = null;
    let linked = false;
    try {
      fragmentShader = gl.createShader(gl.FRAGMENT_SHADER);
      if (!fragmentShader)
        return null;
      gl.shaderSource(fragmentShader, POST_PROCESSING_COMPATIBILITY_FRAGMENT_SOURCE);
      gl.compileShader(fragmentShader);
      if (!gl.getShaderParameter(fragmentShader, gl.COMPILE_STATUS))
        return null;
      program = gl.createProgram();
      if (!program)
        return null;
      gl.attachShader(program, vertexShader);
      gl.attachShader(program, fragmentShader);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        return null;
      program.__postProcessingCompatibility = true;
      linked = true;
      return program;
    } catch (error) {
      console.warn('Compatibility post-processing shader could not be created.', error);
      return null;
    } finally {
      if (!linked && program)
        gl.deleteProgram(program);
      if (fragmentShader)
        gl.deleteShader(fragmentShader);
    }
  }

  function createProgram(vertexShader, fragmentShader, transform_feedback_varyings)
  {
    var program = gl.createProgram();
    if (!program)
      throw new Error('Unable to allocate a WebGL program.');
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);

    if (transform_feedback_varyings != null)
      gl.transformFeedbackVaryings(program, transform_feedback_varyings, gl.INTERLEAVED_ATTRIBS);

    // Validation depends on current sampler bindings and framebuffer state;
    // those are not configured until after linking and may be invalid here.
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
      return program; // linked succesfully
    } else {
      const infoLog = gl.getProgramInfoLog(program);
      const detail = webglFailureDetail(infoLog, gl.getError());
      const vertexName = SHADER_SOURCE_NAMES.get(vertexShader) || 'unknown vertex shader';
      const fragmentName = SHADER_SOURCE_NAMES.get(fragmentShader) || 'unknown fragment shader';
      gl.deleteProgram(program);
      const isPostProcessingPair = vertexName === 'shaders/vertex/postProcessingShader.vert' &&
                                   fragmentName === 'shaders/fragment/postProcessingShader.frag';
      if (isPostProcessingPair) {
        const compatibilityProgram = createPostProcessingCompatibilityProgram(vertexShader);
        if (compatibilityProgram) {
          console.warn('Full post-processing program could not be linked; using basic post-processing instead.', detail);
          return compatibilityProgram;
        }
      }
      throw new Error(`WebGL program link failed (${vertexName} + ${fragmentName}): ${detail}`);
    }
  }

  /*
   * A failed fetch is not always a broken deploy: a flaky connection, a CDN
   * that blinks, or a service worker that could not find the file in its
   * cache all look the same from here — and used to abort the whole start
   * with an alert naming whichever file was unlucky. Three attempts with a
   * growing pause before giving up; only then does the caller see an error,
   * now naming exactly which file it was. The retry delays live at module
   * scope (see LOAD_RETRY_DELAYS_MS above): this function is called from
   * near the top of mainScript, before a const declared here would exist.
   */
  async function loadSourceFile(fileName)
  {
    let lastError = null;
    for (let attempt = 0; attempt <= LOAD_RETRY_DELAYS_MS.length; attempt++) {
      // A black-holed connection never resolves nor rejects; bound every attempt
      // so a hang surfaces as the same visible, named error a 404 does.
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
      try {
        const response = await fetch(fileName, controller ? { signal: controller.signal } : undefined);
        if (response.status === 404)
          throw new Error('File not found: ' + fileName);
        if (!response.ok)
          throw new Error('File loading error ' + response.status + ': ' + fileName);
        return await response.text();
      } catch (error) {
        if (error && error.name === 'AbortError')
          lastError = new Error('Timed out loading: ' + fileName);
        else
          lastError = error;
        if (attempt < LOAD_RETRY_DELAYS_MS.length)
          await new Promise(resolve => setTimeout(resolve, LOAD_RETRY_DELAYS_MS[attempt]));
      } finally {
        if (timer)
          clearTimeout(timer);
      }
    }
    throw lastError;
  }

  async function loadShader(nameIn)
  {
    const re = /(?:\.([^.]+))?$/;

    let extension = re.exec(nameIn)[1]; // extract file extension

    let shaderType;
    let type;

    if (extension == 'vert') {
      type = 'vertex';
      shaderType = gl.VERTEX_SHADER;
    } else if (extension == 'frag') {
      type = 'fragment';
      shaderType = gl.FRAGMENT_SHADER;
    } else {
      throw 'Invalid shadertype: ' + extension;
    }

    let filename = 'shaders/' + type + '/' + nameIn;

    // version tag: browsers otherwise happily serve a stale .vert/.frag from
    // cache after the sources change (e.g. the cloud-density lightning tuning)
    let shaderSource;
    try {
      shaderSource = await loadSourceFile(filename + '?v=2026-12-26.95');
    } catch (error) {
      if (OPTIONAL_SHADER_FILES.has(nameIn)) {
        console.error('Optional shader unavailable:', error.message);
        return null;
      }
      throw error;
    }
    if (shaderSource.includes('#include "common.glsl"')) {
      shaderSource = shaderSource.replace('#include "common.glsl"', commonSource);
    }

    if (shaderSource.includes('#include "commonDisplay.glsl"')) {
      shaderSource = shaderSource.replace('#include "commonDisplay.glsl"', commonDisplaySource);
    }

    if (nameIn === 'realisticDisplayShader.frag') {
      shaderSource = shaderSource.replace('#version 300 es\n', '#version 300 es\n#define MERGE_WATER_AIR\n');
      realisticDisplayShaderSource = shaderSource;
    } else if (nameIn === 'postProcessingShader.frag') {
      postProcessingShaderSource = shaderSource;
    } else if (nameIn === 'advectionShader.frag') {
      advectionShaderSource = shaderSource;
    } else if (nameIn === 'boundaryShader.frag') {
      boundaryShaderSource = shaderSource;
    } else if (nameIn === 'skyBackgroundDisplayShader.frag') {
      skyBackgroundDisplayShaderSource = shaderSource;
    } else if (nameIn === 'isolateBrightPartsShader.frag') {
      isolateBrightPartsShaderSource = shaderSource;
    } else if (nameIn === 'lightningActiveShader.frag') {
      lightningActiveShaderSource = shaderSource;
    }

    const shader = gl.createShader(shaderType);
    if (!shader)
      throw new Error('Unable to allocate shader: ' + filename);
    SHADER_SOURCE_NAMES.set(shader, filename);
    gl.shaderSource(shader, shaderSource);
    // console.time('compileShader');
    gl.compileShader(shader);
    // console.timeEnd('compileShader')

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const error = new Error(filename + ' COMPILATION ' +
                              webglFailureDetail(gl.getShaderInfoLog(shader), gl.getError()));
      gl.deleteShader(shader);
      // An optional pass only costs its own feature if it fails: log it and go on.
      if (OPTIONAL_SHADER_FILES.has(nameIn)) {
        console.error('Optional shader disabled:', error.message);
        return null;
      }
      throw error;
    }
    loadedShaderCount++;
    const shaderProgress = 10 + loadedShaderCount / totalShaderCount * 40;
    await loadingBar.set(shaderProgress, 'Compiling shader: ' + nameIn);
    return shader;
  }

  function adjIterPerFrame(adj) { guiControls.IterPerFrame = Math.round(clamp(guiControls.IterPerFrame + adj, 1, 50)); }

  function isPageHidden() { return document.hidden || document.msHidden || document.webkitHidden || document.mozHidden; }

  function calcFps()
  {
    if (isPageHidden()) {
      lastFrameNum = frameNum;
      lastPerformanceIterationNum = iterNum;
      lastFpsSampleTime = performance.now();
      return;
    }

    if (!isPageHidden()) {
      const now = performance.now();
      const elapsed = Math.max((now - lastFpsSampleTime) / 1000, 0.001);
      lastFpsSampleTime = now;
      FPS = (frameNum - lastFrameNum) / elapsed;
      lastFrameNum = frameNum;
      // Delivered ticks vs rendered frames: when the first is much higher than the
      // second, this loop is the thing declining to render, not the display.
      rafTicksPerSecond = (rafTickCount - lastRafTickCount) / elapsed;
      lastRafTickCount = rafTickCount;
      // No frame was skipped for want of a fence this second: give the window a step back.
      if (gpuFrameWindowSkips === 0)
        narrowGpuFrameWindow();
      gpuWindowSkipsLastSecond = gpuFrameWindowSkips;
      gpuFrameWindowSkips = 0;
      measuredSimulationStepsPerSecond = Math.round((iterNum - lastPerformanceIterationNum) / elapsed);
      lastPerformanceIterationNum = iterNum;
      frameCapSkipsLastSecond = frameCapSkips;
      frameCapSkips = 0;
      schedulePerformanceReadoutUpdate();


      if (!guiControls.paused) {
        if (guiControls.auto_IterPerFrame && !airplaneMode) {
          guiControls.IterPerFrame = automaticSimulationIterations(
            guiControls.IterPerFrame, FPS, guiControls.autoFpsTarget, animationFrameCeiling,
            maximumFrameRateValue(guiControls.maxFrameRate));
        }
      }
      // calculate total amounts of water and smoke for verification of fluid simulation
      /*
            gl.bindFramebuffer(gl.FRAMEBUFFER, frameBuff_1);
            gl.readBuffer(gl.COLOR_ATTACHMENT1); // watertexture
            var waterTextureValues = new Float32Array(sim_res_x * sim_res_y * 4);
            gl.readPixels(0, 0, sim_res_x, sim_res_y, gl.RGBA, gl.FLOAT, waterTextureValues);

            let totalWaterVapor = 0.0;
            let totalCloudWater = 0.0;
            let totalSmoke = 0.0;

            for (let x = 0; x < sim_res_x; x++) {
              for (let y = 0; y < sim_res_y; y++) {
                let cellInd = (x + y * sim_res_x) * 4;
                let vapor = waterTextureValues[cellInd + 0];
                if (vapor < 1000.0) { // ignore wall
                  totalCloudWater += waterTextureValues[cellInd + 1];
                  totalWaterVapor += vapor;

                  totalSmoke += waterTextureValues[cellInd + 3];
                }
              }
            }

            let totalWater = totalWaterVapor + totalCloudWater;
            console.log('Water  Vapor  Cloud  Smoke\n', Math.round(totalWater), Math.round(totalWaterVapor), Math.round(totalCloudWater), Math.round(totalSmoke));
            */
    }
  }
} // end of mainscript
