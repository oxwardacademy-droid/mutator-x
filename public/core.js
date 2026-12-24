// Fonctions communes à toute l'interface.
export const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ICONS = { grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', radar: 'M12 12l6-6M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5', chart: 'M4 20V10M10 20V4M16 20v-7M21 20H3', target: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10', globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18', bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4', file: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7', gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M19 5l-3 3M8 16l-3 3', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M20 20l-4-4', lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3', sound: 'M4 9h4l5-4v14l-5-4H4zM17 9a4 4 0 0 1 0 6', mute: 'M4 9h4l5-4v14l-5-4H4zM17 9l4 6M21 9l-4 6', out: 'M10 4H5v16h5M14 8l4 4-4 4M18 12H9' };
export const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;

export async function api(path, body, method) {
  const r = await fetch('/api/' + path, body === undefined && !method ? {} : { method: method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({ error: 'Réponse illisible du serveur' }));
  if (r.status === 401 && S.me) { S.me = null; location.reload(); }
  if (!r.ok) throw new Error(j.error || 'Erreur ' + r.status);
  return j;
}
export function toast(m, bad) { const d = document.createElement('div'); d.textContent = m; if (bad) d.className = 'bad'; $('#toast').append(d); setTimeout(() => d.remove(), bad ? 8000 : 4500); }
export const run = (f) => async (...a) => { try { return await f(...a); } catch (e) { toast(e.message, true); } };
export const can = (r) => ({ viewer: 1, operator: 2, admin: 3 })[S.me?.role] >= { viewer: 1, operator: 2, admin: 3 }[r];
export const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? "à l'instant" : s < 3600 ? `il y a ${Math.floor(s / 60)} min` : s < 86400 ? `il y a ${Math.floor(s / 3600)} h` : new Date(t).toLocaleDateString('fr-FR'); };
export function dialog(html) { const d = $('#dlg'); d.innerHTML = html + '<div class="row" style="justify-content:flex-end;margin-top:16px"><button data-close>Fermer</button></div>'; if (!d.open) d.showModal(); $$('[data-close]', d).forEach((b) => b.onclick = () => d.close()); return d; }
export const form = (f) => Object.fromEntries($$('[name]', f).map((e) => [e.name, e.type === 'checkbox' ? e.checked : e.value]));

export const S = { me: null };
export const LS = { get(k, d) { try { return JSON.parse(localStorage.getItem('mx-' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('mx-' + k, JSON.stringify(v)); } catch {} } };
