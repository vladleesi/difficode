// Theme before first paint, then the controls and the recording. The page reads fine without this file.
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

  // The recording gets its own buttons below. Its built-in controls go before they are ever drawn,
  // because the picture has another size with them.
  if (window.IntersectionObserver) {
    new MutationObserver(function (_, observer) {
      var video = document.querySelector('.player video');
      if (!video) return;
      observer.disconnect();
      video.controls = false;
    }).observe(root, { childList: true, subtree: true });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var theme = document.getElementById('theme');
    function label() {
      theme.setAttribute('aria-label', root.getAttribute('data-theme') === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    }
    label();
    system.addEventListener('change', function () {
      apply();
      label();
    });
    theme.addEventListener('click', function () {
      choice = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      // Back to what the system uses: follow it again instead of pinning the theme.
      if (choice === (system.matches ? 'dark' : 'light')) choice = null;
      try {
        if (choice) localStorage.setItem(key, choice);
        else localStorage.removeItem(key);
      } catch (_) {
        /* see above */
      }
      apply();
      label();
    });

    var said = document.getElementById('said'); // read out by screen readers
    document.querySelectorAll('.copy').forEach(function (copy) {
      var source = document.getElementById(copy.getAttribute('data-copy'));
      copy.addEventListener('click', function () {
        function done(text) {
          copy.textContent = text;
          said.textContent = text;
          setTimeout(function () {
            copy.textContent = 'Copy';
            said.textContent = '';
          }, 1600);
        }
        function select() {
          var range = document.createRange();
          range.selectNodeContents(source);
          var selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          done('Selected');
        }
        if (!navigator.clipboard) return select();
        navigator.clipboard.writeText(source.textContent).then(function () {
          done('Copied');
        }, select);
      });
    });

    // A link in the phone menu goes to a part of this page, so the menu has to close itself.
    var menu = document.getElementById('menu');
    menu.addEventListener('click', function (event) {
      if (event.target.closest('a') && menu.hidePopover && menu.matches(':popover-open')) menu.hidePopover();
    });
    // On a wider page, as after turning a phone, the same links are in the header.
    window.matchMedia('(min-width: 52rem)').addEventListener('change', function (event) {
      if (event.matches && menu.hidePopover && menu.matches(':popover-open')) menu.hidePopover();
    });

    // The recording loops while it is on screen. Pausing it by hand, or asking the system for less
    // motion, keeps it still until the button is pressed.
    var video = document.querySelector('.player video');
    if (!video || !window.IntersectionObserver) return;
    var player = video.closest('.player');
    var play = document.getElementById('play');
    var full = document.getElementById('full');
    var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    var wanted = !calm.matches;
    var visible = false;
    function update() {
      if (wanted && visible) {
        video.play().catch(function () {
          /* the browser wants a click first, and the button is there */
        });
      } else {
        video.pause();
      }
    }
    function show() {
      player.classList.toggle('playing', !video.paused);
      play.setAttribute('aria-label', video.paused ? 'Play the recording' : 'Pause the recording');
    }
    video.addEventListener('play', show);
    video.addEventListener('pause', show);
    play.addEventListener('click', function () {
      wanted = video.paused;
      update();
    });
    calm.addEventListener('change', function () {
      wanted = !calm.matches;
      update();
    });

    var open = video.requestFullscreen || video.webkitEnterFullscreen;
    full.hidden = !open;
    full.addEventListener('click', function () {
      open.call(video);
    });
    document.addEventListener('fullscreenchange', function () {
      video.controls = document.fullscreenElement === video;
      if (!video.controls) wanted = !video.paused;
    });

    player.querySelector('.player-buttons').hidden = false;
    new IntersectionObserver(function (entries) {
      visible = entries[entries.length - 1].intersectionRatio >= 0.4;
      if (!document.fullscreenElement) update();
    }, { threshold: [0, 0.4] }).observe(video);
  });
})();
