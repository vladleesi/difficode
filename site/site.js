// Theme before first paint, then the two controls. The page reads fine without this file.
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

  document.addEventListener('DOMContentLoaded', function () {
    var theme = document.getElementById('theme');
    function label() {
      theme.setAttribute('aria-label', root.getAttribute('data-theme') === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    }
    label();
    theme.addEventListener('click', function () {
      choice = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(key, choice);
      } catch (_) {
        /* see above */
      }
      apply();
      label();
    });

    var copy = document.getElementById('copy');
    var command = document.getElementById(copy.getAttribute('data-copy'));
    copy.addEventListener('click', function () {
      function done(text) {
        copy.textContent = text;
        setTimeout(function () {
          copy.textContent = 'Copy';
        }, 1600);
      }
      function select() {
        var range = document.createRange();
        range.selectNodeContents(command);
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        done('Selected');
      }
      if (!navigator.clipboard) return select();
      navigator.clipboard.writeText(command.textContent).then(function () {
        done('Copied');
      }, select);
    });
  });
})();
