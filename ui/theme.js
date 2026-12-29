// Runs before first paint so the page never flashes the wrong theme.
(function () {
  'use strict';
  var root = document.documentElement;
  var key = 'difficode-theme';
  var system = window.matchMedia('(prefers-color-scheme: dark)');
  var choice = null;
  try {
    choice = localStorage.getItem(key);
  } catch (_) {
    /* the choice then lasts for this page only */
  }
  function apply() {
    root.setAttribute('data-theme', choice === 'dark' || choice === 'light' ? choice : system.matches ? 'dark' : 'light');
  }
  apply();
  system.addEventListener('change', apply);
  window.DifficodeTheme = {
    current: function () {
      return root.getAttribute('data-theme');
    },
    toggle: function () {
      choice = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(key, choice);
      } catch (_) {
        /* see above */
      }
      apply();
      return choice;
    },
  };
})();
