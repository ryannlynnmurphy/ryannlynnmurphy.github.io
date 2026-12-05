(() => {
  document.querySelectorAll('[data-year]').forEach(node => node.textContent = new Date().getFullYear());
  const pathname = location.pathname.replace(/index\.html$/, '').replace(/\/+$/, '');
  const active = pathname.includes('/work/') ? 'work' : pathname.includes('/theatre') ? 'theatre' : pathname.includes('/about') ? 'about' : pathname.includes('/contact') ? 'contact' : '';
  if (active) document.querySelectorAll('.site-nav a[data-nav]').forEach(link => { if (link.dataset.nav === active) link.setAttribute('aria-current', 'page'); });
  const page = document.querySelector('main[data-page-tabs]');
  if (page) {
    const panels = [...page.querySelectorAll(':scope > .content-section')];
    if (panels.length > 1) {
      const tabs = document.createElement('div'); tabs.className = 'case-tabs'; tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Page sections');
      panels.forEach((panel, index) => {
        const heading = panel.querySelector('h2');
        const label = heading ? heading.textContent.trim() : `Section ${index + 1}`;
        const id = `page-panel-${index + 1}`, tabId = `page-tab-${index + 1}`;
        panel.id = id; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', tabId); panel.tabIndex = 0; panel.hidden = index !== 0;
        const tab = document.createElement('button'); tab.id = tabId; tab.type = 'button'; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', id); tab.setAttribute('aria-selected', String(index === 0)); tab.tabIndex = index === 0 ? 0 : -1; tab.textContent = label;
        tab.addEventListener('click', () => select(index));
        tab.addEventListener('keydown', event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? panels.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : panels.length - 1)) % panels.length;
          select(next); tabs.children[next].focus();
        });
        tabs.append(tab);
      });
      page.insertBefore(tabs, panels[0]);
      function select(index) { panels.forEach((panel, i) => { panel.hidden = i !== index; tabs.children[i].setAttribute('aria-selected', String(i === index)); tabs.children[i].tabIndex = i === index ? 0 : -1; }); }
    }
  }
  const modal = document.getElementById('embed-modal');
  if (!modal) return;
  const frame = document.getElementById('project-frame'), title = document.getElementById('embed-title');
  const external = document.getElementById('embed-external'), fallback = document.getElementById('embed-fallback-link'), close = modal.querySelector('.embed-close');
  const pageParts = document.querySelectorAll('.site-header, main, .site-footer'); let lastFocus;
  const dismiss = () => { modal.classList.remove('is-open'); modal.setAttribute('aria-hidden', 'true'); document.body.classList.remove('no-scroll'); pageParts.forEach(part => part.inert = false); frame.src = 'about:blank'; if (lastFocus) lastFocus.focus(); };
  document.querySelectorAll('.launch-link').forEach(button => button.addEventListener('click', () => { const src = button.dataset.embed; title.textContent = button.dataset.title || 'Project experience'; external.href = fallback.href = src; lastFocus = button; pageParts.forEach(part => part.inert = true); modal.classList.add('is-open'); modal.setAttribute('aria-hidden', 'false'); document.body.classList.add('no-scroll'); frame.src = src; close.focus(); }));
  close.addEventListener('click', dismiss);
  modal.addEventListener('click', event => { if (event.target === modal) dismiss(); });
  document.addEventListener('keydown', event => { if (!modal.classList.contains('is-open')) return; if (event.key === 'Escape') { dismiss(); return; } if (event.key !== 'Tab') return; const focusable = [...modal.querySelectorAll('a[href], button:not([disabled]), iframe')]; const first = focusable[0], last = focusable[focusable.length - 1]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); } });
})();