/* Windows 7 Aero layer: original in-repo synthesized Windows-7-flavored UI cues
 * (no Microsoft recordings or third-party audio — see
 * resources/sounds/ATTRIBUTION.md), the dat.gui folder accordion, true hide/show
 * of the control panel, the bottom-docked Aero taskbar (Start orb, working Start
 * menu, pinned app button, tray, clock and Show desktop), and finite Web
 * Animations. All sounds start from user interaction and follow the simulation's
 * Sound setting. */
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
  function setSoundEnabled(next) {
    if (typeof guiControls !== 'undefined' && guiControls) guiControls.sound = !!next;
    else if (typeof guiControls_default !== 'undefined' && guiControls_default) guiControls_default.sound = !!next;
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

  function animate(element, keyframes, options) {
    if (!element || !element.animate) return;
    try { element.animate(keyframes, options); } catch (_) { /* Optional visual enhancement. */ }
  }
  function panelEntrance(element) {
    // Fade only: the panel holds its exact slot instead of settling in from below it.
    animate(element, [{ opacity: 0 },
      { opacity: 1 }], { duration: 220, easing: 'ease-out' });
  }
  function controlFeedback(element) {
    animate(element, [{ filter: 'brightness(1)' }, { filter: 'brightness(1.18)', offset: 0.4 },
      { filter: 'brightness(1)' }], { duration: 180, easing: 'ease-out' });
  }
  function denyFeedback(element) {
    /* Win7-style "critical stop" flourish: a red focus glow that blooms then fades. */
    animate(element, [{ boxShadow: '0 0 0 0 rgba(179, 38, 30, 0)' },
      { boxShadow: '0 0 0 3px rgba(179, 38, 30, 0.8)', offset: 0.35 },
      { boxShadow: '0 0 0 0 rgba(179, 38, 30, 0)' }],
      { duration: 420, easing: 'ease-out' });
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
  /* Menu content settles in with a short stagger — a calm window appearing,
   * not a aero scan. Decorative; skipped under reduced motion by CSS-priming. */
  function staggerChildren(panel) {
    if (!panel) return;
    const children = [...(panel.children || [])].slice(0, 12);
    children.forEach((child, i) => {
      // Fade only: rows hold their slots instead of sliding up into place.
      animate(child, [{ opacity: 0 },
        { opacity: 1 }],
        { duration: 240, delay: 40 + i * 40, easing: 'ease-out' });
    });
  }
  function startMotion() {
    const menu = document.getElementById('mainMenuContent');
    const choice = document.getElementById('mainMenuChoice');
    const setup = document.getElementById('mainMenuSetup');
    panelEntrance(choice);
    staggerChildren(choice);
    if (menu && typeof MutationObserver !== 'undefined') {
      let configuring = menu.classList.contains('is-configuring');
      new MutationObserver(() => {
        const next = menu.classList.contains('is-configuring');
        if (next !== configuring) {
          configuring = next;
          panelEntrance(document.getElementById(next ? 'mainMenuSetup' : 'mainMenuChoice'));
          if (next) {
            // Configuring view: everything below the choice screen settles in.
            const items = Array.from(menu.children || []).filter(el => el.id !== 'mainMenuChoice');
            staggerChildren({ children: items });
          } else {
            staggerChildren(document.getElementById('mainMenuChoice'));
          }
        }
      }).observe(menu, { attributes: true, attributeFilter: ['class'] });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startMotion, { once: true });
  else startMotion();

  /* ================= Control panel: true hide / show =================
   * dat.gui's built-in close button only collapses the rows (ul.closed).
   * The close path hides the whole control panel completely and a small
   * Aero reopen button appears in the top-right corner, on the
   * panel's own slot.
   * The dat.gui "H" shortcut is intercepted so both paths stay in sync. */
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
  // The taskbar's pinned app button mirrors the deck state, like a real
  // taskbar button pressed while its window is open.
  function syncTaskbarPin(showing) {
    const pin = typeof document.getElementById === 'function' ? document.getElementById('taskbarAppBtn') : null;
    if (!pin) return;
    pin.setAttribute('aria-pressed', showing ? 'true' : 'false');
    pin.classList.toggle('is-window-open', !!showing);
  }
  function hideDeck() {
    const ac = deckAc();
    if (!ac) return;
    ac.style.display = 'none';
    const chip = ensureReopenChip();
    if (!chip) return;
    chip.hidden = false;
    syncTaskbarPin(false);
    // Fade only: the chip stays pinned to its corner instead of sliding up through it.
    animate(chip, [{ opacity: 0.2 },
      { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }
  function showDeck() {
    const ac = deckAc();
    if (ac) ac.style.display = '';
    // Restore dat.gui's own visibility flag if it hid the container.
    if (ac && getComputedStyle(ac).display === 'none') ac.style.display = 'block';
    const chip = document.getElementById('deckReopenBtn');
    if (chip) chip.hidden = true;
    syncTaskbarPin(true);
    const main = ac && ac.querySelector('.dg.main');
    if (main) {
      // Fade only: never translate the panel. A translateY entrance starts it below
      // its slot — off the bottom edge entirely on short windows — and sticks there
      // whenever animations don't tick. The panel always occupies its exact position.
      animate(main, [{ opacity: 0.35 },
        { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    }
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

  /* ================= Taskbar: Start orb, Start menu, pinned app, tray, clock =================
   * A true Windows 7 taskbar docked to the bottom edge (opaque glass gradients —
   * the live WebGL canvas animates behind it, so no backdrop blur here). The
   * Start orb opens a real two-pane Start menu whose entries all do something;
   * the pinned app button toggles the control panel like a live taskbar
   * window button; the tray carries a sound toggle, two honest status icons
   * and a real local clock. All of it is additive chrome — the simulation is
   * unchanged underneath. */
  function taskbarEl(id) {
    return typeof document.getElementById === 'function' ? document.getElementById(id) : null;
  }
  function hideStartMenu() {
    const menu = taskbarEl('startMenu');
    const orb = taskbarEl('startOrbBtn');
    if (menu) menu.hidden = true;
    if (orb) orb.setAttribute('aria-expanded', 'false');
  }
  function toggleStartMenu() {
    const menu = taskbarEl('startMenu');
    const orb = taskbarEl('startOrbBtn');
    if (!menu) return;
    const open = !menu.hidden;
    hideStartMenu();
    if (!open) {
      menu.hidden = false;
      if (orb) orb.setAttribute('aria-expanded', 'true');
      cue('navigation');
    }
  }
  function confirmRestartToMenu() {
    // The intro screen is removed from the DOM once a session starts, so the
    // only honest "return to main menu" from inside a session is a reload.
    const restart = () => { try { window.location.reload(); } catch (_) { /* stay */ } };
    const message = 'Restart 2D Weather Sandbox and return to the main menu? The current session will be lost.';
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (window.confirm(message)) restart();
    } else {
      restart();
    }
  }
  function runStartMenuAction(action) {
    hideStartMenu();
    switch (action) {
      case 'new-simulation':
        cue('navigation');
        if (document.getElementById('IntroScreen')) {
          if (typeof window.showNewSimulationSetup === 'function') window.showNewSimulationSetup();
        } else {
          confirmRestartToMenu();
        }
        return;
      case 'toggle-controls':
        toggleDeck();
        return;
      case 'toggle-sound':
        setSoundEnabled(!soundEnabled());
        cue('toggle');
        syncVolumeTray();
        return;
      case 'restart':
        cue('minimize');
        confirmRestartToMenu();
        return;
      default:
        return;
    }
  }
  function syncVolumeTray() {
    const btn = taskbarEl('trayVolumeBtn');
    if (!btn) return;
    const on = soundEnabled();
    btn.classList.toggle('is-muted', !on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('title', on ? 'Sound: on — click to mute' : 'Sound: off — click to unmute');
  }
  function toggleVolume() {
    const on = soundEnabled();
    if (on) {
      cue('toggle'); // hear it before it goes quiet
      setSoundEnabled(false);
    } else {
      setSoundEnabled(true);
      cue('toggle');
    }
    syncVolumeTray();
  }
  function toggleShowDesktop() {
    const body = document.body;
    if (!body || !body.classList) return;
    const peek = body.classList.toggle('aero-peek');
    const btn = taskbarEl('showDesktopBtn');
    if (btn) {
      btn.classList.toggle('is-active', peek);
      btn.setAttribute('aria-pressed', peek ? 'true' : 'false');
      btn.setAttribute('title', peek ? 'Restore windows' : 'Show desktop');
    }
    cue('toggle');
  }
  function updateTaskbarClock() {
    const timeEl = taskbarEl('taskbarClockTime');
    const dateEl = taskbarEl('taskbarClockDate');
    const btn = taskbarEl('taskbarClockBtn');
    if (!timeEl && !dateEl) return;
    const now = new Date();
    try {
      if (timeEl) timeEl.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      if (dateEl) dateEl.textContent = now.toLocaleDateString([], { month: 'numeric', day: 'numeric', year: 'numeric' });
      if (btn) btn.setAttribute('title', now.toLocaleString());
    } catch (_) { /* locale-less environments keep the placeholder */ }
  }
  function toggleClockBalloon() {
    const balloon = taskbarEl('taskbarBalloon');
    if (!balloon) return;
    balloon.hidden = !balloon.hidden;
    if (!balloon.hidden) {
      const now = new Date();
      const stamp = taskbarEl('taskbarBalloonTime');
      if (stamp) {
        try { stamp.textContent = now.toLocaleString([], { dateStyle: 'full', timeStyle: 'long' }); }
        catch (_) { stamp.textContent = now.toString(); }
      }
      cue('navigation');
    }
  }
  function initTaskbar() {
    const orb = taskbarEl('startOrbBtn');
    const menu = taskbarEl('startMenu');
    // The VM test sandbox and exotic DOMs may lack the taskbar entirely.
    if (!orb && !menu) return;
    if (orb && menu) {
      orb.addEventListener('click', event => {
        event.preventDefault();
        toggleStartMenu();
      });
      menu.querySelectorAll('[data-aero-action]').forEach(node => {
        node.addEventListener('click', () => runStartMenuAction(node.getAttribute('data-aero-action')));
      });
      document.addEventListener('pointerdown', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (target && (orb.contains(target) || menu.contains(target))) return;
        hideStartMenu();
      }, true);
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape') hideStartMenu();
      });
    }
    const pin = taskbarEl('taskbarAppBtn');
    // toggleDeck() plays the minimize/restore glide itself — do not double-cue.
    if (pin) pin.addEventListener('click', () => toggleDeck());
    const vol = taskbarEl('trayVolumeBtn');
    if (vol) vol.addEventListener('click', toggleVolume);
    const desktop = taskbarEl('showDesktopBtn');
    if (desktop) desktop.addEventListener('click', toggleShowDesktop);
    const clockBtn = taskbarEl('taskbarClockBtn');
    if (clockBtn) clockBtn.addEventListener('click', toggleClockBalloon);
    updateTaskbarClock();
    const clock = taskbarEl('taskbarClockBtn');
    if (clock) {
      try { setInterval(updateTaskbarClock, 15000); } catch (_) { /* no timers: static clock is fine */ }
    }
    syncVolumeTray();
    syncTaskbarPin(!isDeckHidden());
  }
  try {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initTaskbar, { once: true });
    else initTaskbar();
  } catch (_) { /* Taskbar is an enhancement; the simulation never depends on it. */ }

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
      controlFeedback(commandLink);
      return;
    }
    const control = target.closest(controlSelector);
    if (!control) return;
    if (isDisabled(control)) { cue('denied'); denyFeedback(control); return; }
    if (control.matches('.main-menu-submit')) { cue('startup'); controlFeedback(control); return; }
    cue('navigation');
    controlFeedback(control);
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
  document.addEventListener('pointerover', event => {
    if (event.pointerType === 'touch') return;
    const target = event.target instanceof Element ? event.target : null;
    const control = target && target.closest('.main-menu-action, .main-menu-submit');
    if (!control || (event.relatedTarget && control.contains(event.relatedTarget))) return;
    animate(control, [{ filter: 'brightness(1)' }, { filter: 'brightness(1.25)' },
      { filter: 'brightness(1)' }], { duration: 230, easing: 'ease-out' });
  });
})();
