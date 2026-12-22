(() => {
  const root = document.documentElement;
  const theme = document.querySelector('#theme-btn');
  const schemeMeta = document.querySelector('meta[name="color-scheme"]');
  const SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>';
  const MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

  const apply = (mode) => {
    const resolved = mode === 'dark' ? 'dark' : 'light';
    root.dataset.theme = resolved;
    if (schemeMeta) schemeMeta.content = resolved;
    if (theme) {
      const isDark = resolved === 'dark';
      theme.setAttribute('aria-pressed', String(isDark));
      theme.setAttribute('aria-label', isDark ? 'Ganti ke mode terang' : 'Ganti ke mode gelap');
      theme.setAttribute('title', isDark ? 'Aktifkan mode terang (Ceramic Day)' : 'Aktifkan mode gelap (Midnight Platform)');
      const lbl = theme.querySelector('.theme-label');
      if (lbl) {
        lbl.textContent = isDark ? 'Terang' : 'Gelap';
        const icon = theme.querySelector('svg');
        if (icon) icon.outerHTML = isDark ? SUN_SVG : MOON_SVG;
      } else {
        theme.innerHTML = isDark ? SUN_SVG : MOON_SVG;
      }
    }
  };

  let saved = null;
  try { saved = localStorage.getItem('bd-theme'); } catch {}
  apply(saved === 'dark' ? 'dark' : 'light');

  if (theme) {
    theme.onclick = () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      apply(next);
      try { localStorage.setItem('bd-theme', next); } catch {}
    };
  }
  window.addEventListener('storage', (e) => {
    if (e.key === 'bd-theme' && e.newValue) apply(e.newValue);
  });

  const menu = document.querySelector('#menu-btn');
  const sidebar = document.querySelector('#sidebar');
  const scrim = document.querySelector('#scrim');
  const mq = matchMedia('(max-width: 1080px)');

  function show(open, focus = false) {
    if (!menu || !sidebar || !scrim) return;
    menu.hidden = !mq.matches;
    menu.style.display = mq.matches ? 'grid' : 'none';
    sidebar.dataset.open = scrim.dataset.open = String(open);
    sidebar.inert = mq.matches && !open;
    menu.setAttribute('aria-expanded', String(open));
    if (focus && (open || mq.matches)) (open ? sidebar.querySelector('.nav-item, a') : menu)?.focus();
  }

  if (sidebar) {
    sidebar.addEventListener('click', (e) => {
      if (e.target.closest('button.nav-item, .preset-btn') && sidebar.dataset.open === 'true') show(false);
    });
  }
  if (menu) menu.onclick = () => show(sidebar.dataset.open !== 'true', true);
  if (scrim) scrim.onclick = () => show(false, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sidebar && sidebar.dataset.open === 'true') show(false, true);
  });
  mq.addEventListener('change', () => show(false));
  show(false);
})();
