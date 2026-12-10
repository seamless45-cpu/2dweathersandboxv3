// Regression checks for the reworked charge-particle system (Physics folder).
//
// The rework keeps the transform-feedback pool but replaces the crude
// charging model with the same Takahashi non-inductive graupel–ice physics
// the grid-based complex charge separation pass uses: a liquid-water-
// dependent reversal temperature, a collision-power charging rate, an
// updraft-gated separation efficiency and a hydrometeor-shielded ion
// attachment. All charge toggles live in one Physics folder and are off by
// default; while they are all off the compute pass is skipped entirely.
'use strict';
const fs = require('fs');
const assert = require('assert');

const app = fs.readFileSync('app.js', 'utf8');
const vert = fs.readFileSync('shaders/vertex/chargeParticleShader.vert', 'utf8');
const displayVert = fs.readFileSync('shaders/vertex/chargeParticleDisplayShader.vert', 'utf8');
const displayFrag = fs.readFileSync('shaders/fragment/chargeParticleDisplayShader.frag', 'utf8');
const common = fs.readFileSync('shaders/common.glsl', 'utf8');

let passed = 0, failed = 0;
function check(name, condition) {
  const ok = !!condition;
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name);
  if (ok) passed++; else failed++;
}

// --- 1. every charge toggle defaults off, and lives in the Physics folder ---
check('render charge particles defaults off', /showChargeParticles : false,/.test(app));
check('charge particle discharge defaults off', /chargeParticleLightning : false,/.test(app));
check('complex charge separation defaults off', /complexChargeSeparation : false,/.test(app));
check('Render Charge Particles is wired into the Physics folder (not Performance)',
  (() => {
    const physicsStart = app.indexOf("datGui.addFolder('Physics')");
    assert(physicsStart >= 0);
    const afterPhysics = app.slice(physicsStart);
    const physicsBlock = afterPhysics.slice(0, afterPhysics.indexOf('const chargeSeparationStatusController'));
    const physicsClosed = physicsBlock + afterPhysics.slice(0, physicsBlock.length + 400);
    assert(/physics_folder\s*\n?\s*\.add\(guiControls, 'showChargeParticles'\)\s*\n\s*\.name\('Render Charge Particles'\)/.test(physicsBlock),
      'Physics block must add Render Charge Particles');
    // and it must NOT still be wired into the performance folder
    const perfStart = app.indexOf('performanceFolder');
    const perfEnd = app.indexOf('applyRenderQuality();', perfStart);
    const perfBlock = app.slice(perfStart, perfEnd);
    return !/performanceFolder\s*\n?\s*\.add\(guiControls, 'showChargeParticles'\)/.test(perfBlock);
  })());

// --- 2. the compute pass only bills while a charge toggle is on ----------
check('compute pass is gated on charge toggles only',
  /if \(chargeParticleProgram && \(guiControls\.chargeParticleLightning \|\| guiControls\.showChargeParticles\)\) \{/.test(app) &&
  !/if \(guiControls\.enablePrecipitation \|\| guiControls\.chargeParticleLightning\) \{/.test(app));
check('charge particle programs fail soft — a stale-cache shader never aborts boot',
  /let chargeParticleProgram = null;/.test(app) &&
  /let chargeParticleDisplayProgram = null;/.test(app) &&
  /chargeParticleProgram = createProgram\(chargeParticleVertexShader, chargeParticleShader/.test(app) &&
  /catch \(error\) \{\s*\n\s*console\.warn\('Charge particles unavailable/.test(app) &&
  /if \(guiControls\.showChargeParticles && chargeParticleDisplayProgram\) \{/.test(app));

// --- 3. reworked physics: Takahashi reversal + collision charging --------
check('reversal temperature follows the grid model (mix(-20, -8))',
  /reversalTemperatureC/.test(vert) && /mix\(-20\.0, -8\.0/.test(vert));
check('collision power is gated by an updraft separation efficiency',
  /collisionPower/.test(vert) && /separationEfficiency/.test(vert) &&
  /base\[VY\] \* velocityToMs/.test(vert));
check('charging accumulator is signed, so regime flips erode charge first',
  /float q = charge_out;/.test(vert) && /q \+= chargeSign \* rate;/.test(vert) &&
  /charge_out = q;/.test(vert));
check('ion attachment shares the grid model taus',
  /ION_TAU_DRY = 8\.0/.test(vert) && /ION_TAU_WET = 150\.0/.test(vert));
check('breakdown feedback keeps the charge-encoded intensity band',
  /6\.25 \+ frac \* 0\.7/.test(vert) && /lightningLocationShader/.test(vert));
check('velocityToMs uniform is registered and fed in app.js',
  /velocityToMs/.test(vert) && /getUniformLocation\(chargeParticleProgram, 'velocityToMs'\)/.test(app));

// --- 3b. rework additions: riming growth, E(T), Hallett–Mossop, hail-out -
check('graupel rimes and carries a 0..1 size attribute',
  /layout\(location = 5\) in float size;/.test(vert) && /out float size_out;/.test(vert) &&
  /RIME_GROWTH_PER_SECOND = 0\.35/.test(vert) && /sizeIn = min\(1\.0, sizeIn \+ precip \* RIME_GROWTH_PER_SECOND/.test(vert) &&
  /size_out = sizeIn;/.test(vert));
check('the buffer is 7 floats per particle end to end',
  /stride = 7 \* Float32Array\.BYTES_PER_ELEMENT/.test(app) &&
  /vertexAttribPointer\(5, 1, gl\.FLOAT, gl\.FALSE, stride, 6 \* Float32Array\.BYTES_PER_ELEMENT\)/.test(app) &&
  /'seed_out', 'size_out'/.test(app) &&
  /chargeParticles\.push\(0\.0\);  \/\/ rime size/.test(app));
check('charging is scaled by Takahashi collision efficiency E(T)',
  /collisionEfficiency\(tC\)/.test(vert) && /gaussianBand\(tC, -13\.0, 8\.0\)/.test(vert));
check('charging scales with swept cross-section (size^2 for graupel)',
  /areaFactor/.test(vert) && /\(0\.35 \+ 1\.65 \* sizeIn \* sizeIn\)/.test(vert));
check('Hallett–Mossop splintering amplifies crystal germination at -3..-8 C',
  /hallettMossop/.test(vert) && /gaussianBand\(tC, -5\.5, 2\.2\)/.test(vert) &&
  /1\.0 \+ 2\.5 \* hallettMossop\(tC, precip\)/.test(vert));
check('a fully rimed graupel hails out of the storm',
  /carrierSign < 0\.0 && sizeIn >= 1\.0/.test(vert));
check('crystals nucleate fresh, graupel pre-rimed',
  /size_out = sign > 0\.0 \? 0\.0 : 0\.15;/.test(vert));
check('breakdown consumes the carrier and resets its rime',
  /feedback = vec4\(texCoord, 1\.0, 6\.25 \+ frac \* 0\.7\);[\s\S]{0,300}size_out = 0\.0;/.test(vert));

// --- 4. reworked look: shimmer + white-hot breakdown excitation ----------
check('display vertex carries the shimmer phase and breakdown excitation',
  /uniform float uTime;/.test(displayVert) && /vPhase/.test(displayVert) && /vExcited/.test(displayVert) &&
  /smoothstep\(0\.72, 1\.0, magnitude\)/.test(displayVert));
check('display vertex reads the rime size for sign scaling',
  /layout\(location = 5\) in float size;/.test(displayVert) && /out float vSize;/.test(displayVert) &&
  /glyphSize = \(6\.5 \+ magnitude \* 3\.0\) \* \(0\.8 \+ 0\.5 \* size\)/.test(displayVert));
check('display fragment draws charge signs (+ for ice, - for graupel), not anonymous glints',
  /float horizontal = max\(abs\(d\.y\) - bar, abs\(d\.x\) - arm\);/.test(displayFrag) &&
  /float vertical = max\(abs\(d\.x\) - bar, abs\(d\.y\) - arm\);/.test(displayFrag) &&
  /signDistance = min\(horizontal, vertical\);/.test(displayFrag) &&
  !/streakH|spikes/.test(displayFrag));
check('display fragment keeps per-particle shimmer and breakdown excitation',
  /shimmer/.test(displayFrag) && /vExcited/.test(displayFrag));
check('display fragment charge-squared energy curve and rimed aura',
  /magnitudeN \* magnitudeN/.test(displayFrag) && /aura/.test(displayFrag));
check('uTime is fed at draw time',
  /chargeParticleDisplayProgram, 'uTime'/.test(app));

// --- 5. restroke decode in common.glsl is untouched ----------------------
check('class 6 band still decodes 0-3 restrokes from recombined charge',
  /strike\[INTENSITY\] > 6\.25/.test(common) && /clamp\(floor\(\(strike\[INTENSITY\] - 6\.25\) \* 6\.0\), 0\.0, 3\.0\)/.test(common));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
