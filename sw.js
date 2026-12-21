/*
 * 2D Weather Sandbox — service worker
 * ---------------------------------------------------------------------------
 * Goals
 *   - The app is nothing but static files: HTML, JS, shader sources, fonts and
 *     a handful of images. All of it is precached so an installed app can be
 *     launched with no network at all.
 *   - The 17 MB of mp3 ambience, the jet-engine loop and the multi-megabyte
 *     ground texture must not sit in front of the install/offline-start path,
 *     so they are handled by a separate, version-independent media cache that
 *     fills up as you play.
 *
 * Two caches
 *   weather-sandbox-shell-<VERSION>  precached app shell (+ warmed large art).
 *                                    Wiped and rebuilt on every VERSION bump,
 *                                    which is what keeps returning users from
 *                                    being served stale code.
 *   weather-sandbox-media-v1         sounds, textures — cache-first, kept across
 *                                    releases because those bytes never change.
 *
 * Bump VERSION whenever any precached file changes, and keep it in sync with
 * the ?v= cache busters in index.html / app.js and the <meta name="app-version">
 * marker (tests/check-pwa.js asserts the busters).
 *
 * Update flow (all four pieces are required; removing any one strands the
 * install on an old build):
 *   1. pwa.js calls registration.update() on load, when the tab becomes
 *      visible again and on an interval, so a new deploy is detected in
 *      minutes — not whenever the browser's navigation heuristics fire.
 *   2. The new worker precaches the new shell at install time and skips
 *      waiting, then purges the old shell cache and claims open clients.
 *   3. pwa.js listens for controllerchange and reloads the page once (unless
 *      a simulation is running, in which case the fresh shell is picked up on
 *      the next launch — app.js's build check still guards the start path).
 *   4. Navigations are network-first (no-cache, so GitHub Pages' ETag makes it
 *      a cheap 304). Shader sources (.glsl/.frag/.vert) are network-first too:
 *      they are small, and app.js compiles them as one set, so a stale common.glsl
 *      next to a new shader fails the whole start. Other ?v=-versioned assets are
 *      revalidated in the background (stale-while-revalidate). The cache is only
 *      ever a fallback — for offline launches and half-finished deploys.
 *
 * NOTE for existing installs: this worker cannot change what an OLD worker
 * serves retroactively. A tab already under the old worker converges to the
 * new build within one load (the new worker installs via the update checks
 * above and claims the page; navigations under the new worker are fresh).
 * Hard-refreshing once, or reinstalling the PWA, forces it immediately.
 */

'use strict';

const VERSION = '2026-12-20.66';

const APP_CACHE_PREFIX = 'weather-sandbox-';
const SHELL_CACHE_PREFIX = APP_CACHE_PREFIX + 'shell-';
const SHELL_CACHE = SHELL_CACHE_PREFIX + VERSION;
const MEDIA_CACHE = APP_CACHE_PREFIX + 'media-v1';

// Media cache housekeeping: 31 ambience/thunder mp3s + a few textures today,
// so this only ever bites if something starts writing unbounded URLs.
const MEDIA_CACHE_LIMIT = 200;

const INDEX_URL = './index.html';

// Install-blocking app shell (~1.6 MB). Everything the app needs to boot.
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.ico',
  './app.js',
  './pwa.js',
  './workers/inflateSaveFile.worker.js',
  './lightningGenerator.js',
  './upstreamLightningGenerator.js',
  './libraries/chart.js',
  './libraries/chartjs-adapter-date-fns.js',
  './libraries/dat.gui.min.js',
  './libraries/pako.min.js',
  './shaders/common.glsl',
  './shaders/commonDisplay.glsl',
  './shaders/fragment/IRtempDisplayShader.frag',
  './shaders/fragment/advectionShader.frag',
  './shaders/fragment/airQualityDisplayShader.frag',
  './shaders/fragment/bloomBlurShader.frag',
  './shaders/fragment/boundaryShader.frag',
  './shaders/fragment/capeColumnShader.frag',
  './shaders/fragment/capeDisplayShader.frag',
  './shaders/fragment/curlShader.frag',
  './shaders/fragment/humidityDisplayShader.frag',
  './shaders/fragment/isolateBrightPartsShader.frag',
  './shaders/fragment/lightingShader.frag',
  './shaders/fragment/lightningLocationShader.frag',
  './shaders/fragment/lightningRenderStateShader.frag',
  './shaders/fragment/lightningActiveShader.frag',
  './shaders/fragment/lightningIlluminationShader.frag',
  './shaders/fragment/lightningEventShader.frag',
  './shaders/fragment/postProcessingShader.frag',
  './shaders/fragment/precipDisplayShader.frag',
  './shaders/fragment/precipitationShader.frag',
  './shaders/fragment/pressureShader.frag',
  './shaders/fragment/realisticDisplayShader.frag',
  './shaders/fragment/reflectivityDisplayShader.frag',
  './shaders/fragment/setupShader.frag',
  './shaders/fragment/skyBackgroundDisplayShader.frag',
  './shaders/fragment/temperatureDisplayShader.frag',
  './shaders/fragment/tornadoGateShader.frag',
  './shaders/fragment/tornadoDamageShader.frag',
  './shaders/fragment/universalDisplayShader.frag',
  './shaders/fragment/velocityShader.frag',
  './shaders/fragment/vorticityShader.frag',
  './shaders/vertex/dispShader.vert',
  './shaders/vertex/postProcessingShader.vert',
  './shaders/vertex/precipDisplayShader.vert',
  './shaders/vertex/precipitationShader.vert',
  './shaders/vertex/realDispShader.vert',
  './shaders/vertex/simShader.vert',
  './resources/icons/weather/cloud.svg',
  './resources/icons/weather/cloud-rain.svg',
  './resources/icons/weather/cloud-snow.svg',
  './resources/icons/weather/cloud-sun.svg',
  './resources/icons/weather/moon.svg',
  './resources/icons/weather/sun.svg',
  './resources/icons/app/icon-192.png',
  './resources/icons/app/icon-512.png',
  './resources/icons/app/icon-maskable-192.png',
  './resources/icons/app/icon-maskable-512.png',
  './resources/icons/app/apple-touch-icon.png',
  './resources/img/ColorScales.png',
  './resources/img/Panel.png',
  './resources/img/Discord.png',
  './resources/img/Github.png',
  './resources/img/Patreon.png',
  './resources/img/Youtube.png',
  './resources/img/A380.png',
  './resources/img/A380_R.png',
  './resources/img/A380_gear.png'
];

// Too heavy to block the install on, but still needed for a fully offline
// session. Fetched one by one *after* the worker takes control.
const DEFERRED = [
  './resources/img/noise_texture.jpg',
  './resources/img/background.png',
  './resources/img/surfaceTextureMap-2048.png'
];

// Files that must never be pulled into a cache (the repo ships a 21 MB source
// zip next to index.html, and range requests can't be stored reliably).
const SKIP = /\.(zip|weathersandbox|mp4|webm)$/i;

// Dynamic API routes are never pulled into the static shell cache.
const API = /(^|\/)api\//;

const SHELL_PATHS = new Set(
  PRECACHE.concat(DEFERRED).map((path) => new URL(path, self.location.href).pathname)
);

/**
 * Cache keys are query-stripped: the page requests `app.js?v=2026-12-14.12`
 * while the cache holds the plain `app.js` URL. Freshness for unversioned
 * assets comes from VERSION alone (the precache installs clean bytes and the
 * old shell is purged at activation); ?v=-versioned assets are additionally
 * stale-while-revalidated on every load, so they self-heal without waiting
 * for a VERSION bump.
 */
function cacheKey(url) {
  const parsed = new URL(url, self.location.href);
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

function offlinePage() {
  const body =
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>2D Weather Sandbox — offline</title><style>' +
    'html,body{height:100%;margin:0}body{display:flex;align-items:center;' +
    'justify-content:center;background:#111820;color:#fff;font-family:system-ui,sans-serif;' +
    'text-align:center;padding:24px}main{max-width:26rem}h1{font-size:1.15rem;font-weight:600;' +
    'margin:0 0 .5rem}p{margin:0;color:rgba(255,255,255,.72);font-size:.9rem;line-height:1.6}' +
    '</style></head><body><main><h1>2D Weather Sandbox is offline</h1>' +
    '<p>The app shell has not been cached yet. Reconnect once and reload, ' +
    'and the sandbox will start without a network from then on.</p></main></body></html>';
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
}

// ---------------------------------------------------------------------------
// install / activate
// ---------------------------------------------------------------------------

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // One request at a time on purpose: a single missing optional file must
      // not throw away the whole precache, and phones dislike 60 parallel
      // connections. Slightly slower install, much better failure behaviour.
      const failures = [];
      for (const path of PRECACHE) {
        const key = cacheKey(path);
        try {
          if (await cache.match(key)) continue;
          const response = await fetch(key, { cache: 'reload' });
          if (!response.ok) throw new Error(response.status + ' ' + response.statusText);
          await cache.put(key, response);
        } catch (error) {
          failures.push(path);
          console.warn('[sw] precache failed:', path, error && error.message);
        }
      }
      if (failures.length) console.warn('[sw] ' + failures.length + ' shell file(s) not cached');
      // A couple of optional files may 404 without hurting anything, but if a
      // large part of the shell is unreachable we would install a worker that
      // can never boot the app. Fail the install instead, so the previous
      // worker (or the plain network) keeps working.
      if (failures.length > Math.floor(PRECACHE.length / 4)) {
        throw new Error('[sw] ' + failures.length + ' shell files unavailable; keeping the previous worker');
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Only this app's own caches are touched: the origin may host other
      // projects, and their caches are none of our business.
      const names = await caches.keys();
      await Promise.all(
        names.map((name) => {
          const ours = name.startsWith(APP_CACHE_PREFIX);
          const current = name === SHELL_CACHE || name === MEDIA_CACHE;
          return ours && !current ? caches.delete(name) : null;
        })
      );

      await self.clients.claim();

      // Warm the heavy art in the background; the app is already usable and
      // the downloads are sequential so they don't fight the first frames.
      const cache = await caches.open(SHELL_CACHE);
      for (const path of DEFERRED) {
        const key = cacheKey(path);
        try {
          if (await cache.match(key)) continue;
          const response = await fetch(key);
          if (response.ok) await cache.put(key, response);
        } catch (error) {
          // Offline during activation: the runtime handler will pick this up
          // the first time the app asks for it while online.
        }
      }
    })()
  );
});

// ---------------------------------------------------------------------------
// fetch
// ---------------------------------------------------------------------------

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }

  // Let the browser handle cross-origin traffic and the update checks.
  if (url.origin !== self.location.origin) return;
  if (url.pathname === self.location.pathname) return;
  if (SKIP.test(url.pathname)) return;
  if (API.test(url.pathname)) return;
  if (request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(event, request));
    return;
  }

  event.respondWith(handleAsset(event, request, url));
});

/**
 * Navigations: network-first. The page the user gets is the page the server has.
 * GitHub Pages answers with an ETag; no-cache makes the revalidation cheap (304).
 * The cached document exists for the offline launch and for a half-finished deploy.
 */
async function handleNavigation(event, request) {
  const cache = await caches.open(SHELL_CACHE);
  const key = cacheKey(INDEX_URL);

  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) {
      event.waitUntil(cache.put(key, response.clone()));
      return response;
    }
    const cached = await cache.match(key);
    return cached || offlinePage();
  } catch (error) {
    const cached = await cache.match(key);
    return cached || offlinePage();
  }
}

/**
 * Shader sources: network-first. app.js builds every shader from one set of
 * files (common.glsl plus each .frag/.vert), so they must all come from the same
 * deploy. A cached copy is used only when the network fails.
 *
 * Other shell assets: cache-first, except when the URL carries a ?v= buster —
 * those are revalidated in the background (stale-while-revalidate), so a
 * versioned file that slipped into the cache stale self-heals on the next load.
 * Unversioned media files: cache-first, then network.
 */
async function handleAsset(event, request, url) {
  const key = cacheKey(url.href);
  const isShellAsset = SHELL_PATHS.has(url.pathname);
  const shellCache = await caches.open(SHELL_CACHE);
  const versioned = url.searchParams.has('v');

  if (isShellAsset && SHADER_SOURCE.test(url.pathname))
    return networkFirstShader(event, request, shellCache, key);

  if (isShellAsset) {
    const shellHit = await shellCache.match(key);
    if (versioned) return staleWhileRevalidate(event, shellCache, key, shellHit, request);
    if (shellHit) return shellHit;
    return fetchInto(event, request, key, shellCache, false);
  }

  const mediaCache = await caches.open(MEDIA_CACHE);
  const mediaHit = await mediaCache.match(key);
  if (mediaHit) return mediaHit;
  return fetchInto(event, request, key, mediaCache, true);
}

const SHADER_SOURCE = /\.(glsl|frag|vert)$/;

async function networkFirstShader(event, request, cache, key) {
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok && response.status === 200 && response.type === 'basic')
      event.waitUntil(cache.put(key, response.clone()));
    if (response.ok) return response;
  } catch (error) {
    // offline: fall through to the cached copy
  }
  const cached = await cache.match(key);
  return cached || new Response('', { status: 504, statusText: 'Offline' });
}

/** Serve the cached copy instantly; fetch fresh bytes in the background. */
async function staleWhileRevalidate(event, cache, key, hit, request) {
  const fresh = (async () => {
    try {
      const response = await fetch(request, { cache: 'no-cache' });
      if (response.ok && response.status === 200 && response.type === 'basic') {
        await cache.put(key, response.clone());
      }
      return response;
    } catch (error) {
      return null; // offline: the cached copy is all we have
    }
  })();
  // The event must not finish before the fetch is done, but the response we
  // return is independent of it.
  event.waitUntil(fresh);
  if (hit) return hit;
  const response = await fresh;
  return response || new Response('', { status: 504, statusText: 'Offline' });
}

async function fetchInto(event, request, key, cache, isMedia) {
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const cached = await cache.match(key);
    if (cached) return cached;
    return new Response('', { status: 504, statusText: 'Offline' });
  }

  // Opaque/partial/error responses are served through but never stored.
  if (response.ok && response.status === 200 && response.type === 'basic') {
    event.waitUntil(
      (async () => {
        try {
          await cache.put(key, response.clone());
          if (isMedia) await pruneMedia(cache);
        } catch (error) {
          // Quota or a response that cannot be cloned: ignore.
        }
      })()
    );
  }

  return response;
}

async function pruneMedia(cache) {
  const keys = await cache.keys();
  if (keys.length <= MEDIA_CACHE_LIMIT) return;
  const excess = keys.length - MEDIA_CACHE_LIMIT;
  for (let i = 0; i < excess; i++) await cache.delete(keys[i]);
}

// Lets the page force an update right after a new worker is found, and answer
// which VERSION this worker serves — the page asks before committing to a
// simulation start, so a tab that was open across a deploy reloads instead of
 // mixing two builds in one session.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data && event.data.type === 'PING_VERSION' && event.ports && event.ports[0]) {
    try {
      event.ports[0].postMessage({ version : VERSION });
    } catch (error) {
      // A closed port: the page is gone or does not want an answer.
    }
  }
});
