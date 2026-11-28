(function () {
  'use strict';

  var root = document.documentElement;
  var sidebar = document.getElementById('sidebar');
  var mobileQuery = window.matchMedia('(max-width: 899px)');

  /* ---------------------------------------------------------------- */
  /* Theme                                                             */
  /* ---------------------------------------------------------------- */

  var themeButton = document.querySelector('[data-theme-toggle]');
  var themeLabel = document.querySelector('[data-theme-label]');
  var THEMES = ['system', 'light', 'dark'];
  var THEME_NAMES = { system: 'System theme', light: 'Light theme', dark: 'Dark theme' };

  function currentTheme() {
    return root.dataset.theme === 'light' || root.dataset.theme === 'dark'
      ? root.dataset.theme
      : 'system';
  }

  function applyThemeLabel() {
    var theme = currentTheme();
    if (themeLabel) themeLabel.textContent = THEME_NAMES[theme];
    if (themeButton) {
      themeButton.setAttribute('aria-label', THEME_NAMES[theme] + '. Change color theme.');
      themeButton.setAttribute('title', THEME_NAMES[theme] + '. Change color theme.');
    }
  }

  if (themeButton) {
    applyThemeLabel();
    themeButton.addEventListener('click', function () {
      var next = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];
      if (next === 'system') {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = next;
      }
      try {
        localStorage.setItem('crate-theme', next);
      } catch (error) {
        // Ignore storage errors.
      }
      applyThemeLabel();
    });
  }

  /* ---------------------------------------------------------------- */
  /* Sidebar collapse (desktop)                                        */
  /* ---------------------------------------------------------------- */

  var collapseButton = document.querySelector('[data-sidebar-toggle]');

  function syncCollapseButton() {
    if (!collapseButton) return;
    var collapsed = root.dataset.sidebar === 'collapsed';
    collapseButton.setAttribute('aria-expanded', String(!collapsed));
    var label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    collapseButton.setAttribute('aria-label', label);
    collapseButton.setAttribute('title', label);
  }

  if (collapseButton) {
    syncCollapseButton();
    collapseButton.addEventListener('click', function () {
      var collapsed = root.dataset.sidebar === 'collapsed';
      if (collapsed) {
        delete root.dataset.sidebar;
      } else {
        root.dataset.sidebar = 'collapsed';
      }
      try {
        localStorage.setItem('crate-sidebar', collapsed ? 'expanded' : 'collapsed');
      } catch (error) {
        // Ignore storage errors.
      }
      syncCollapseButton();
    });
  }

  /* ---------------------------------------------------------------- */
  /* Mobile drawer                                                     */
  /* ---------------------------------------------------------------- */

  var drawerButtons = Array.prototype.slice.call(
    document.querySelectorAll('[data-drawer-open]'),
  );
  var drawerCloseButtons = Array.prototype.slice.call(
    document.querySelectorAll('[data-drawer-close]'),
  );
  var lastFocus = null;

  function setDrawer(open, restoreFocus) {
    document.body.classList.toggle('drawer-open', open);
    drawerButtons.forEach(function (button) {
      button.setAttribute('aria-expanded', String(open));
    });
    if (sidebar) {
      if (mobileQuery.matches) {
        sidebar.inert = !open;
      } else {
        sidebar.inert = false;
      }
    }
    if (open) {
      lastFocus = document.activeElement;
      var closeButton = sidebar ? sidebar.querySelector('.sidebar-close') : null;
      if (closeButton) closeButton.focus();
    } else if (restoreFocus && lastFocus && typeof lastFocus.focus === 'function') {
      lastFocus.focus();
    }
  }

  drawerButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      setDrawer(true, false);
    });
  });

  drawerCloseButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      setDrawer(false, true);
    });
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && document.body.classList.contains('drawer-open')) {
      setDrawer(false, true);
    }
    if (
      event.key !== 'Tab' ||
      !document.body.classList.contains('drawer-open') ||
      !sidebar
    ) {
      return;
    }
    var focusable = Array.prototype.filter.call(
      sidebar.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
      function (element) {
        return element.getClientRects().length > 0;
      },
    );
    if (!focusable.length) return;
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  function syncDrawerMode() {
    if (!sidebar) return;
    if (mobileQuery.matches) {
      if (!document.body.classList.contains('drawer-open')) sidebar.inert = true;
    } else {
      document.body.classList.remove('drawer-open');
      sidebar.inert = false;
      drawerButtons.forEach(function (button) {
        button.setAttribute('aria-expanded', 'false');
      });
    }
  }

  syncDrawerMode();
  if (typeof mobileQuery.addEventListener === 'function') {
    mobileQuery.addEventListener('change', syncDrawerMode);
  } else if (typeof mobileQuery.addListener === 'function') {
    mobileQuery.addListener(syncDrawerMode);
  }

  /* ---------------------------------------------------------------- */
  /* Sort selects                                                      */
  /* ---------------------------------------------------------------- */

  document.querySelectorAll('[data-auto-submit]').forEach(function (select) {
    select.addEventListener('change', function () {
      var form = select.closest('form');
      if (!form) return;
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
    });
  });

  /* ---------------------------------------------------------------- */
  /* Upload dropzone                                                   */
  /* ---------------------------------------------------------------- */

  var fileInput = document.querySelector('[data-file-input]');
  if (fileInput) {
    var dropzone = fileInput.closest('[data-dropzone]');
    var fileName = dropzone ? dropzone.querySelector('[data-file-name]') : null;

    function formatSize(bytes) {
      if (bytes < 1024) return bytes + ' B';
      var units = ['KB', 'MB', 'GB'];
      var amount = bytes / 1024;
      var unit = 0;
      while (amount >= 1024 && unit < units.length - 1) {
        amount /= 1024;
        unit += 1;
      }
      return (amount >= 100 ? Math.round(amount) : amount.toFixed(1)) + ' ' + units[unit];
    }

    function showFile() {
      var file = fileInput.files && fileInput.files[0];
      if (!fileName) return;
      if (file) {
        fileName.textContent = file.name + ', ' + formatSize(file.size);
        if (dropzone) dropzone.classList.add('has-file');
      } else {
        fileName.textContent = 'No file chosen';
        if (dropzone) dropzone.classList.remove('has-file');
      }
    }

    fileInput.addEventListener('change', showFile);

    if (dropzone) {
      ['dragenter', 'dragover'].forEach(function (eventName) {
        dropzone.addEventListener(eventName, function (event) {
          event.preventDefault();
          dropzone.classList.add('is-dragging');
        });
      });
      ['dragleave', 'drop'].forEach(function (eventName) {
        dropzone.addEventListener(eventName, function (event) {
          event.preventDefault();
          dropzone.classList.remove('is-dragging');
        });
      });
      dropzone.addEventListener('drop', function (event) {
        var dropped = event.dataTransfer && event.dataTransfer.files;
        if (!dropped || !dropped.length) return;
        try {
          var transfer = new DataTransfer();
          transfer.items.add(dropped[0]);
          fileInput.files = transfer.files;
          showFile();
        } catch (error) {
          // Fall back to the regular file picker.
        }
      });
    }
  }
})();
