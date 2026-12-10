/* Flat UI layer (December 2026 redesign, supersedes the Aero motion layer):
 * original in-repo synthesized UI cues (no Microsoft recordings or third-party
 * audio — see resources/sounds/ATTRIBUTION.md), the dat.gui folder accordion,
 * and true hide/show of the control panel. There is no visual motion of any
 * kind — menus, panels and the reopen chip change state instantly; sounds
 * remain because they are audio feedback, not animation. All sounds start
 * from user interaction and follow the simulation's Sound setting. */
(() => {
  'use strict';
  const soundFiles = {
    navigation: 'resources/sounds/ui/navigation.wav',
    notify: 'resources/sounds/ui/notify.wav',
    toggle: 'resources/sounds/ui/toggle.wav',
    slider: 'resources/sounds/ui/slider.wav',
    denied: 'resources/sounds/ui/critical-stop.wav',
    minimize: 'resources/sounds/ui/minimize.wav',
    restore: 'resources/sounds/ui/restore.wav',
    startup: 'resources/sounds/ui/startup.wav'
  };
  const soundVolumes = { navigation: 0.34, notify: 0.4, toggle: 0.3, slider: 0.16, denied: 0.36, minimize: 0.32, restore: 0.32, startup: 0.5 };
  const sounds = Object.create(null);
  let lastSliderCue = -Infinity;
  if (typeof Chart !== 'undefined' && Chart.defaults && Chart.defaults.font)
    Chart.defaults.font.family = 'Segoe UI, Tahoma, sans-serif';

  function soundEnabled() {
    return typeof guiControls === 'undefined' || !guiControls ?
      (typeof guiControls_default === 'undefined' || guiControls_default.sound !== false) :
      guiControls.sound !== false;
  }

  function stopSounds() {
    Object.values(sounds).forEach(sound => { sound.pause(); sound.currentTime = 0; });
  }

  function cue(kind) {
    if (!soundEnabled()) { stopSounds(); return; }
    try {
      const sound = sounds[kind] || (sounds[kind] = new Audio(soundFiles[kind]));
      sound.volume = soundVolumes[kind] || 0.3;
      sound.currentTime = 0;
      const playing = sound.play();
      if (playing && typeof playing.catch === 'function') playing.catch(() => {});
    } catch (_) { /* Blocked or unsupported audio never interrupts controls. */ }
  }

  /* Accordion: opening a top-level category tab closes the others, so the
   * panel always shows exactly one focused group instead of stacking every
   * opened category. Nested tabs (Wind Push Extras, Current Performance)
   * stay independent of the top-level accordion. */
  let syncingCategory = false;
  const TOP_FOLDER_SELECTOR = '.dg.main > ul > li.folder';
  function expandExclusive(folder) {
    if (!folder || typeof folder.matches !== 'function') return; // exotic DOMs / test shims: keep the default toggle
    if (!folder.matches(TOP_FOLDER_SELECTOR)) return; // nested tabs keep their own state
    const inner = folder.querySelector(':scope > .dg > ul');
    if (!inner || inner.classList.contains('closed')) return; // it was just collapsed; leave the rest alone
    if (typeof document.querySelectorAll !== 'function') return;
    syncingCategory = true;
    try {
      document.querySelectorAll(TOP_FOLDER_SELECTOR).forEach(sibling => {
        if (sibling === folder) return;
        const ul = sibling.querySelector(':scope > .dg > ul');
        if (ul && !ul.classList.contains('closed')) {
          // Click through dat.gui's own toggle so its internal folder state stays consistent.
          const siblingTitle = sibling.querySelector(':scope > .dg > ul > li.title');
          if (siblingTitle) siblingTitle.click();
        }
      });
    } catch (_) { /* Accordion is an enhancement; dat.gui's own toggle always wins. */ }
    finally {
      syncingCategory = false;
    }
  }
  function isDisabled(control) {
    return control.disabled || control.getAttribute('aria-disabled') === 'true' ||
      (control.disabled === undefined && control.classList && control.classList.contains('disabled'));
  }

  /* ================= Control panel: true hide / show =================
   * dat.gui's built-in close button only collapses the rows (ul.closed).
   * The close path hides the whole control panel completely and a small
   * reopen button appears in the top-right corner, on the panel's own
   * slot. The dat.gui "H" shortcut is intercepted so both paths stay in sync. */
  function deckAc() {
    if (typeof document.querySelector !== 'function') return null;
    return document.querySelector('.dg.ac');
  }
  function isDeckHidden() {
    const ac = deckAc();
    return !!ac && ac.style.display === 'none';
  }
  function ensureReopenChip() {
    if (typeof document.createElement !== 'function') return null;
    let chip = document.getElementById('deckReopenBtn');
    if (chip) return chip;
    chip = document.createElement('button');
    chip.id = 'deckReopenBtn';
    chip.type = 'button';
    chip.hidden = true;
    chip.setAttribute('aria-label', 'Show simulation controls');
    chip.setAttribute('title', 'Show simulation controls (H)');
    chip.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="2"/>' +
      '<path d="M3 10h18M6.6 7.8h.01M9.4 7.8h.01"/></svg>' +
      '<span>Show controls</span>';
    chip.addEventListener('click', () => { showDeck(); cue('restore'); });
    document.body.appendChild(chip);
    return chip;
  }
  function hideDeck() {
    const ac = deckAc();
    if (!ac) return;
    ac.style.display = 'none';
    const chip = ensureReopenChip();
    if (chip) chip.hidden = false;
  }
  function showDeck() {
    const ac = deckAc();
    if (ac) ac.style.display = '';
    // Restore dat.gui's own visibility flag if it hid the container.
    if (ac && getComputedStyle(ac).display === 'none') ac.style.display = 'block';
    const chip = document.getElementById('deckReopenBtn');
    if (chip) chip.hidden = true;
  }
  function toggleDeck() {
    const showing = isDeckHidden();
    if (showing) showDeck();
    else hideDeck();
    cue(showing ? 'restore' : 'minimize');
  }
  // Capture phase: runs before dat.gui's own delegated handlers can react.
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    const closeButton = target && target.closest('.dg.main > .close-button');
    if (!closeButton) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cue('minimize');
    hideDeck();
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'h' && event.key !== 'H') return;
    const active = document.activeElement;
    if (active && (active.type === 'text' || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    toggleDeck();
  }, true);
  // Keep the reopen chip honest if dat.gui re-shows the deck itself (e.g. starting a new simulation).
  try {
    if (typeof MutationObserver !== 'undefined' && typeof document.querySelector === 'function') {
      const syncChip = () => {
        const ac = deckAc();
        if (ac && ac.style.display !== 'none') {
          const chip = document.getElementById('deckReopenBtn');
          if (chip) chip.hidden = true;
        }
      };
      const watchDeck = () => {
        const ac = deckAc();
        if (ac && !ac.__chipWatched) {
          ac.__chipWatched = true;
          new MutationObserver(syncChip).observe(ac, { attributes: true, attributeFilter: ['style', 'class'] });
        }
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchDeck, { once: true });
      else watchDeck();
    }
  } catch (_) { /* Chip sync is best-effort; hide/show still work. */ }
  try {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensureReopenChip, { once: true });
    else ensureReopenChip();
  } catch (_) { /* No chip in exotic DOMs; the close button still hides the deck. */ }


  const controlSelector = 'button, input[type="button"], a';
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('#mainCanvas, #graphCanvas, #dropletInfoCanvas')) return;
    if (target.closest('input[type="checkbox"], input[type="range"], select, .dg .slider')) return;
    // Folder tabs: nudge the panel accordion; the tab itself is stock dat.gui chrome.
    const title = target.closest('.dg li.title');
    if (title && !isDisabled(title)) {
      if (syncingCategory) return; // accordion sync click: dat.gui toggles, we stay quiet
      cue('navigation');
      const folder = title.closest('li.folder');
      if (folder)
        expandExclusive(folder);
      return;
    }
    // Command links (New Simulation / Load Simulation / Install App) get the
    // two-note notification chime, like a confirmation dialog answering.
    const commandLink = target.closest('.main-menu-action');
    if (commandLink && !isDisabled(commandLink)) {
      cue('notify');
      return;
    }
    const control = target.closest(controlSelector);
    if (!control) return;
    if (isDisabled(control)) { cue('denied'); return; }
    if (control.matches('.main-menu-submit')) { cue('startup'); return; }
    cue('navigation');
  });
  document.addEventListener('change', event => {
    const target = event.target;
    if (target instanceof Element && target.matches('input[type="checkbox"], select'))
      cue('toggle');
  });
  document.addEventListener('input', event => {
    const target = event.target;
    if (!(target instanceof Element) || !target.matches('input[type="range"]')) return;
    const now = performance.now();
    if (now - lastSliderCue < 120) return;
    lastSliderCue = now;
    cue('slider');
  });
  document.addEventListener('pointerdown', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('.dg .slider')) cue('slider');
  });
})();
