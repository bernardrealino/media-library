'use strict';
// Media Library front end. Plain JS, no build step. Routes: #/library #/favorites #/videos #/albums
// #/folder/:id #/duplicates #/trash #/sources

const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4l14 8-14 8z"/></svg>',
  heart: '<svg class="fav" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-4.5-9.5-9A5.5 5.5 0 0112 6a5.5 5.5 0 019.5 6c-2.5 4.5-9.5 9-9.5 9z"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>',
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
  grid: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/></svg>',
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true" style="width:12px;height:12px"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>',
};

async function api(url, opts = {}) {
  const res = await fetch(url, opts.body ? { method: opts.method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(opts.body) } : opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms);
}
const n = (x) => Number(x || 0).toLocaleString();
function bytes(b) { if (!b) return '0 B'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; const i = Math.min(4, Math.floor(Math.log(b) / Math.log(1024))); return `${(b / 1024 ** i).toFixed(i > 1 ? 1 : 0)} ${u[i]}`; }
function dur(s) { if (!s) return ''; s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : m) + ':' + String(x).padStart(2, '0'); }
const toDate = (t) => (t ? new Date(t.length === 7 ? `${t}-01T12:00:00` : t.length === 10 ? `${t}T12:00:00` : t) : null);
const fmtDay = (t) => toDate(t).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
const fmtMonth = (t) => toDate(t).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const fmtFull = (t) => (t ? toDate(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
function range(a, b) {
  if (!a) return '';
  const da = toDate(a), db = toDate(b || a);
  const o = { month: 'short', year: 'numeric' };
  const sa = da.toLocaleDateString(undefined, o), sb = db.toLocaleDateString(undefined, o);
  return sa === sb ? sa : `${sa} – ${sb}`;
}

function tileHtml(it, i) {
  const img = it.thumb ? `<img loading="lazy" decoding="async" draggable="false" src="/files/thumb/${it.id}/s" alt="">` : `<span class="noimg">${esc(it.ext)}</span>`;
  const badge = it.type === 'video' ? `<span class="badge">${ICON.play}${dur(it.dur)}</span>` : '';
  const sel = SEL.ids.has(it.id) ? ' sel' : '';
  return `<button type="button" class="tile${sel}" data-i="${i}" data-id="${it.id}" draggable="true" aria-label="${esc(it.name)}">${img}${badge}${it.fav ? ICON.heart : ''}</button>`;
}

// ---------- Album tree (sidebar), selecting and moving ----------
const SEL = { on: false, ids: new Set() };
const ITEM_SEL = '.grid .tile[data-id], .lrow[data-id]'; // photos that can be selected and moved
const TREE = { data: [], byId: new Map(), kids: new Map(), filter: '', open: new Set() };
let treeFirstLoad = localStorage.getItem('treeOpen') == null;
try { TREE.open = new Set(JSON.parse(localStorage.getItem('treeOpen')) || []); } catch { /* keep empty */ }
const saveOpen = () => localStorage.setItem('treeOpen', JSON.stringify([...TREE.open]));

function indexTree() {
  TREE.byId = new Map(); TREE.kids = new Map();
  for (const s of TREE.data) {
    if (s.root) TREE.byId.set(s.root, { id: s.root, name: s.name, parent: null, total: s.total, src: s });
    for (const f of s.folders) TREE.byId.set(f.id, { ...f, src: s });
  }
  for (const f of TREE.byId.values()) {
    if (f.parent == null || !TREE.byId.has(f.parent)) continue;
    if (!TREE.kids.has(f.parent)) TREE.kids.set(f.parent, []);
    TREE.kids.get(f.parent).push(f);
  }
}
function folderPath(f) {
  const parts = [];
  for (let p = f; p; p = p.parent != null ? TREE.byId.get(p.parent) : null) parts.unshift(p.name);
  return parts.join(' / ');
}

async function loadTree() {
  try { TREE.data = await api('/api/albums/tree'); } catch { return; }
  indexTree();
  if (treeFirstLoad && TREE.data.length) {
    for (const s of TREE.data) if (s.root) TREE.open.add(s.root);
    treeFirstLoad = false; saveOpen();
  }
  drawTree();
}

// Sidebar: albums that have photos. "Albums" sources show their folder tree; the others are a single entry.
function drawTree() {
  const box = $('#album-tree');
  const shown = (f) => f.total > 0 || !f.parent;
  $('#tree-group').hidden = !TREE.data.length;
  $('#tree-filter').hidden = [...TREE.byId.values()].filter(shown).length <= 12;
  const q = TREE.filter.trim().toLowerCase();
  const keyOf = keyForFolder();
  const link = (f, label) => `<a href="#/folder/${f.id}" data-folder="${f.id}" title="${esc(folderPath(f))}"><span>${label}</span>${keyOf.has(f.id) ? `<kbd title="Shortcut key">${keyOf.get(f.id)}</kbd>` : ''}<em>${f.total ? n(f.total) : ''}</em></a>`;
  let html = '';
  if (q) {
    html = [...TREE.byId.values()].filter((f) => shown(f) && f.name.toLowerCase().includes(q)).slice(0, 200)
      .map((f) => `<div class="tn" style="--d:0"><span class="caret"></span>${link(f, `${esc(f.name)}<small>${esc(folderPath(f))}</small>`)}</div>`).join('')
      || '<div class="tree-empty">No album matches</div>';
  } else {
    const walk = (f, depth) => {
      const kids = f.src.mode === 'albums' ? (TREE.kids.get(f.id) || []).filter(shown) : [];
      const open = TREE.open.has(f.id);
      const caret = kids.length
        ? `<button type="button" class="caret" data-toggle="${f.id}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(f.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>`
        : '<span class="caret"></span>';
      html += `<div class="tn" style="--d:${depth}">${caret}${link(f, esc(f.name))}</div>`;
      if (open) for (const k of kids) walk(k, depth + 1);
    };
    for (const s of TREE.data) if (s.root) walk(TREE.byId.get(s.root), 0);
  }
  box.innerHTML = html;
  markTree();
  drawKeybars();
}

// Highlight the open album, expanding its parents so it's visible.
function markTree() {
  const [, name, arg] = location.hash.split('/');
  const cur = name === 'folder' ? Number(arg) : null;
  if (cur && !TREE.filter.trim()) {
    let changed = false;
    for (let p = TREE.byId.get(TREE.byId.get(cur)?.parent); p; p = TREE.byId.get(p.parent)) {
      if (!TREE.open.has(p.id)) { TREE.open.add(p.id); changed = true; }
    }
    if (changed) { saveOpen(); drawTree(); return; }
  }
  document.querySelectorAll('#album-tree [data-folder]').forEach((a) => {
    const on = Number(a.dataset.folder) === cur;
    a.classList.toggle('on', on);
    if (on) a.scrollIntoView({ block: 'nearest' });
  });
}

const treeEl = $('#album-tree');
treeEl.addEventListener('click', (e) => {
  const t = e.target.closest('[data-toggle]'); if (!t) return;
  const id = Number(t.dataset.toggle);
  if (TREE.open.has(id)) TREE.open.delete(id); else TREE.open.add(id);
  saveOpen(); drawTree();
});
$('#tree-filter').addEventListener('input', (e) => { TREE.filter = e.target.value; drawTree(); });

// Drag photos onto an album in the sidebar. Dragging a selected photo drags the whole selection.
const DRAG_TYPE = 'application/x-media-ids';
document.addEventListener('dragstart', (e) => {
  const t = e.target.closest?.('#view .tile[data-id], #view .lrow[data-id]'); if (!t) return;
  const id = Number(t.dataset.id);
  const ids = SEL.ids.has(id) ? [...SEL.ids] : [id];
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
  e.dataTransfer.effectAllowed = 'move';
  if (ids.length > 1) {
    const g = document.createElement('div'); g.className = 'drag-ghost'; g.textContent = `${n(ids.length)} items`;
    document.body.appendChild(g); e.dataTransfer.setDragImage(g, 12, 12); setTimeout(() => g.remove());
  }
  document.body.classList.add('dragging');
});
document.addEventListener('dragend', () => {
  document.body.classList.remove('dragging');
  treeEl.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop'));
});
let hoverId = null, hoverTimer = null;
treeEl.addEventListener('dragover', (e) => {
  const a = e.target.closest('[data-folder]');
  if (!a || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  treeEl.querySelectorAll('.drop').forEach((x) => { if (x !== a) x.classList.remove('drop'); });
  a.classList.add('drop');
  const id = Number(a.dataset.folder);
  if (id !== hoverId) { // hovering a closed album for a moment opens it
    hoverId = id; clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => { if (TREE.kids.has(id) && !TREE.open.has(id)) { TREE.open.add(id); saveOpen(); drawTree(); } }, 700);
  }
});
treeEl.addEventListener('dragleave', (e) => {
  const a = e.target.closest('[data-folder]');
  if (a && !a.contains(e.relatedTarget)) a.classList.remove('drop');
});
treeEl.addEventListener('drop', (e) => {
  const a = e.target.closest('[data-folder]'); if (!a) return;
  e.preventDefault(); a.classList.remove('drop'); clearTimeout(hoverTimer); hoverId = null;
  let ids; try { ids = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)); } catch { return; }
  if (Array.isArray(ids) && ids.length) doMove(ids, Number(a.dataset.folder));
});

// Select mode: the "Select" button, or Ctrl/Cmd/Shift-click a photo.
function setSelect(on) {
  if (!on && !SEL.on) return;
  SEL.on = on; SEL.ids.clear();
  document.body.classList.toggle('selecting', on);
  document.querySelectorAll('.tile.sel').forEach((t) => t.classList.remove('sel'));
  document.querySelectorAll('[data-select]').forEach((b) => { b.textContent = on ? 'Done' : 'Select'; });
  drawSelBar();
}
function drawSelBar() {
  $('#selbar').hidden = !SEL.on;
  $('#sel-n').textContent = `${n(SEL.ids.size)} selected`;
  $('#sel-move').disabled = !SEL.ids.size;
}
view.addEventListener('click', (e) => {
  if (e.target.closest('[data-select]')) { setSelect(!SEL.on); return; }
  const t = e.target.closest(ITEM_SEL); if (!t) return;
  if (!SEL.on && !(e.ctrlKey || e.metaKey || e.shiftKey)) return;
  e.preventDefault(); e.stopPropagation();
  if (!SEL.on) setSelect(true);
  const id = Number(t.dataset.id);
  if (SEL.ids.has(id)) SEL.ids.delete(id); else SEL.ids.add(id);
  t.classList.toggle('sel', SEL.ids.has(id));
  drawSelBar();
}, true);
$('#sel-all').addEventListener('click', () => {
  view.querySelectorAll(ITEM_SEL).forEach((t) => { SEL.ids.add(Number(t.dataset.id)); t.classList.add('sel'); });
  drawSelBar();
});
$('#sel-cancel').addEventListener('click', () => setSelect(false));
$('#sel-move').addEventListener('click', () => { const ids = [...SEL.ids]; openPicker(ids, (fid) => doMove(ids, fid)); });

// "Move to album" picker: every folder of every source, including empty ones; you can also make a new album.
const PK = { ids: [], pick: null, onGo: null };
const pkEl = $('#picker');
// opts.title / opts.go relabel it, e.g. when choosing the album for a shortcut key.
function openPicker(ids, onGo, opts = {}) {
  Object.assign(PK, { ids, onGo, pick: opts.pick ?? null });
  $('#pk-title').textContent = opts.title || `Move ${ids.length === 1 ? '1 item' : `${n(ids.length)} items`} to album`;
  $('#pk-go').textContent = opts.go || 'Move here';
  $('#pk-q').value = ''; $('#pk-name').value = '';
  drawPicker(); pkEl.showModal(); $('#pk-q').focus();
  loadTree().then(drawPicker);
}
function drawPicker() {
  const q = $('#pk-q').value.trim().toLowerCase();
  const rows = [];
  if (q) { for (const f of TREE.byId.values()) if (folderPath(f).toLowerCase().includes(q)) rows.push([f, 0]); }
  else {
    const walk = (f, d) => { rows.push([f, d]); for (const k of TREE.kids.get(f.id) || []) walk(k, d + 1); };
    for (const s of TREE.data) if (s.root) walk(TREE.byId.get(s.root), 0);
  }
  const MAX = 400;
  $('#pk-list').innerHTML = rows.slice(0, MAX).map(([f, d]) => `<button type="button" class="pk-row${f.id === PK.pick ? ' on' : ''}${f.src.writable ? '' : ' ro'}" data-pk="${f.id}" style="--d:${d}" role="option" aria-selected="${f.id === PK.pick}">
      ${ICON.folder}<span>${esc(q ? folderPath(f) : f.name)}</span>${f.src.writable ? '' : ICON.lock}<em>${f.total ? n(f.total) : ''}</em></button>`).join('')
    + (rows.length > MAX ? `<div class="tree-empty">${n(rows.length - MAX)} more. Search to narrow it down.</div>` : '')
    + (rows.length ? '' : '<div class="tree-empty">No albums found</div>');
  updatePickerFoot();
}
function updatePickerFoot() {
  const f = TREE.byId.get(PK.pick), ok = !!(f && f.src.writable);
  $('#pk-go').disabled = !ok;
  $('#pk-create').disabled = !ok || !$('#pk-name').value.trim();
  $('#pk-hint').textContent = !f ? 'Pick an album.' : ok ? `To: ${folderPath(f)}` : `"${f.src.name}" is read-only. Turn on "Allow changes" for it in Sources.`;
  $('#pk-hint').classList.toggle('warn', !!f && !ok);
}
$('#pk-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pk]'); if (!b) return;
  PK.pick = Number(b.dataset.pk);
  $('#pk-list').querySelectorAll('.pk-row').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-selected', String(on)); });
  updatePickerFoot();
});
$('#pk-list').addEventListener('dblclick', (e) => { if (e.target.closest('[data-pk]') && !$('#pk-go').disabled) $('#pk-go').click(); });
$('#pk-q').addEventListener('input', drawPicker);
$('#pk-name').addEventListener('input', updatePickerFoot);
$('#pk-name').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('#pk-create').disabled) $('#pk-create').click(); });
$('#pk-create').addEventListener('click', async () => {
  try {
    const f = await api('/api/folders', { body: { parentId: PK.pick, name: $('#pk-name').value } });
    await loadTree();
    PK.pick = f.id; $('#pk-name').value = ''; $('#pk-q').value = '';
    drawPicker();
    $('#pk-list .pk-row.on')?.scrollIntoView({ block: 'nearest' });
    toast(`Created ${f.name}`);
  } catch (err) { toast(err.message, 5000); }
});
$('#pk-cancel').addEventListener('click', () => pkEl.close());
$('#pk-go').addEventListener('click', () => { const id = PK.pick; pkEl.close(); PK.onGo(id); });

let LAST_MOVE = null; // { moved: [{ id, from, name }], viewer: { item, index } | null } — for Z / undo

async function doMove(ids, folderId) {
  try {
    const r = await api('/api/media/move', { body: { ids, folderId } });
    const name = r.folder?.name || 'the album';
    if (r.moved.length) LAST_MOVE = { moved: r.moved, viewer: null };
    const undo = r.moved.length ? ' · Z to undo' : '';
    if (r.failed.length) toast(`${r.done.length ? `Moved ${n(r.done.length)} to ${name}. ` : ''}${n(r.failed.length)} couldn't be moved: ${r.failed[0].error}`, 7000);
    else toast(`Moved ${n(r.done.length)} to ${name}${undo}`);
    if (r.done.length) {
      setSelect(false); loadTree(); refreshStats();
      if (vEl.hidden && location.hash.startsWith('#/folder/')) route();
    }
    return r;
  } catch (e) { toast(e.message, 6000); return null; }
}

// Moves the last moved items back to where they were, with their original names when possible.
async function undoMove() {
  const L = LAST_MOVE;
  if (!L) return toast('Nothing to undo');
  LAST_MOVE = null;
  const groups = new Map();
  for (const m of L.moved) { if (!groups.has(m.from)) groups.set(m.from, []); groups.get(m.from).push(m); }
  let back = 0, err = null;
  for (const [from, list] of groups) {
    try {
      const r = await api('/api/media/move', { body: { ids: list.map((m) => m.id), folderId: from, names: Object.fromEntries(list.map((m) => [m.id, m.name])) } });
      back += r.done.length; if (r.failed.length) err = r.failed[0].error;
    } catch (e) { err = e.message; }
  }
  toast(err ? `Moved ${n(back)} back. ${err}` : `Undone: ${n(back)} moved back`, err ? 6000 : 3200);
  if (L.viewer && !vEl.hidden) { V.list.splice(L.viewer.index, 0, L.viewer.item); V.i = L.viewer.index; showItem(); }
  loadTree(); refreshStats();
  if (vEl.hidden && location.hash.startsWith('#/folder/')) route();
}

// ---------- Move shortcuts: number keys 1–9, each set to an album (saved in this browser) ----------
const KEY_LIST = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
let KEYS = {};
try { KEYS = JSON.parse(localStorage.getItem('moveKeys')) || {}; } catch { /* none */ }
function keyForFolder() { const m = new Map(); for (const [k, id] of Object.entries(KEYS)) m.set(id, k); return m; }
function setKey(k, folderId) {
  for (const [kk, id] of Object.entries(KEYS)) if (id === folderId) delete KEYS[kk]; // one key per album
  if (folderId) KEYS[k] = folderId; else delete KEYS[k];
  localStorage.setItem('moveKeys', JSON.stringify(KEYS));
  drawTree(); drawKeybars(); if ($('#keys-dlg').open) drawKeysDialog();
}
const keyName = (k) => { const f = TREE.byId.get(KEYS[k]); return f ? f.name : null; };

// Small clickable chips (also work on touch screens) in the viewer and the selection bar.
function drawKeybars() {
  const set = KEY_LIST.filter((k) => KEYS[k]);
  const html = set.map((k) => `<button type="button" data-key="${k}" title="Move to ${esc(keyName(k) || 'missing album')}"><kbd>${k}</kbd>${esc(keyName(k) || '(missing)')}</button>`).join('')
    + `<button type="button" data-keys-edit title="Set up move shortcuts">${set.length ? 'Edit' : '⌨ Set up move shortcuts'}</button>`;
  $('#v-keys').innerHTML = html; $('#sel-keys').innerHTML = html;
}
function drawKeysDialog() {
  $('#keys-list').innerHTML = KEY_LIST.map((k) => {
    const f = TREE.byId.get(KEYS[k]);
    return `<div class="key-row"><kbd>${k}</kbd>
      <span class="${f ? '' : 'sub'}" style="margin:0">${f ? esc(folderPath(f)) : KEYS[k] ? 'Album no longer exists' : 'Not set'}</span>
      <button type="button" class="btn small" data-kset="${k}">${KEYS[k] ? 'Change' : 'Choose…'}</button>
      ${KEYS[k] ? `<button type="button" class="btn small" data-kclear="${k}" aria-label="Clear key ${k}">Clear</button>` : ''}</div>`;
  }).join('');
}
function openKeysDialog() { drawKeysDialog(); $('#keys-dlg').showModal(); loadTree().then(drawKeysDialog); }
$('#keys-list').addEventListener('click', (e) => {
  const s = e.target.closest('[data-kset]');
  if (s) {
    const k = s.dataset.kset;
    return openPicker([], (fid) => setKey(k, fid), { title: `Album for key ${k}`, go: 'Use this album', pick: KEYS[k] });
  }
  const c = e.target.closest('[data-kclear]');
  if (c) setKey(c.dataset.kclear, null);
});
$('#keys-close').addEventListener('click', () => $('#keys-dlg').close());
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-keys-edit]')) return openKeysDialog();
  const k = e.target.closest('[data-key]')?.dataset.key;
  if (k) moveByKey(k);
});

// In the viewer: moves the photo on screen and goes on to the next one. Otherwise: moves the selection.
async function moveByKey(k) {
  const fid = KEYS[k];
  if (!fid || !TREE.byId.has(fid)) return toast(`Key ${k} isn't set to an album yet.`, 4000), openKeysDialog();
  if (!vEl.hidden) {
    const it = V.list[V.i];
    const r = await doMove([it.id], fid);
    if (!r || !r.moved.length || V.list[V.i] !== it) return;
    if (location.hash.startsWith('#/folder/')) { // it left this album: take it out of the list
      V.moved = true;
      LAST_MOVE.viewer = { item: it, index: V.i };
      V.list.splice(V.i, 1);
      if (!V.list.length) return closeViewer();
      V.i = Math.min(V.i, V.list.length - 1); showItem();
    } else if (V.i < V.list.length - 1) step(1); else showItem();
    return;
  }
  if (!SEL.ids.size) return toast('Select photos first, or open one in the viewer.');
  doMove([...SEL.ids], fid);
}

// ---------- Router ----------
let cleanup = null;
async function route() {
  if (cleanup) { cleanup(); cleanup = null; }
  sortAbort?.abort();
  setSelect(false);
  const [, name = 'library', arg] = location.hash.split('/');
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === name || (name === 'folder' && a.dataset.nav === 'albums')));
  markTree();
  view.innerHTML = '';
  try {
    if (name === 'library' || name === 'favorites' || name === 'videos') await renderTimeline(name);
    else if (name === 'albums') await renderAlbums();
    else if (name === 'folder') await renderFolder(Number(arg));
    else if (name === 'duplicates') await renderDuplicates(arg === 'similar' ? 'similar' : 'exact');
    else if (name === 'trash') await renderTrash();
    else if (name === 'sources') await renderSources();
    else location.hash = '#/library';
  } catch (e) { view.innerHTML = `<div class="empty"><h2>Something went wrong</h2><p>${esc(e.message)}</p></div>`; }
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

// ---------- Timeline ----------
const TITLES = { library: 'Library', favorites: 'Favorites', videos: 'Videos' };
async function renderTimeline(filter) {
  const filterParam = filter === 'library' ? 'all' : filter;
  const st = window.lastStats || {};
  const groupBy = localStorage.getItem('groupBy') || 'day';
  view.innerHTML = `
    <div class="head">
      <div><h1>${TITLES[filter]}</h1><div class="sub" id="tl-sub">${filter === 'library' ? `${n(st.photos)} photo${st.photos === 1 ? '' : 's'} · ${n(st.videos)} video${st.videos === 1 ? '' : 's'}` : ''}</div></div>
      <div class="row">
        <button type="button" class="btn" data-select>Select</button>
        <div class="seg" role="group" aria-label="Group by">
          ${['day', 'month', 'none'].map((g) => `<button type="button" data-g="${g}" aria-pressed="${g === groupBy}">${{ day: 'Days', month: 'Months', none: 'All' }[g]}</button>`).join('')}
        </div>
        <label class="row" title="Thumbnail size"><span class="sub" style="margin:0">Size</span>
          <input type="range" id="zoom" min="80" max="260" step="10" value="${localStorage.getItem('tile') || 150}" aria-label="Thumbnail size"></label>
      </div>
    </div>
    <div class="timeline-wrap"><div class="timeline" id="tl"></div><nav class="scrubber" id="scrub" aria-label="Jump to date"></nav></div>`;
  const tl = $('#tl');
  let items = [], cursor = null, loading = false, done = false, lastKey = null, gridEl = null;
  const keyOf = (t) => (groupBy === 'day' ? t.slice(0, 10) : groupBy === 'month' ? t.slice(0, 7) : 'all');

  async function load() {
    if (loading || done) return;
    loading = true;
    const d = await api(`/api/timeline?filter=${filterParam}&limit=300${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    cursor = d.next; done = !d.next;
    let html = '';
    const flush = () => { if (html) { gridEl.insertAdjacentHTML('beforeend', html); html = ''; } };
    for (const it of d.items) {
      const k = keyOf(it.taken);
      if (k !== lastKey) {
        flush();
        lastKey = k;
        const sec = document.createElement('section');
        sec.className = 'group';
        if (groupBy !== 'none') {
          const folders = [...new Set(d.items.filter((x) => keyOf(x.taken) === k).map((x) => x.folder))].slice(0, 3);
          const chips = folders.map((fid) => { const x = d.items.find((y) => y.folder === fid); return `<a class="chip" href="#/folder/${fid}">${esc(x.folderName)}</a>`; }).join('');
          sec.innerHTML = `<div class="group-head"><h2>${groupBy === 'day' ? fmtDay(k) : fmtMonth(k)}</h2>${chips}</div>`;
        }
        gridEl = document.createElement('div'); gridEl.className = 'grid';
        sec.appendChild(gridEl); tl.appendChild(sec);
      }
      html += tileHtml(it, items.length);
      items.push(it);
    }
    flush();
    if (!items.length) {
      tl.innerHTML = filter === 'library' && !st.sources
        ? `<div class="empty"><h2>No photos yet</h2><p>Add a folder from your NAS as a source to get started.</p><a class="btn primary" href="#/sources">Add a source</a></div>`
        : `<div class="empty"><h2>Nothing here yet</h2><p>${filter === 'favorites' ? 'Tap the heart in the viewer to add favorites.' : 'Items appear here after a scan.'}</p></div>`;
    }
    loading = false;
  }
  function reset(fromCursor) { items = []; cursor = fromCursor || null; done = false; lastKey = null; tl.innerHTML = ''; return load(); }

  tl.addEventListener('click', (e) => { const t = e.target.closest('.tile'); if (t) openViewer(items, Number(t.dataset.i)); });
  view.querySelectorAll('[data-g]').forEach((b) => b.addEventListener('click', () => { localStorage.setItem('groupBy', b.dataset.g); route(); }));
  $('#zoom').addEventListener('input', (e) => { document.documentElement.style.setProperty('--tile', `${e.target.value}px`); localStorage.setItem('tile', e.target.value); });

  const sentinel = document.createElement('div'); sentinel.className = 'sentinel';
  view.appendChild(sentinel);
  const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) load().catch((e) => toast(e.message)); }, { rootMargin: '1200px' });
  io.observe(sentinel);
  cleanup = () => io.disconnect();
  await load();

  const months = await api(`/api/timeline/months?filter=${filterParam}`);
  let year = null, s = '';
  for (const m of months) {
    const y = m.month.slice(0, 4);
    if (y !== year) { year = y; s += `<button type="button" class="yr" data-m="${y}-12">${y}</button>`; }
    s += `<button type="button" data-m="${m.month}" title="${n(m.n)} items">${toDate(m.month).toLocaleDateString(undefined, { month: 'short' })}</button>`;
  }
  $('#scrub').innerHTML = months.length > 1 ? s : '';
  $('#scrub').addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]'); if (!b) return;
    reset(`${b.dataset.m}-31T23:59:59|999999999`).then(() => window.scrollTo(0, 0));
  });
}

// ---------- Albums ----------
const coverImg = (id) => (id ? `<img loading="lazy" src="/files/thumb/${id}/s" alt="">` : '');
function albumCard(f) {
  return `<a class="card" href="#/folder/${f.id}"><div class="cover">${coverImg(f.cover)}</div>
    <div><b>${esc(f.name)}</b><small>${n(f.total)} items${f.from ? ` · ${range(f.from, f.to)}` : ''}</small></div></a>`;
}
// ---- Sorting and grid/list view, shared by the Albums page and the inside of an album. Choices are remembered. ----
function prefs(prefix, defKey, defDir) {
  return {
    view: localStorage.getItem(`${prefix}View`) || 'grid',
    key: localStorage.getItem(`${prefix}Sort`) || defKey,
    dir: localStorage.getItem(`${prefix}Dir`) || defDir,
    save() { for (const [k, v] of [['View', this.view], ['Sort', this.key], ['Dir', this.dir]]) localStorage.setItem(prefix + k, v); },
  };
}
// Missing values (no date, unknown size) always go last.
function sortList(list, get, dir) {
  return list.slice().sort((x, y) => {
    const a = get(x), b = get(y);
    if (a == null || b == null || a === '' || b === '') return (a == null || a === '') - (b == null || b === '');
    const c = typeof a === 'string' ? a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) : a - b;
    return dir === 'desc' ? -c : c;
  });
}
// Labels for the direction button, per sort key: [ascending, descending].
const DIR_LABEL = { date: ['Oldest first', 'Newest first'], name: ['A → Z', 'Z → A'], size: ['Smallest first', 'Largest first'],
  type: ['A → Z', 'Z → A'], res: ['Smallest first', 'Largest first'], count: ['Fewest first', 'Most first'] };
function sortControls(P, keys) {
  return `<div class="seg" role="group" aria-label="View">
      <button type="button" data-view="grid" aria-pressed="${P.view === 'grid'}" title="Grid">${ICON.grid}</button>
      <button type="button" data-view="list" aria-pressed="${P.view === 'list'}" title="List">${ICON.list}</button></div>
    <select data-sortkey aria-label="Sort by">${keys.map(([k, l]) => `<option value="${k}" ${k === P.key ? 'selected' : ''}>Sort: ${l}</option>`).join('')}</select>
    <button type="button" class="btn" data-sortdir title="Change direction">${P.dir === 'asc' ? ICON.up : ICON.down}${DIR_LABEL[P.key][P.dir === 'asc' ? 0 : 1]}</button>`;
}
// Wires the controls; redraw() repaints the list without reloading. Each call replaces the previous page's handlers.
let sortAbort = null;
function bindSortControls(root, P, redraw) {
  sortAbort?.abort(); sortAbort = new AbortController();
  const signal = sortAbort.signal;
  root.addEventListener('click', (e) => {
    const v = e.target.closest('[data-view]');
    if (v) { P.view = v.dataset.view; P.save(); return redraw(); }
    if (e.target.closest('[data-sortdir]')) { P.dir = P.dir === 'asc' ? 'desc' : 'asc'; P.save(); return redraw(); }
    const col = e.target.closest('[data-col]');
    if (col) {
      if (P.key === col.dataset.col) P.dir = P.dir === 'asc' ? 'desc' : 'asc';
      else { P.key = col.dataset.col; P.dir = ['date', 'size', 'res', 'count'].includes(P.key) ? 'desc' : 'asc'; }
      P.save(); redraw();
    }
  }, { signal });
  root.addEventListener('change', (e) => {
    if (!e.target.matches('[data-sortkey]')) return;
    P.key = e.target.value; P.save(); redraw();
  }, { signal });
}
function listHead(cols, P) {
  return `<div class="lhead">${cols.map(([l, k]) => (k
    ? `<button type="button" data-col="${k}" class="${k === P.key ? 'on' : ''}" aria-sort="${k === P.key ? (P.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">${l}${k === P.key ? (P.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button>`
    : `<span>${l}</span>`)).join('')}</div>`;
}

const ALBUM_SORTS = [['date', 'Date'], ['name', 'Name'], ['count', 'Items']];
const albumGet = { date: (f) => f.to || f.from, name: (f) => f.name, count: (f) => f.total };
function albumRow(f) {
  return `<a class="lrow alrow" href="#/folder/${f.id}"><span class="lthumb">${coverImg(f.cover)}</span>
    <span class="lname">${esc(f.name)}</span><span class="num">${n(f.total)}</span><span>${esc(range(f.from, f.to))}</span></a>`;
}

async function renderAlbums() {
  const sources = await api('/api/albums');
  const MODE = { albums: 'Folders as albums', dates: 'Timeline only', flat: 'One album' };
  const P = prefs('albums', 'date', 'desc');
  view.innerHTML = `<div class="head"><div><h1>Albums</h1><div class="sub">Every folder is an album. Subfolders become nested albums.</div></div>
    <div class="row" id="al-ctl"></div></div>
    ${sources.length ? '' : '<div class="empty"><h2>No sources yet</h2><a class="btn primary" href="#/sources">Add a source</a></div>'}
    ${sources.map((s, i) => `
      <section class="section">
        <div class="section-head">${ICON.folder}<h2>${esc(s.name)}</h2><span class="pill">${MODE[s.mode]}</span>
          ${s.root ? `<span class="sub" style="margin:0">${n(s.root.total)} items</span>` : ''}
          ${s.root ? `<a class="chip" href="#/folder/${s.root.id}">Open</a>` : ''}</div>
        <div data-src="${i}"></div>
      </section>`).join('')}`;
  const draw = () => {
    $('#al-ctl').innerHTML = `${sortControls(P, ALBUM_SORTS)}<a class="btn" href="#/sources">Manage sources</a>`;
    sources.forEach((s, i) => {
      const list = s.mode === 'albums'
        ? (s.albums.length ? s.albums : s.root && s.root.direct ? [{ ...s.root, name: s.name }] : [])
        : s.root ? [{ ...s.root, name: s.name }] : [];
      const sorted = sortList(list, albumGet[P.key], P.dir);
      view.querySelector(`[data-src="${i}"]`).innerHTML = !sorted.length ? '<div class="sub">No folders with photos yet.</div>'
        : P.view === 'list'
          ? `<div class="list albums-list">${listHead([['', null], ['Name', 'name'], ['Items', 'count'], ['Dates', 'date']], P)}${sorted.map(albumRow).join('')}</div>`
          : `<div class="cards">${sorted.map(albumCard).join('')}</div>`;
    });
  };
  bindSortControls(view, P, draw);
  draw();
}

const PHOTO_SORTS = [['date', 'Date taken'], ['name', 'Name'], ['size', 'File size'], ['type', 'Type'], ['res', 'Resolution']];
const photoGet = { date: (it) => it.taken, name: (it) => it.name, size: (it) => it.size,
  type: (it) => `${it.ext}\u0000${it.name}`, res: (it) => (it.w && it.h ? it.w * it.h : null) };
function rowHtml(it, i) {
  return `<button type="button" class="lrow${SEL.ids.has(it.id) ? ' sel' : ''}" data-i="${i}" data-id="${it.id}" draggable="true" aria-label="${esc(it.name)}">
    <span class="lthumb">${it.thumb ? `<img loading="lazy" decoding="async" draggable="false" src="/files/thumb/${it.id}/s" alt="">` : ''}${it.type === 'video' ? `<i>${ICON.play}</i>` : ''}</span>
    <span class="lname">${esc(it.name)}${it.fav ? ICON.heart : ''}</span>
    <span>${esc(fmtFull(it.taken))}</span>
    <span>${esc(it.ext.toUpperCase())}${it.dur ? ` · ${dur(it.dur)}` : ''}</span>
    <span>${it.w ? `${it.w} × ${it.h}` : ''}</span>
    <span class="num">${it.size != null ? bytes(it.size) : ''}</span></button>`;
}

async function renderFolder(id, opts = {}) {
  if (localStorage.getItem('albumSort') === 'newest') { localStorage.setItem('photosDir', 'desc'); } // old setting
  localStorage.removeItem('albumSort');
  const P = prefs('photos', 'date', 'asc');
  const d = await api(`/api/folders/${id}?sort=date${opts.recursive ? '&recursive=1' : ''}`);
  const f = d.folder;
  view.innerHTML = `
    <nav class="crumbs" aria-label="Breadcrumb"><a href="#/albums">Albums</a>${d.crumbs.map((c, i) => `<span aria-hidden="true">›</span>${i === d.crumbs.length - 1 ? `<span>${esc(c.name)}</span>` : `<a href="#/folder/${c.id}">${esc(c.name)}</a>`}`).join('')}</nav>
    <div class="album-head">
      <div class="row" style="gap:16px;align-items:center">
        <div class="cv">${coverImg(f.cover)}</div>
        <div><h1>${esc(f.name)}</h1>
          <div class="sub">${n(f.total)} items${f.from ? ` · ${range(f.from, f.to)}` : ''}</div>
          <div class="row" style="margin-top:6px"><span class="mono">${esc(f.path)}</span>
            ${d.source.writable ? '<span class="pill warn">Changes allowed</span>' : `<span class="pill ok">${ICON.lock} Read-only</span>`}</div></div>
      </div>
      <div class="row">
        ${d.items.length ? '<span class="row" id="f-ctl"></span>' : ''}
        ${d.subfolders.length ? `<label class="check btn"><input type="checkbox" id="rec" ${f.recursive ? 'checked' : ''}> Include subfolders</label>` : ''}
        ${d.items.length ? '<button type="button" class="btn" data-select>Select</button>' : ''}
        <button type="button" class="btn primary" id="slideshow" ${d.items.length ? '' : 'disabled'}>${ICON.play.replace('aria-hidden', 'style="fill:#141416;stroke:none" aria-hidden')} View</button>
      </div>
    </div>
    ${d.subfolders.length && !f.recursive ? `<div class="label">${d.subfolders.length} subfolder${d.subfolders.length > 1 ? 's' : ''}</div>
      <div class="subs">${d.subfolders.map((s) => `<a class="subcard" href="#/folder/${s.id}"><div class="cv">${coverImg(s.cover)}</div>
        <div style="min-width:0"><b>${esc(s.name)}</b><div class="sub" style="margin:2px 0 0">${n(s.total)} items</div></div></a>`).join('')}</div>` : ''}
    ${d.items.length ? `<div class="label">${f.recursive ? 'Everything inside' : 'In this folder'} · ${n(d.items.length)}</div><div id="fitems"></div>`
      : d.subfolders.length ? '' : '<div class="empty"><h2>This folder is empty</h2></div>'}`;
  let items = d.items;
  const draw = () => {
    if (!d.items.length) return;
    items = sortList(d.items, photoGet[P.key], P.dir);
    $('#f-ctl').innerHTML = sortControls(P, PHOTO_SORTS);
    $('#fitems').innerHTML = P.view === 'list'
      ? `<div class="list photos-list">${listHead([['', null], ['Name', 'name'], ['Date taken', 'date'], ['Type', 'type'], ['Resolution', 'res'], ['Size', 'size']], P)}${items.map(rowHtml).join('')}</div>`
      : `<div class="grid">${items.map(tileHtml).join('')}</div>`;
  };
  if (d.items.length) bindSortControls(view, P, draw);
  draw();
  $('#fitems')?.addEventListener('click', (e) => { const t = e.target.closest('[data-i]'); if (t) openViewer(items, Number(t.dataset.i)); });
  $('#rec')?.addEventListener('change', (e) => renderFolder(id, { recursive: e.target.checked }));
  $('#slideshow').addEventListener('click', () => openViewer(items, 0));
}

// ---------- Duplicates ----------
async function renderDuplicates(kind) {
  const d = await api(`/api/duplicates?kind=${kind}`);
  if (d.scanning) { view.innerHTML = '<div class="empty"><h2>Scanning…</h2><p>Duplicates will show when the scan finishes.</p></div>'; return; }
  const s = d.summary;
  view.innerHTML = `
    <div class="head"><div><h1>Duplicates</h1><div class="sub">Removed files go to the trash folder inside their source, so you can restore them.</div></div>
      ${kind === 'exact' && d.total ? '<button type="button" class="btn primary" id="auto">Apply rules to all exact copies</button>' : ''}</div>
    <div class="stats">
      <a class="stat" href="#/duplicates"><span class="sub">Exact copies</span><b>${n(s.exact.files)}</b><span class="sub">${n(s.exact.groups)} groups · ${bytes(s.exact.bytes)} to free</span></a>
      <a class="stat" href="#/duplicates/similar"><span class="sub">Similar (resized, re-exported, edited)</span><b>${n(s.similar.files)}</b><span class="sub">${n(s.similar.groups)} groups · ${bytes(s.similar.bytes)}</span></a>
    </div>
    <div class="row" style="margin-bottom:16px"><div class="seg" role="group" aria-label="Kind">
      <button type="button" data-k="exact" aria-pressed="${kind === 'exact'}">Exact copies</button>
      <button type="button" data-k="similar" aria-pressed="${kind === 'similar'}">Similar</button></div>
      <span class="sub" style="margin:0">Keeper rule: highest resolution, original format, protected source, source priority, oldest file.</span></div>
    <div id="groups"></div>`;
  view.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.k === 'similar' ? '#/duplicates/similar' : '#/duplicates'; }));
  const box = $('#groups');
  if (!d.groups.length) { box.innerHTML = `<div class="empty"><h2>No ${kind === 'exact' ? 'exact copies' : 'similar items'} found</h2><p>Nice and tidy.</p></div>`; }
  for (const g of d.groups) {
    // Default marks: keeper keeps, others removed (read-only ones can't be removed).
    for (const it of g.items) it.mark = it.keep ? 'keep' : it.writable ? 'remove' : 'locked';
    const el = document.createElement('div'); el.className = 'dgroup';
    const draw = () => {
      const rm = g.items.filter((i) => i.mark === 'remove');
      el.innerHTML = `<div class="dgroup-head"><div class="sub" style="margin:0">${g.items.length} files · ${esc(fmtFull(g.items[0].taken))}</div>
        <div class="row"><button type="button" class="btn small" data-a="dismiss">Not duplicates</button>
        <button type="button" class="btn small primary" data-a="resolve" ${rm.length ? '' : 'disabled'}>Move ${rm.length} to trash</button></div></div>
        <div class="ditems">${g.items.map((it, i) => `<div class="ditem ${it.mark === 'keep' ? 'keep' : it.mark === 'remove' ? 'remove' : ''}">
          ${tileHtml({ ...it, thumb: true }, i)}
          <div class="meta"><span class="mark ${it.mark[0]}">${it.mark === 'keep' ? (it.keep ? 'Keep · suggested' : 'Keep') : it.mark === 'remove' ? 'Remove' : 'Read-only · stays'}</span>
            <b>${esc(it.name)}</b><span>${esc(it.source)} / ${esc(it.path)}</span>
            <span>${it.w ? `${it.w}×${it.h} · ` : ''}${bytes(it.size)} · ${esc(it.ext.toUpperCase())}${it.dur ? ` · ${dur(it.dur)}` : ''}</span></div>
          ${it.writable ? `<button type="button" class="btn small toggle" data-t="${i}">${it.mark === 'remove' ? 'Keep this' : 'Remove this'}</button>` : ''}
        </div>`).join('')}</div>`;
    };
    el.addEventListener('click', async (e) => {
      const tile = e.target.closest('.tile');
      if (tile) return openViewer(g.items.map((i) => ({ ...i, thumb: true })), Number(tile.dataset.i));
      const t = e.target.closest('[data-t]');
      if (t) { const it = g.items[Number(t.dataset.t)]; it.mark = it.mark === 'remove' ? 'keep' : 'remove'; return draw(); }
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'dismiss') { await api('/api/duplicates/dismiss', { body: { ids: g.items.map((i) => i.id) } }); el.remove(); refreshStats(); toast('Marked as not duplicates'); }
      if (a === 'resolve') {
        if (!g.items.some((i) => i.mark !== 'remove')) return toast('Keep at least one file');
        const r = await api('/api/duplicates/resolve', { body: { remove: g.items.filter((i) => i.mark === 'remove').map((i) => i.id) } });
        if (r.failed.length) toast(r.failed[0].error, 5000); else { el.remove(); toast(`Moved ${r.done.length} to trash`); }
        refreshStats();
      }
    });
    draw(); box.appendChild(el);
  }
  if (d.total > d.groups.length) box.insertAdjacentHTML('beforeend', `<div class="sub">Showing the ${d.groups.length} biggest of ${n(d.total)} groups. Resolve these to see more.</div>`);
  $('#auto')?.addEventListener('click', async () => {
    if (!confirm(`Move ${n(s.exact.files)} exact copies to trash using the keeper rules?\nOnly sources with "Allow changes" are touched. You can restore from Trash.`)) return;
    const r = await api('/api/duplicates/auto', { body: {} });
    toast(`Moved ${n(r.done.length)} to trash${r.skippedReadOnly ? ` · ${n(r.skippedReadOnly)} skipped (read-only)` : ''}${r.failed.length ? ` · ${r.failed.length} failed` : ''}`, 6000);
    refreshStats(); route();
  });
}

// ---------- Trash ----------
async function renderTrash() {
  const items = await api('/api/trash');
  const total = items.reduce((s, i) => s + i.size, 0);
  view.innerHTML = `<div class="head"><div><h1>Trash</h1><div class="sub">${n(items.length)} items · ${bytes(total)}. Files sit in a .gallery-trash folder inside their source until you delete them.</div></div>
    <div class="row">${items.length ? '<button type="button" class="btn" id="restore-all">Restore all</button><button type="button" class="btn danger" id="empty">Delete all permanently</button>' : ''}</div></div>
    ${items.length ? `<div class="ditems" id="tgrid">${items.map((it, i) => `<div class="ditem" data-id="${it.id}">${tileHtml(it, i)}
      <div class="meta"><b>${esc(it.name)}</b><span class="mono">${esc(it.from)}</span><span>${bytes(it.size)} · removed ${esc(fmtFull(it.trashedAt.replace(' ', 'T') + 'Z'))}</span></div>
      <div class="row" style="padding:0 10px 10px"><button type="button" class="btn small" data-r="${it.id}">Restore</button><button type="button" class="btn small danger" data-x="${it.id}">Delete</button></div></div>`).join('')}</div>`
      : '<div class="empty"><h2>Trash is empty</h2></div>'}`;
  const act = async (url, ids, msg) => {
    const r = await api(url, { body: { ids } });
    toast(r.failed.length ? r.failed[0].error : msg(r.done.length), 5000); refreshStats(); renderTrash();
  };
  $('#tgrid')?.addEventListener('click', (e) => {
    const t = e.target.closest('.tile'); if (t) return openViewer(items, Number(t.dataset.i));
    const r = e.target.closest('[data-r]'); if (r) return act('/api/trash/restore', [Number(r.dataset.r)], () => 'Restored');
    const x = e.target.closest('[data-x]');
    if (x && confirm('Delete this file permanently? This cannot be undone.')) act('/api/trash/delete', [Number(x.dataset.x)], () => 'Deleted');
  });
  $('#restore-all')?.addEventListener('click', () => act('/api/trash/restore', items.map((i) => i.id), (k) => `Restored ${k}`));
  $('#empty')?.addEventListener('click', () => {
    if (confirm(`Permanently delete ${items.length} files (${bytes(total)})? This cannot be undone.`)) act('/api/trash/delete', items.map((i) => i.id), (k) => `Deleted ${k}`);
  });
}

// ---------- Sources ----------
async function renderSources() {
  const [sources, scan] = await Promise.all([api('/api/sources'), api('/api/scan')]);
  view.innerHTML = `<div class="head"><div><h1>Sources</h1><div class="sub">Folders on your NAS that the library reads. Each one is mounted into the container under /sources.</div></div>
    <button type="button" class="btn primary" id="add">Add source</button></div>
    <div id="addbox"></div>
    ${sources.map((s) => `<div class="src" data-id="${s.id}">
      <div class="src-top"><div class="row"><input type="text" data-f="name" value="${esc(s.name)}" aria-label="Source name">
        <span class="mono">${esc(s.path)}</span></div>
        <div class="row"><span class="sub" style="margin:0">${n(s.items)} items · ${bytes(s.bytes)} · ${s.last_scan ? `scanned ${esc(fmtFull(s.last_scan.replace(' ', 'T') + 'Z'))}` : 'not scanned yet'}</span>
          <button type="button" class="btn small" data-a="scan">Rescan</button><button type="button" class="btn small danger" data-a="remove">Remove</button></div></div>
      <div class="fields">
        <label class="field">Folders become
          <select data-f="folder_mode">${[['albums', 'Albums (one per folder)'], ['dates', 'Timeline only (date folders)'], ['flat', 'One album for everything']].map(([v, l]) => `<option value="${v}" ${s.folder_mode === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <span class="hint">Use "Timeline only" for phone backups sorted into 2024/11 style folders.</span></label>
        <div class="field">Library<label class="check"><input type="checkbox" data-f="in_timeline" ${s.in_timeline ? 'checked' : ''}> Show in the main timeline</label>
          <span class="hint">Turn off for archives you only want as albums.</span></div>
        <div class="field">Changes<label class="check"><input type="checkbox" data-f="writable" ${s.writable ? 'checked' : ''}> Allow changes (move between albums, trash duplicates)</label>
          <span class="hint">Needs a writable mount (no :ro). Off = protected.</span></div>
        <label class="field">Priority<input type="number" data-f="priority" value="${s.priority}" style="width:90px">
          <span class="hint">Higher wins when picking which copy to keep.</span></label>
      </div></div>`).join('') || '<div class="empty"><h2>No sources yet</h2><p>Add the folders you want in your library.</p></div>'}
    ${scan.errors.length ? `<div class="label">Last scan: ${scan.errors.length} problem${scan.errors.length > 1 ? 's' : ''}</div><div class="errors">${scan.errors.map((e) => `<div><span class="mono">${esc(e.file)}</span> — ${esc(e.error)}</div>`).join('')}</div>` : ''}`;

  view.querySelectorAll('.src').forEach((el) => {
    const id = el.dataset.id;
    el.addEventListener('change', async (e) => {
      const f = e.target.dataset.f; if (!f) return;
      const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      try { await api(`/api/sources/${id}`, { method: 'PATCH', body: { [f]: v } }); toast('Saved'); loadTree(); } catch (err) { toast(err.message); }
    });
    el.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'scan') { await api('/api/scan', { body: { sourceId: Number(id) } }); toast('Scan started'); pollSoon(); }
      if (a === 'remove' && confirm('Remove this source from the library?\nYour files are not touched; only the index and thumbnails are removed.')) {
        await api(`/api/sources/${id}`, { method: 'DELETE' }); refreshStats(); loadTree(); renderSources();
      }
    });
  });
  $('#add').addEventListener('click', () => showAdd());
}

async function showAdd(dir) {
  const box = $('#addbox');
  let b;
  try { b = await api(`/api/browse${dir ? `?path=${encodeURIComponent(dir)}` : ''}`); } catch (e) { box.innerHTML = `<div class="src"><div class="sub">${esc(e.message)}</div></div>`; return; }
  box.innerHTML = `<div class="src"><b>Pick a folder</b>
    <div class="row"><span class="mono">${esc(b.path)}</span></div>
    <div class="browser">${b.parent ? `<button type="button" data-p="${esc(b.parent)}">${ICON.up} Up</button>` : ''}
      ${b.dirs.map((d) => `<button type="button" data-p="${esc(d.path)}">${ICON.folder}${esc(d.name)}</button>`).join('') || '<div class="sub" style="padding:12px">No subfolders</div>'}</div>
    <div class="fields">
      <label class="field">Name<input type="text" id="new-name" value="${esc(b.path === b.root ? '' : b.path.split(/[\\/]/).pop())}"></label>
      <label class="field">Folders become<select id="new-mode"><option value="albums">Albums (one per folder)</option><option value="dates">Timeline only (date folders)</option><option value="flat">One album for everything</option></select></label>
      <div class="field">&nbsp;<label class="check"><input type="checkbox" id="new-w"> Allow changes (move between albums, trash duplicates)</label></div>
    </div>
    <div class="row"><button type="button" class="btn primary" id="new-save" ${b.path === b.root ? 'disabled' : ''}>Add this folder</button><button type="button" class="btn" id="new-cancel">Cancel</button>
      ${b.path === b.root ? `<span class="sub" style="margin:0">Open a folder inside ${esc(b.root)} first.</span>` : ''}</div></div>`;
  box.querySelectorAll('[data-p]').forEach((x) => x.addEventListener('click', () => showAdd(x.dataset.p)));
  $('#new-cancel').addEventListener('click', () => { box.innerHTML = ''; });
  $('#new-save').addEventListener('click', async () => {
    try {
      await api('/api/sources', { body: { path: b.path, name: $('#new-name').value, folder_mode: $('#new-mode').value, writable: $('#new-w').checked } });
      toast('Source added. Scanning…'); refreshStats(); pollSoon(); renderSources();
    } catch (e) { toast(e.message, 5000); }
  });
}

// ---------- Viewer ----------
const V = { list: [], i: 0, info: localStorage.getItem('vinfo') === '1', detail: null };
const vEl = $('#viewer');
function openViewer(list, i) { V.list = list; V.i = i; V.moved = false; vEl.hidden = false; document.body.style.overflow = 'hidden'; showItem(); }
function closeViewer() {
  vEl.hidden = true; document.body.style.overflow = ''; $('#v-media').innerHTML = '';
  if (V.moved && location.hash.startsWith('#/folder/')) route();
}
async function showItem() {
  const it = V.list[V.i]; if (!it) return closeViewer();
  $('#v-name').textContent = it.name;
  $('#v-sub').textContent = `${fmtFull(it.taken)} · ${V.i + 1} of ${V.list.length}`;
  const m = $('#v-media');
  if (it.type === 'video') {
    m.innerHTML = `<video controls autoplay playsinline preload="metadata" poster="/files/thumb/${it.id}/l" src="/files/original/${it.id}"></video>`;
    m.querySelector('video').addEventListener('error', () => toast('This browser can’t play this video format. Use Download.', 5000), { once: true });
  } else {
    m.innerHTML = `<img src="/files/thumb/${it.id}/l" alt="${esc(it.name)}">`;
  }
  vEl.querySelector('[data-v="fav"]').setAttribute('aria-pressed', String(!!it.fav));
  vEl.querySelector('[data-v="info"]').setAttribute('aria-pressed', String(V.info));
  vEl.querySelector('[data-v="download"]').href = `/files/original/${it.id}?download=1`;
  vEl.querySelector('[data-v="prev"]').hidden = V.i === 0;
  vEl.querySelector('[data-v="next"]').hidden = V.i === V.list.length - 1;
  const d = V.detail = await api(`/api/media/${it.id}`).catch(() => null);
  if (!d || V.list[V.i] !== it) return;
  vEl.querySelector('[data-v="trash"]').hidden = !d.writable || d.status !== 'ok';
  if (d.type === 'image' && d.browserImage) {
    const img = m.querySelector('img');
    img.classList.add('zoom'); img.title = 'Click to load the full-resolution original';
    img.addEventListener('click', () => { img.src = `/files/original/${it.id}`; img.classList.remove('zoom'); }, { once: true });
  }
  const info = $('#v-info');
  info.hidden = !V.info;
  info.innerHTML = `<h3 style="font-size:15px">Details</h3><dl>
    <dt>Taken</dt><dd>${esc(fmtFull(d.taken))}</dd>
    ${d.camera ? `<dt>Camera</dt><dd>${esc(d.camera)}</dd>` : ''}${d.lens ? `<dt>Lens</dt><dd>${esc(d.lens)}</dd>` : ''}
    ${d.exposure ? `<dt>Exposure</dt><dd>${esc(d.exposure)}</dd>` : ''}
    <dt>Size</dt><dd>${d.w ? `${d.w} × ${d.h} · ` : ''}${bytes(d.size)}${d.dur ? ` · ${dur(d.dur)}` : ''}</dd>
    ${d.lat != null ? `<dt>Location</dt><dd><a style="color:var(--accent)" target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=${d.lat}&mlon=${d.lng}#map=15/${d.lat}/${d.lng}">${d.lat.toFixed(4)}, ${d.lng.toFixed(4)}</a></dd>` : ''}
    <dt>Source</dt><dd>${esc(d.source)}${d.writable ? '' : ' (read-only)'}</dd></dl>
    <div><div class="sub">File on NAS</div><div class="mono" style="margin-top:4px">${esc(d.path)}</div></div>
    ${d.folder ? `<a class="btn small" href="#/folder/${d.folder}" data-close>Show in album › ${esc(d.folderName)}</a>` : ''}`;
  info.querySelector('[data-close]')?.addEventListener('click', closeViewer);
}
function step(k) { const j = V.i + k; if (j >= 0 && j < V.list.length) { V.i = j; showItem(); } }
async function toggleFav() {
  const it = V.list[V.i]; it.fav = !it.fav;
  vEl.querySelector('[data-v="fav"]').setAttribute('aria-pressed', String(it.fav));
  await api(`/api/media/${it.id}/favorite`, { body: { value: it.fav } }); refreshStats();
}
vEl.addEventListener('click', async (e) => {
  const a = e.target.closest('[data-v]')?.dataset.v;
  if (a === 'close') closeViewer();
  if (a === 'prev') step(-1);
  if (a === 'next') step(1);
  if (a === 'fav') toggleFav();
  if (a === 'move') {
    const it = V.list[V.i];
    openPicker([it.id], async (folderId) => {
      const r = await doMove([it.id], folderId);
      if (r && r.done.length) { V.moved = true; showItem(); }
    });
  }
  if (a === 'info') { V.info = !V.info; localStorage.setItem('vinfo', V.info ? '1' : '0'); $('#v-info').hidden = !V.info; e.target.closest('[data-v]').setAttribute('aria-pressed', String(V.info)); }
  if (a === 'trash') {
    const it = V.list[V.i];
    if (!confirm(`Move ${it.name} to trash?`)) return;
    const r = await api('/api/media/trash', { body: { ids: [it.id] } });
    if (r.failed.length) return toast(r.failed[0].error, 5000);
    V.list.splice(V.i, 1); toast('Moved to trash'); refreshStats();
    if (!V.list.length) { closeViewer(); route(); } else { V.i = Math.min(V.i, V.list.length - 1); showItem(); }
  }
});
document.addEventListener('keydown', (e) => {
  if ($('#picker').open || $('#keys-dlg').open || e.target.matches('input, select, textarea')) return;
  const plain = !e.altKey && !e.ctrlKey && !e.metaKey;
  if ((e.key === 'z' || e.key === 'Z') && !e.altKey) { e.preventDefault(); return undoMove(); } // Z or Ctrl+Z
  if (plain && KEY_LIST.includes(e.key) && (!vEl.hidden || SEL.on)) { e.preventDefault(); return moveByKey(e.key); }
  if (vEl.hidden) { if (e.key === 'Escape' && SEL.on) setSelect(false); return; }
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'm') vEl.querySelector('[data-v="move"]').click();
  else if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'f') toggleFav();
  else if (e.key === 'i') vEl.querySelector('[data-v="info"]').click();
});
let touchX = null;
vEl.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
vEl.addEventListener('touchend', (e) => { if (touchX == null) return; const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); touchX = null; });

// ---------- Stats & scan status ----------
let wasRunning = false, pollTimer = null;
async function refreshStats() {
  try {
    const s = window.lastStats = await api('/api/stats');
    $('#c-all').textContent = n((s.photos || 0) + (s.videos || 0));
    $('#c-fav').textContent = s.favorites ? n(s.favorites) : '';
    $('#c-vid').textContent = s.videos ? n(s.videos) : '';
    $('#c-trash').textContent = s.trash ? n(s.trash) : '';
    const dupCount = s.duplicates ? s.duplicates.exact.files + s.duplicates.similar.files : 0;
    const dupEl = $('#c-dup'); dupEl.textContent = dupCount ? n(dupCount) : ''; dupEl.classList.toggle('badge', dupCount > 0);
    const sc = s.scan;
    const bar = $('#scan-bar');
    if (sc.running) {
      const phase = { listing: 'Listing files', indexing: 'Indexing', hashing: 'Checking for copies', finishing: 'Finishing' }[sc.phase] || 'Scanning';
      $('#scan-status').textContent = `${phase}${sc.source ? ` · ${sc.source}` : ''}${sc.total ? ` · ${n(sc.done)}/${n(sc.total)}` : ''}`;
      bar.hidden = false; bar.firstElementChild.style.width = sc.total ? `${(sc.done / sc.total) * 100}%` : '10%';
    } else {
      bar.hidden = true;
      $('#scan-status').textContent = sc.finishedAt ? `Up to date · ${new Date(sc.finishedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}${sc.errors.length ? ` · ${sc.errors.length} issues` : ''}` : `${n(s.sources)} sources`;
      if (wasRunning) loadTree();
      if (wasRunning && (sc.added || sc.removed) && vEl.hidden && !SEL.on) { toast(`Scan finished · ${n(sc.added)} new, ${n(sc.removed)} removed`); route(); }
    }
    $('#scan-btn').disabled = sc.running;
    wasRunning = sc.running;
    clearTimeout(pollTimer);
    pollTimer = setTimeout(refreshStats, sc.running ? 2000 : 30000);
  } catch { clearTimeout(pollTimer); pollTimer = setTimeout(refreshStats, 10000); }
}
function pollSoon() { clearTimeout(pollTimer); pollTimer = setTimeout(refreshStats, 500); }
$('#scan-btn').addEventListener('click', async () => { await api('/api/scan', { body: {} }); toast('Scan started'); pollSoon(); });

document.documentElement.style.setProperty('--tile', `${localStorage.getItem('tile') || 150}px`);
loadTree();
refreshStats().then(route);
