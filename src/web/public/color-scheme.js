// Same as Mantine's ColorSchemeScript (defaultColorScheme "auto"): sets the scheme before first paint.
// A separate file, not an inline script, so the Content-Security-Policy can forbid inline scripts.
try {
  var scheme = localStorage.getItem('mantine-color-scheme-value') || 'auto';
  var dark =
    scheme === 'dark' ||
    (scheme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-mantine-color-scheme', dark ? 'dark' : 'light');
} catch (e) {
  document.documentElement.setAttribute('data-mantine-color-scheme', 'light');
}
