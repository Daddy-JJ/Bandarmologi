(() => {
  const root = document.documentElement, theme = document.querySelector('#theme-btn');
  const schemeMeta = document.querySelector('meta[name="color-scheme"]');
  const apply = mode => {
    const resolved = mode === 'light' ? 'light' : 'dark';
    root.dataset.theme = resolved;
    if (schemeMeta) schemeMeta.content = resolved;
    theme.setAttribute('aria-pressed', String(resolved === 'light'));
  };
  try { apply(localStorage.getItem('bd-theme') === 'light' ? 'light' : 'dark'); } catch { apply('dark'); }
  theme.onclick = () => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    apply(next);
    try { localStorage.setItem('bd-theme', next); } catch {}
  };
  window.addEventListener('storage', e => {
    if (e.key === 'bd-theme' && e.newValue) apply(e.newValue);
  });
  const menu = document.querySelector('#menu-btn'), sidebar = document.querySelector('#sidebar'), scrim = document.querySelector('#scrim');
  const mq = matchMedia('(max-width: 1080px)');
  function show(open, focus = false) {
    menu.hidden = !mq.matches;
    menu.style.display = mq.matches ? 'grid' : 'none';
    sidebar.dataset.open = scrim.dataset.open = String(open);
    sidebar.inert = mq.matches && !open;
    menu.setAttribute('aria-expanded', String(open));
    if (focus && (open || mq.matches)) (open ? sidebar.querySelector('.nav-item, a') : menu)?.focus();
  }
  sidebar.addEventListener('click', e => { if (e.target.closest('button.nav-item, .preset-btn') && sidebar.dataset.open === 'true') show(false); });
  menu.onclick = () => show(sidebar.dataset.open !== 'true', true);
  scrim.onclick = () => show(false, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && sidebar.dataset.open === 'true') show(false, true); });
  mq.addEventListener('change', () => show(false));
  show(false);
})();
