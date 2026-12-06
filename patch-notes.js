(() => { const pp = document.getElementById('patchPanel'), open = o => pp.classList.toggle('open', o);
  document.getElementById('patchBtn').addEventListener('click', e => { e.stopPropagation(); open(true); });
  document.getElementById('pnClose').addEventListener('click', () => open(false));
  pp.addEventListener('click', e => { if (e.target === pp) open(false); });
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && pp.classList.contains('open')) { e.preventDefault(); e.stopImmediatePropagation(); open(false); } }, true); })();
