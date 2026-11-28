(function () {
  try {
    var theme = localStorage.getItem('crate-theme');
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.dataset.theme = theme;
    }
    if (localStorage.getItem('crate-sidebar') === 'collapsed') {
      document.documentElement.dataset.sidebar = 'collapsed';
    }
  } catch (error) {
    // Storage can be unavailable; the defaults are fine.
  }
})();
