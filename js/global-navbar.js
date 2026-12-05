/**
 * js/global-navbar.js
 * Single shared controller for the #sfx-global-nav component across all pages.
 * Handles responsive mobile drawer toggle and closes on navigation/Escape.
 */
(function () {
  'use strict';

  function initGlobalNavbar() {
    var nav = document.getElementById('sfx-global-nav');
    if (!nav || nav.dataset.sfxNavBound === '1') return;
    nav.dataset.sfxNavBound = '1';

    var toggle = document.getElementById('ew-mobile-toggle');
    var drawer = document.getElementById('ew-mobile-drawer');
    if (!toggle || !drawer) return;

    function setOpen(open) {
      drawer.classList.toggle('is-open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    toggle.addEventListener('click', function () {
      setOpen(!drawer.classList.contains('is-open'));
    });

    drawer.addEventListener('click', function (e) {
      if (e.target && e.target.closest('a, button')) {
        setOpen(false);
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && drawer.classList.contains('is-open')) {
        setOpen(false);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initGlobalNavbar);
  } else {
    initGlobalNavbar();
  }
})();
