/*
 * 2D Weather Sandbox — PWA glue
 * ---------------------------------------------------------------------------
 * Three jobs, all progressive enhancements: nothing here runs (or breaks
 * anything) when service workers or install prompts are unavailable.
 *
 *   1. Register sw.js so a second visit — and every launch after an install —
 *      boots straight from cache, with no network.
 *   2. Keep the install honest: check for a new shell on load, on tab focus
 *      and every 20 minutes; when it activates, reload (unless a simulation
 *      is running). See the comment block inside.
 *   3. Offer the browser's "install app" prompt from the main menu, but only
 *      once the browser has actually decided the app is installable.
 */

(function () {
  'use strict';

  var SERVICE_WORKER = 'sw.js';
  var isHttp = /^https?:$/.test(window.location.protocol);
  var pwaHasServiceWorker = isHttp && 'serviceWorker' in navigator;

  // -------------------------------------------------------------------------
  // 1. Service worker — register, and keep the install up to date
  // -------------------------------------------------------------------------
  // Registering is not enough: without registration.update() the browser only
  // re-checks sw.js at its own discretion (typically on navigation, throttled
  // to once per 24h), so a redeployed build can sit unseen for days — the old
  // shell keeps being served and the page keeps running old code. To keep the
  // app honest we check on load, whenever the tab becomes visible again, and
  // on an interval. When a new worker activates (it skips waiting on install)
  // the controllerchange handler reloads the page once so the open tab runs
  // the new build — unless a simulation is running, in which case the next
  // launch picks the new shell up (app.js's build check covers that too).

  var UPDATE_INTERVAL_MS = 20 * 60 * 1000; // 20 minutes
  var refreshing = false;
  // Whether this tab was controlled by a worker when it booted. Absent a
  // controller, the upcoming controllerchange (if any) is the very first
  // install claiming the page — nothing to reload for. With one, a
  // controllerchange means a newer build took over from under us.
  var hadController = pwaHasServiceWorker && !!navigator.serviceWorker.controller;

  function isIntroScreenVisible() {
    // The sim start path removes #IntroScreen from the DOM; while it exists a
    // reload loses nothing. Mid-simulation we do not yank the page.
    return !!document.getElementById('IntroScreen');
  }

  function checkForUpdate(registration) {
    try {
      var p = registration.update();
      if (p && typeof p.catch === 'function') p.catch(function () { /* offline: try again later */ });
    } catch (error) {
      /* browsers without update(): rely on navigation heuristics */
    }
  }

  function wireUpdateFlow(registration) {
    checkForUpdate(registration);
    window.setInterval(function () { checkForUpdate(registration); }, UPDATE_INTERVAL_MS);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') checkForUpdate(registration);
    });

    // A worker that is already waiting (installed earlier, page never
    // reloaded) gets nudged; sw.js also self-skipWaits on install.
    if (registration.waiting && navigator.serviceWorker.controller) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    }

    registration.addEventListener('updatefound', function () {
      var newWorker = registration.installing;
      if (!newWorker) return;
      newWorker.addEventListener('statechange', function () {
        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
          newWorker.postMessage({ type: 'SKIP_WAITING' });
        }
      });
    });
  }

  if (pwaHasServiceWorker) {
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (refreshing) return;
      if (!hadController) return; // first-ever install claiming this page
      if (!isIntroScreenVisible()) {
        // Simulation in progress: keep the session; the next launch (or the
        // app.js build check) picks up the fresh shell.
        return;
      }
      refreshing = true;
      window.location.reload();
    });

    window.addEventListener('load', function () {
      navigator.serviceWorker.register(SERVICE_WORKER, { scope: './', updateViaCache: 'none' }).then(function (registration) {
        wireUpdateFlow(registration);
      }).catch(function (error) {
        // file://, private-mode quotas and old browsers all land here; the app
        // works exactly as before without a worker.
        console.info('[pwa] service worker not registered:', error && error.message);
      });
    });
  }

  // -------------------------------------------------------------------------
  // 2. Install button
  // -------------------------------------------------------------------------

  var deferredPrompt = null;
  var wrap = null;
  var button = null;

  function isStandalone() {
    return (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  function setButtonVisible(visible) {
    if (!wrap) return;
    if (visible) {
      wrap.hidden = false;
      wrap.removeAttribute('aria-hidden');
    } else {
      wrap.hidden = true;
      wrap.setAttribute('aria-hidden', 'true');
    }
  }

  function onBeforeInstallPrompt(event) {
    // Keep the browser's mini-infobar away and use our own button instead.
    event.preventDefault();
    if (isStandalone()) return;
    deferredPrompt = event;
    setButtonVisible(true);
  }

  function onAppInstalled() {
    deferredPrompt = null;
    setButtonVisible(false);
  }

  function onInstallClick() {
    if (!deferredPrompt) return;
    var prompt = deferredPrompt;
    deferredPrompt = null;
    setButtonVisible(false);

    prompt.prompt();
    var choice = prompt.userChoice;
    if (choice && typeof choice.then === 'function') {
      choice.then(function (result) {
        console.info('[pwa] install prompt:', result && result.outcome);
      });
    }
  }

  // Registered before first paint: the prompt event can fire before
  // DOMContentLoaded on fast repeat visits.
  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  window.addEventListener('appinstalled', onAppInstalled);

  function init() {
    wrap = document.getElementById('installAppWrap');
    button = document.getElementById('installAppButton');

    if (button) button.addEventListener('click', onInstallClick);
    setButtonVisible(deferredPrompt !== null && !isStandalone());
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
