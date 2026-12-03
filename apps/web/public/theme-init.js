// Applies the saved theme before the first paint so dark mode never flashes light.
// Loaded from <head> as a file (the Content-Security-Policy forbids inline scripts).
// Keep in sync with src/lib/theme.ts.
(function () {
  var theme = 'system';
  try {
    theme = localStorage.getItem('finance-tracker.theme') || 'system';
  } catch {
    /* storage blocked: follow the system */
  }
  var dark =
    theme === 'dark' ||
    (theme !== 'light' &&
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
})();
