(() => {
  const key = 'phyfog.theme';
  const themes = new Map([['lab', '科研软件'], ['book', '物理教材'], ['chalk', '黑板板书']]);
  const root = document.documentElement;
  const pickers = () => document.querySelectorAll('select[data-theme-picker]');
  const valid = value => themes.has(value) ? value : 'lab';
  function apply(value) {
    const theme = valid(value);
    for (const picker of pickers()) picker.value = theme;
    if (theme === root.dataset.theme) return;
    root.dataset.theme = theme;
    window.dispatchEvent(new CustomEvent('phyfog:theme', { detail: { theme } }));
  }

  // Set before first paint. Storage may be unavailable in an embedded webview.
  let stored;
  try { stored = localStorage.getItem(key); } catch {}
  root.dataset.theme = valid(stored);
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(event.newValue);
  });
  document.addEventListener('DOMContentLoaded', () => {
    for (const picker of pickers()) {
      picker.replaceChildren(...Array.from(themes, ([value, label]) => new Option(label, value)));
      picker.value = root.dataset.theme;
      picker.addEventListener('change', () => {
        apply(picker.value);
        try { localStorage.setItem(key, picker.value); } catch {}
      });
    }
  });
})();
