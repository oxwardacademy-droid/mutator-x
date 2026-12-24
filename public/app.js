// Mutator X — interface. © ON-PONY ManageCorp. Licence AGPL-3.0.
import { $, $$, esc, icon, api, toast, run, can, form, S, LS } from './core.js';
import { MODS, setup, tick } from './modules.js';

const TABS = ['Intelligence', 'Analyse', 'Action', 'Terrain'];
let tab = LS.get('tab', 0), locked = LS.get('locked', false), layout = LS.get('layout', {}), order = LS.get('order', []), sound = LS.get('sound', true), mounted = {};
const L = (m) => ({ tab: m.tab, w: m.w, h: m.h, ...layout[m.id] });
const saveL = () => { LS.set('layout', layout); LS.set('order', order); };

function login(st) {
  const first = st.setup;
  $('#app').innerHTML = `<div class="login"><form><img src="media/on-pony.webp" alt="ON-PONY" width="52" height="52" style="object-fit:contain"><h1>Mutator X</h1><p class="mut">${first ? 'Créez votre compte administrateur. Le mot de passe reste connu de vous seul.' : 'Connectez-vous pour ouvrir votre poste.'}</p>
  ${first && st.needsCode ? "<label>Code d'installation<input name=\"code\" required autocomplete=\"off\"></label>" : ''}<label>Identifiant<input name="name" required minlength="3" autocomplete="username"></label><label>Mot de passe${first ? ' (12 caractères minimum)' : ''}<input name="password" type="password" required ${first ? 'minlength="12"' : ''} autocomplete="${first ? 'new' : 'current'}-password"></label><button class="pri">${first ? 'Créer le compte' : 'Se connecter'}</button></form></div>`;
  $('form').onsubmit = run(async (e) => { e.preventDefault(); await api(first ? 'setup' : 'login', form(e.target)); start(); });
}

export async function refresh() { Object.assign(S, await api('state')); draw(); }
export function draw(only) { for (const [id, el] of Object.entries(mounted)) if (!only || only.includes(id)) { const m = MODS.find((x) => x.id === id); try { m.draw?.($('.b', el)); } catch (e) { console.error(id, e); } } launchBar(); }

function shell() {
  $('#app').innerHTML = `<header><div class="brand"><img src="media/on-pony.webp" alt=""><span><b>ON-PONY</b><small>ManageCorp</small></span></div><div class="brand"><span><b>MUTATOR X</b><small>Unité d'observation</small></span></div>
  <span class="row"><span class="dot ok" id="net"></span><span id="nett">En ligne</span></span><div class="clock"><span id="clk"></span><small id="day"></small></div><button id="snd" aria-label="Son des alertes"></button><span class="tag">${esc(S.me.name)}</span>
  <nav class="tabs">${TABS.map((t, i) => `<button data-tab="${i}">${t}</button>`).join('')}</nav></header>
  <div class="search">${icon('search')}<input id="q" type="search" placeholder="Rechercher un module, un site, une zone, une alerte" aria-label="Rechercher"><div id="found" hidden></div></div>
  <div id="launch"></div><div class="shell"><div class="rail">${[['grid', 'Tableau de bord', 'globalmap'], ['radar', 'Séismes', 'seismic'], ['chart', 'Analytique', 'analytics'], ['target', 'Pilotage drone', 'uav'], ['globe', 'Carte', 'map'], ['bell', 'Alertes', 'alerts'], ['file', 'Rapports', 'reports'], ['gear', 'Paramètres', ''], ['out', 'Se déconnecter', 'out']].map(([i, t, g]) => `<button title="${t}" aria-label="${t}" data-go="${g}">${icon(i)}</button>`).join('')}</div>
  <main><div class="bar"><span id="lt"></span><span class="row"><button id="rst">Disposition d'origine</button><button id="lck">${icon('lock')}<span></span></button></span></div><div class="grid" id="grid"></div></main></div>
  <footer>© ON-PONY ManageCorp · Tuned by On-Pony Technology · Logiciel libre sous licence AGPL-3.0</footer>`;
  $$('[data-tab]').forEach((b) => b.onclick = () => { tab = +b.dataset.tab; LS.set('tab', tab); board(); });
  $$('[data-go]').forEach((b) => b.onclick = run(async () => { const g = b.dataset.go; if (g === 'out') { await api('logout', {}); location.reload(); } else if (g) reveal(g); else (await import('./settings.js')).open(); }));
  const sb = $('#snd'), ds = () => sb.innerHTML = icon(sound ? 'sound' : 'mute'); ds(); sb.onclick = () => { sound = !sound; LS.set('sound', sound); ds(); };
  $('#lck').onclick = () => { locked = !locked; LS.set('locked', locked); lock(); };
  $('#rst').onclick = () => { layout = {}; order = []; saveL(); board(); };
  const q = $('#q'), f = $('#found');
  q.oninput = () => { const v = q.value.trim().toLowerCase(); if (!v) { f.hidden = true; return; } const hit = [...MODS.map((m) => [m.title, 'Module', m.id]), ...S.sites.map((s) => [s.name, 'Site', 'sites']), ...S.zones.map((s) => [s.name, 'Zone', 'zones']), ...S.devices.map((s) => [s.name, 'Caméra', 'ports']), ...S.alerts.slice(0, 80).map((s) => [s.title, 'Alerte', 'alerts'])].filter((x) => x[0].toLowerCase().includes(v)).slice(0, 12); f.innerHTML = hit.map((x) => `<button data-r="${x[2]}"><span>${esc(x[0])}</span><span class="mut">${x[1]}</span></button>`).join('') || '<div style="padding:12px" class="mut">Aucun résultat</div>'; f.hidden = false; $$('[data-r]', f).forEach((b) => b.onclick = () => { f.hidden = true; q.value = ''; reveal(b.dataset.r); }); };
  q.onkeydown = (e) => { if (e.key === 'Escape') f.hidden = true; if (e.key === 'Enter') $('[data-r]', f)?.click(); };
  board();
}
function lock() { $('#grid').className = 'grid ' + (locked ? 'locked' : 'free'); $('#lt').textContent = locked ? 'Disposition bloquée' : 'Disposition libre : déplacez les modules par leur en-tête, ajustez-les par leurs bords'; $('#lck span').textContent = locked ? 'Débloquer' : 'Bloquer'; }
export function reveal(id) { const m = MODS.find((x) => x.id === id); if (!m) return; if (L(m).tab !== tab) { tab = L(m).tab; LS.set('tab', tab); board(); } const el = mounted[id]; el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600); }

function board() {
  $$('[data-tab]').forEach((b) => b.setAttribute('aria-current', +b.dataset.tab === tab));
  for (const id of Object.keys(mounted)) MODS.find((m) => m.id === id).unmount?.(); mounted = {};
  const g = $('#grid'); g.innerHTML = '';
  const rank = (m) => { const i = order.indexOf(m.id); return i < 0 ? 100 + MODS.indexOf(m) : i; };
  for (const m of MODS.filter((x) => L(x).tab === tab && (!x.role || can(x.role))).sort((a, b) => rank(a) - rank(b))) {
    const el = document.createElement('section'); el.className = 'mod'; el.dataset.id = m.id; el.setAttribute('aria-label', m.title); size(el, m);
    el.innerHTML = `<div class="h"><h2>${m.title}</h2><select aria-label="Onglet du module">${TABS.map((t, i) => `<option value="${i}" ${i === tab ? 'selected' : ''}>${t}</option>`).join('')}</select></div><div class="b ${m.flush ? 'flush' : ''}"></div><i class="rs e"></i><i class="rs s"></i><i class="rs se"></i>`;
    g.append(el); mounted[m.id] = el;
    $('select', el).onchange = (e) => { layout[m.id] = { ...layout[m.id], tab: +e.target.value }; saveL(); board(); };
    $('.h', el).onpointerdown = (e) => drag(e, el); $$('.rs', el).forEach((r) => r.onpointerdown = (e) => resize(e, el, m, r.className));
    try { m.mount?.($('.b', el)); } catch (e) { console.error(m.id, e); }
  }
  lock(); draw();
}
const size = (el, m) => { const l = L(m); el.style.gridColumn = 'span ' + l.w; el.style.gridRow = 'span ' + l.h; };
function drag(e, el) {
  if (locked || e.target.closest('select,button') || e.button) return; e.preventDefault(); el.classList.add('drag'); let over = null;
  const mv = (x) => { const t = document.elementsFromPoint(x.clientX, x.clientY).map((n) => n.closest?.('.mod')).find((n) => n && n !== el); if (t !== over) { over?.classList.remove('hit'); over = t; over?.classList.add('hit'); } };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); el.classList.remove('drag'); if (over) { over.classList.remove('hit'); const all = $$('.mod'), fwd = all.indexOf(el) < all.indexOf(over); over[fwd ? 'after' : 'before'](el); order = [...$$('.mod').map((n) => n.dataset.id), ...order.filter((i) => !mounted[i])]; saveL(); } };
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}
function resize(e, el, m, c) {
  if (locked) return; e.preventDefault(); const col = $('#grid').clientWidth / 12, r = el.getBoundingClientRect();
  const mv = (x) => { const l = L(m); if (!c.endsWith(' s')) l.w = Math.max(2, Math.min(12, Math.round((x.clientX - r.left) / col))); if (!c.endsWith(' e')) l.h = Math.max(5, Math.min(40, Math.round((x.clientY - el.getBoundingClientRect().top) / 30))); layout[m.id] = l; size(el, m); m.resize?.(); };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); saveL(); m.resize?.(); m.draw?.($('.b', el)); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}

function beep() { if (!sound) return; try { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); o.connect(g).connect(c.destination); o.frequency.value = 880; g.gain.setValueAtTime(.12, c.currentTime); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + .6); o.start(); o.stop(c.currentTime + .6); setTimeout(() => c.close(), 900); } catch {} }
function launchBar() {
  const box = $('#launch'); if (!box) return; const d = S.dispatches.filter((x) => x.status === 'en attente');
  const html = d.map((x) => `<div class="launch"><span><b>Vérification par drone · ${esc(x.zone)}</b><br><span class="sm">${x.launchAt ? `Décollage automatique dans <b data-at="${x.launchAt}"></b>` : x.blocked.length ? 'Impossible pour le moment : ' + esc(x.blocked.join(', ')) : 'Votre confirmation est nécessaire pour décoller.'}</span></span>${can('operator') ? `<span class="row"><button data-l="${x.id}" class="pri">Faire décoller</button><button data-x="${x.id}" class="dan">Annuler</button></span>` : ''}</div>`).join('');
  if (box.dataset.h === html) return; box.dataset.h = html; box.innerHTML = html;
  $$('[data-l]', box).forEach((b) => b.onclick = run(async () => { await api(`dispatches/${b.dataset.l}/launch`, {}); refresh(); })); $$('[data-x]', box).forEach((b) => b.onclick = run(async () => { await api(`dispatches/${b.dataset.x}/dismiss`, {}); refresh(); }));
}

let es, pend;
function stream() {
  es?.close(); es = new EventSource('/api/stream'); const net = (ok) => { $('#net').className = 'dot ' + (ok ? 'ok' : 'bad'); $('#nett').textContent = ok ? 'En ligne' : 'Reconnexion'; };
  es.onopen = () => net(true); es.onerror = () => net(false);
  es.onmessage = (e) => {
    const { type, data } = JSON.parse(e.data);
    if (type === 'drone') { S.drone = data; draw(['uav', 'map', 'scope']); return; }
    if (type === 'alert') { toast(data.title, data.level !== 'info'); beep(); if (document.hidden && window.Notification?.permission === 'granted') new Notification('Mutator X', { body: data.title }); }
    if (type === 'mission') toast(`${data.name} : mission ${data.status}${data.reason ? ' (' + data.reason + ')' : ''}`, ['échouée', 'interrompue'].includes(data.status));
    clearTimeout(pend); pend = setTimeout(run(refresh), 300);
  };
}
async function start() {
  const st = await api('status'); try { Object.assign(S, await api('state')); } catch { S.me = null; return login(st); }
  await setup(); shell(); stream();
  setInterval(() => { const d = new Date(); $('#clk').textContent = d.toISOString().slice(11, 19) + ' UTC'; $('#day').textContent = d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); $$('[data-at]').forEach((b) => b.textContent = Math.max(0, Math.ceil((b.dataset.at - Date.now()) / 1000)) + ' s'); tick(); }, 1000);
}
start().catch((e) => { $('#app').innerHTML = `<div class="login"><div class="err">${esc(e.message)}</div></div>`; });
