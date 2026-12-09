(() => {
  const storageKey = '42-coin-explorer-layout-theme';
  const validThemes = new Set(['new']);
  const fallbackTheme = 'new';
  const colorStorageKey = '42-coin-explorer-color-theme';
  let colorTheme = 'light';
  try {
    if (localStorage.getItem(colorStorageKey) === 'dark') colorTheme = 'dark';
  } catch { /* Color preferences work without storage. */ }

  function updateColorTheme() {
    document.documentElement.dataset.colorTheme = colorTheme;
    document.querySelectorAll('[data-color-theme-toggle]').forEach(button => {
      const next = colorTheme === 'light' ? 'dark' : 'light';
      button.textContent = next === 'dark' ? 'Dark' : 'Light';
      button.setAttribute('aria-label', 'Switch to ' + next + ' theme');
    });
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = document.documentElement.dataset.layoutTheme === 'original'
      ? '#303030' : colorTheme === 'dark' ? '#14211b' : '#ffffff';
  }

  function storedTheme() {
    try {
      const value = localStorage.getItem(storageKey);
      return validThemes.has(value) ? value : fallbackTheme;
    } catch {
      return fallbackTheme;
    }
  }

  function updateControls(theme) {
    document.querySelectorAll('[data-layout-theme-option]').forEach((button) => {
      const active = button.dataset.layoutThemeOption === theme;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function setTheme(nextTheme, options = {}) {
    const theme = validThemes.has(nextTheme) ? nextTheme : fallbackTheme;
    document.documentElement.dataset.layoutTheme = theme;

    updateColorTheme();

    if (options.persist !== false) {
      try {
        localStorage.setItem(storageKey, theme);
      } catch {
        // Browser storage can be disabled without breaking the theme toggle.
      }
    }

    updateControls(theme);

    if (options.emit !== false) {
      window.dispatchEvent(new CustomEvent('42-coin-layout-theme-change', {
        detail: { theme }
      }));
    }

    return theme;
  }

  const initialTheme = storedTheme();
  document.documentElement.dataset.layoutTheme = initialTheme;
  document.documentElement.style.background = '';
  updateColorTheme();

  window.coin42LayoutTheme = Object.freeze({
    get: () => document.documentElement.dataset.layoutTheme || fallbackTheme,
    set: (theme) => setTheme(theme)
  });

  function bindControls() {
    updateColorTheme();
    document.querySelectorAll('[data-color-theme-toggle]').forEach(button => {
      button.addEventListener('click', () => {
        colorTheme = colorTheme === 'light' ? 'dark' : 'light';
        try { localStorage.setItem(colorStorageKey, colorTheme); } catch { /* Optional preference. */ }
        // Cookie lets the server render the correct static <html> theme on the next load.
        document.cookie = colorStorageKey + '=' + colorTheme + '; max-age=31536000; path=/; SameSite=Lax';
        updateColorTheme();
      });
    });
    updateControls(document.documentElement.dataset.layoutTheme || fallbackTheme);
    document.querySelectorAll('[data-layout-theme-option]').forEach((button) => {
      button.addEventListener('click', () => {
        setTheme(button.dataset.layoutThemeOption);
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindControls, { once: true });
  } else {
    bindControls();
  }

  function loadServerVersion() {
    if (typeof document.getElementById !== 'function') return;
    const el = document.getElementById('server-version');
    if (!el || typeof fetch !== 'function') return;
    fetch('/api/v1/status').then(r => (r.ok ? r.json() : null)).then(data => {
      const sub = data && data.network && data.network.subversion;
      const m = typeof sub === 'string' ? sub.match(/:([^/]+)\/?$/) : null;
      if (m && m[1]) {
        el.textContent = 'v' + m[1];
        el.title = '42-coin Core on this server: ' + sub;
      }
    }).catch(() => { /* Version label is optional. */ });
  }

  function bindFooterVersionCopy() {
    if (typeof document.getElementById !== 'function') return;
    const el = document.getElementById('footer-version');
    if (!el || el.dataset.copyBound) return;
    el.dataset.copyBound = '1';
    el.addEventListener('click', async () => {
      const text = el.textContent.trim();
      let ok = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          ok = true;
        }
      } catch { /* fall through to legacy path */ }
      if (!ok) {
        // Legacy fallback for non-secure (HTTP) contexts.
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.append(ta);
        ta.select();
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        ta.remove();
      }
      el.title = ok ? 'Copied!' : 'Copy failed';
      let toast = el.parentElement ? el.parentElement.querySelector('.footer-copy-toast') : null;
      if (!toast && el.parentElement) {
        toast = document.createElement('span');
        toast.className = 'footer-copy-toast';
        el.parentElement.append(toast);
      }
      if (toast) {
        toast.textContent = ok ? 'Copied!' : 'Copy failed';
        toast.classList.add('visible');
        setTimeout(() => { toast.classList.remove('visible'); el.title = 'Copy version'; }, 1200);
      } else {
        setTimeout(() => { el.title = 'Copy version'; }, 1200);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadServerVersion, { once: true });
    document.addEventListener('DOMContentLoaded', bindFooterVersionCopy, { once: true });
  } else {
    loadServerVersion();
    bindFooterVersionCopy();
  }
})();
