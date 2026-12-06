const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const scanner = require('./scanner');
const dupes = require('./dupes');
const trash = require('./trash');
const organize = require('./organize');
const { thumbPath, BROWSER_IMAGE } = require('./media');

const app = express();
app.disable('x-powered-by');
app.use(express.json());

// Optional basic auth
if (config.authUser) {
  app.use((req, res, next) => {
    const [type, value] = (req.headers.authorization || '').split(' ');
    if (type === 'Basic' && value) {
      const [u, ...p] = Buffer.from(value, 'base64').toString().split(':');
      if (u === config.authUser && p.join(':') === config.authPass) return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="Media Library"').status(401).send('Login required');
  });
}

const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => res.status(e.status || 500).json({ error: e.message }));
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const ids = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isInteger) : []);

const item = (m) => ({ id: m.id, type: m.type, ext: m.ext, name: m.filename, w: m.width, h: m.height,
  dur: m.duration, taken: m.taken_at, fav: !!m.favorite, thumb: !!m.thumb_ok, size: m.size });
const ITEM_COLS = 'm.id, m.type, m.ext, m.filename, m.width, m.height, m.duration, m.taken_at, m.favorite, m.thumb_ok, m.size';

scanner.onScanFinished(() => dupes.invalidate());

// ---------- Library / timeline ----------
app.get('/api/stats', wrap((req, res) => {
  const c = db.prepare(`SELECT
      SUM(m.status = 'ok' AND m.type = 'image') AS photos, SUM(m.status = 'ok' AND m.type = 'video') AS videos,
      SUM(m.status = 'ok' AND m.favorite = 1) AS favorites, SUM(m.status = 'trashed') AS trash
    FROM media m`).get();
  res.json({ ...c, sources: db.prepare('SELECT COUNT(*) AS n FROM sources').get().n, scan: scanner.state,
    duplicates: scanner.state.running ? null : dupes.summary() });
}));

function timelineWhere(filter) {
  if (filter === 'favorites') return "m.status = 'ok' AND m.favorite = 1";
  if (filter === 'videos') return "m.status = 'ok' AND m.type = 'video' AND s.in_timeline = 1";
  return "m.status = 'ok' AND s.in_timeline = 1";
}

app.get('/api/timeline', wrap((req, res) => {
  const limit = Math.min(Number(req.query.limit) || 300, 1000);
  const where = timelineWhere(req.query.filter);
  const params = [];
  let cursorSql = '';
  if (req.query.cursor) {
    const [t, id] = String(req.query.cursor).split('|');
    cursorSql = 'AND (m.taken_at < ? OR (m.taken_at = ? AND m.id < ?))';
    params.push(t, t, Number(id));
  }
  const rows = db.prepare(`SELECT ${ITEM_COLS}, f.id AS folder_id, f.rel_path AS folder_path, s.name AS source_name
    FROM media m JOIN sources s ON s.id = m.source_id LEFT JOIN folders f ON f.id = m.folder_id
    WHERE ${where} AND m.taken_at IS NOT NULL ${cursorSql}
    ORDER BY m.taken_at DESC, m.id DESC LIMIT ?`).all(...params, limit);
  const last = rows[rows.length - 1];
  res.json({
    items: rows.map((r) => ({ ...item(r), folder: r.folder_id, folderName: [r.source_name, r.folder_path].filter(Boolean).join(' / ') })),
    next: rows.length === limit ? `${last.taken_at}|${last.id}` : null,
  });
}));

app.get('/api/timeline/months', wrap((req, res) => {
  const where = timelineWhere(req.query.filter);
  res.json(db.prepare(`SELECT substr(m.taken_at, 1, 7) AS month, COUNT(*) AS n FROM media m JOIN sources s ON s.id = m.source_id
    WHERE ${where} AND m.taken_at IS NOT NULL GROUP BY month ORDER BY month DESC`).all());
}));

// ---------- Albums (folders) ----------
const folderCard = (f) => ({ id: f.id, name: f.name, total: f.total_count, direct: f.direct_count, cover: f.cover_id, from: f.min_date, to: f.max_date });

app.get('/api/albums', wrap((req, res) => {
  const sources = db.prepare('SELECT * FROM sources ORDER BY priority DESC, name').all();
  const root = db.prepare("SELECT * FROM folders WHERE source_id = ? AND rel_path = ''");
  const kids = db.prepare('SELECT * FROM folders WHERE parent_id = ? AND total_count > 0 ORDER BY max_date DESC');
  res.json(sources.map((s) => {
    const r = root.get(s.id);
    return { id: s.id, name: s.name, mode: s.folder_mode, root: r ? folderCard(r) : null,
      albums: r && s.folder_mode === 'albums' ? kids.all(r.id).map(folderCard) : [] };
  }));
}));

// Every folder of every source, for the sidebar tree and the "Move to album" picker.
app.get('/api/albums/tree', wrap((req, res) => {
  const sources = db.prepare('SELECT id, name, folder_mode, writable FROM sources ORDER BY priority DESC, name').all();
  const folders = db.prepare('SELECT id, source_id, parent_id, rel_path, name, total_count FROM folders ORDER BY name COLLATE NOCASE').all();
  const bySource = new Map(sources.map((s) => [s.id, []]));
  for (const f of folders) bySource.get(f.source_id)?.push(f);
  res.json(sources.map((s) => {
    const list = bySource.get(s.id);
    const root = list.find((f) => f.rel_path === '');
    return { id: s.id, name: s.name, mode: s.folder_mode, writable: !!s.writable, root: root ? root.id : null,
      total: root ? root.total_count : 0,
      folders: list.filter((f) => f.rel_path !== '').map((f) => ({ id: f.id, parent: f.parent_id, name: f.name, total: f.total_count })) };
  }));
}));

app.post('/api/folders', wrap(async (req, res) => {
  res.json(await organize.createFolder(Number(req.body.parentId), req.body.name));
}));

app.get('/api/folders/:id', wrap((req, res) => {
  const f = db.prepare('SELECT * FROM folders WHERE id = ?').get(Number(req.params.id));
  if (!f) throw bad('folder not found', 404);
  const s = db.prepare('SELECT * FROM sources WHERE id = ?').get(f.source_id);
  const recursive = req.query.recursive === '1' || s.folder_mode === 'flat';
  const crumbs = [];
  for (let p = f; p; p = p.parent_id ? db.prepare('SELECT * FROM folders WHERE id = ?').get(p.parent_id) : null) {
    crumbs.unshift({ id: p.id, name: p.rel_path === '' ? s.name : p.name });
  }
  const sub = recursive ? [] : db.prepare('SELECT * FROM folders WHERE parent_id = ? AND total_count > 0 ORDER BY name COLLATE NOCASE').all(f.id);
  const order = req.query.sort === 'name' ? 'm.filename COLLATE NOCASE' : req.query.sort === 'newest' ? 'm.taken_at DESC' : 'm.taken_at';
  const items = recursive
    ? db.prepare(`SELECT ${ITEM_COLS} FROM media m WHERE m.source_id = ? AND m.status = 'ok' AND (? = '' OR m.rel_path LIKE ? ESCAPE '\\') ORDER BY ${order} LIMIT 5000`)
      .all(s.id, f.rel_path, f.rel_path.replace(/[%_\\]/g, '\\$&') + '/%')
    : db.prepare(`SELECT ${ITEM_COLS} FROM media m WHERE m.folder_id = ? AND m.status = 'ok' ORDER BY ${order}`).all(f.id);
  res.json({
    folder: { ...folderCard(f), name: f.rel_path === '' ? s.name : f.name, path: path.posix.join(s.path, f.rel_path), recursive },
    source: { id: s.id, name: s.name, mode: s.folder_mode, writable: !!s.writable },
    crumbs, subfolders: sub.map(folderCard), items: items.map(item),
  });
}));

// ---------- Single item ----------
app.get('/api/media/:id', wrap((req, res) => {
  const m = db.prepare(`SELECT m.*, s.name AS source_name, s.path AS root, s.writable, f.name AS folder_name, f.rel_path AS folder_rel
    FROM media m JOIN sources s ON s.id = m.source_id LEFT JOIN folders f ON f.id = m.folder_id WHERE m.id = ?`).get(Number(req.params.id));
  if (!m) throw bad('not found', 404);
  res.json({ ...item(m), size: m.size, camera: m.camera, lens: m.lens, exposure: m.exposure, lat: m.lat, lng: m.lng,
    path: path.posix.join(m.root, m.rel_path), source: m.source_name, folder: m.folder_id,
    folderName: m.folder_rel ? m.folder_name : m.source_name, writable: !!m.writable, status: m.status,
    browserImage: BROWSER_IMAGE.has(m.ext) });
}));

app.post('/api/media/:id/favorite', wrap((req, res) => {
  db.prepare('UPDATE media SET favorite = ? WHERE id = ?').run(req.body.value ? 1 : 0, Number(req.params.id));
  res.json({ ok: true });
}));

app.post('/api/media/trash', wrap(async (req, res) => {
  const r = await trash.batch(ids(req.body.ids), trash.moveToTrash);
  scanner.recomputeFolders(); dupes.invalidate();
  res.json(r);
}));

// Moves the files on disk into another album's folder. Refused during a scan, which could index the old paths.
app.post('/api/media/move', wrap(async (req, res) => {
  if (scanner.state.running) throw bad('A scan is running. Try again when it finishes.', 409);
  const names = req.body.names && typeof req.body.names === 'object' ? req.body.names : {};
  const r = await scanner.holdScans(() => organize.moveItems(ids(req.body.ids), Number(req.body.folderId), names));
  scanner.recomputeFolders(); dupes.invalidate();
  res.json(r);
}));

// ---------- Files ----------
app.get('/files/thumb/:id/:size', (req, res) => {
  const size = req.params.size === 'l' ? 'l' : 's';
  const p = thumbPath(Number(req.params.id), size);
  res.set('Cache-Control', 'public, max-age=604800');
  res.sendFile(p, (err) => { if (err && !res.headersSent) res.status(404).end(); });
});

app.get('/files/original/:id', (req, res) => {
  const m = db.prepare('SELECT m.rel_path, m.filename, s.path AS root FROM media m JOIN sources s ON s.id = m.source_id WHERE m.id = ?')
    .get(Number(req.params.id));
  if (!m) return res.status(404).end();
  let abs;
  try { abs = trash.safeJoin(m.root, m.rel_path); } catch { return res.status(400).end(); }
  if (req.query.download) res.attachment(m.filename);
  res.sendFile(abs, { dotfiles: 'allow' }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
});

// ---------- Sources ----------
function checkSourcePath(p) {
  const abs = path.resolve(String(p || ''));
  const root = config.sourcesRoot;
  if (abs !== root && !abs.startsWith(root + path.sep)) throw bad(`Path must be inside ${root}`);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw bad('Folder not found');
  return abs;
}
const MODES = new Set(['albums', 'dates', 'flat']);

app.get('/api/sources', wrap((req, res) => {
  res.json(db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM media m WHERE m.source_id = s.id AND m.status = 'ok') AS items,
    (SELECT COALESCE(SUM(size), 0) FROM media m WHERE m.source_id = s.id AND m.status = 'ok') AS bytes
    FROM sources s ORDER BY priority DESC, name`).all().map((s) => ({ ...s, in_timeline: !!s.in_timeline, writable: !!s.writable })));
}));

app.post('/api/sources', wrap((req, res) => {
  const b = req.body;
  const p = checkSourcePath(b.path);
  if (db.prepare('SELECT 1 FROM sources WHERE path = ?').get(p)) throw bad('That folder is already a source');
  const r = db.prepare('INSERT INTO sources (name, path, folder_mode, in_timeline, writable, priority) VALUES (?, ?, ?, ?, ?, ?)').run(
    String(b.name || path.basename(p)).slice(0, 80), p, MODES.has(b.folder_mode) ? b.folder_mode : 'albums',
    b.in_timeline === false ? 0 : 1, b.writable ? 1 : 0, Number(b.priority) || 0);
  scanner.scanAll(r.lastInsertRowid);
  res.json({ id: r.lastInsertRowid });
}));

app.patch('/api/sources/:id', wrap((req, res) => {
  const b = req.body, id = Number(req.params.id);
  const s = db.prepare('SELECT * FROM sources WHERE id = ?').get(id);
  if (!s) throw bad('not found', 404);
  db.prepare('UPDATE sources SET name = ?, folder_mode = ?, in_timeline = ?, writable = ?, priority = ? WHERE id = ?').run(
    b.name != null ? String(b.name).slice(0, 80) : s.name,
    MODES.has(b.folder_mode) ? b.folder_mode : s.folder_mode,
    b.in_timeline != null ? (b.in_timeline ? 1 : 0) : s.in_timeline,
    b.writable != null ? (b.writable ? 1 : 0) : s.writable,
    b.priority != null ? Number(b.priority) || 0 : s.priority, id);
  dupes.invalidate();
  res.json({ ok: true });
}));

app.delete('/api/sources/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  for (const m of db.prepare('SELECT id FROM media WHERE source_id = ?').all(id)) {
    for (const s of ['s', 'l']) fs.rm(thumbPath(m.id, s), { force: true }, () => {});
  }
  db.prepare('DELETE FROM sources WHERE id = ?').run(id);
  dupes.invalidate();
  res.json({ ok: true });
}));

app.get('/api/browse', wrap((req, res) => {
  const root = config.sourcesRoot;
  const p = path.resolve(root, String(req.query.path || '.'));
  if (p !== root && !p.startsWith(root + path.sep)) throw bad('outside sources root');
  let dirs = [];
  try {
    dirs = fs.readdirSync(p, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('@'))
      .map((d) => ({ name: d.name, path: path.join(p, d.name) })).sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) { throw bad(`Can't open ${p}: ${e.code || e.message}`); }
  res.json({ path: p, root, parent: p === root ? null : path.dirname(p), dirs });
}));

// ---------- Scanning ----------
app.get('/api/scan', (req, res) => res.json(scanner.state));
app.post('/api/scan', wrap(async (req, res) => {
  const started = await scanner.scanAll(req.body && req.body.sourceId ? Number(req.body.sourceId) : undefined);
  res.json({ started, state: scanner.state });
}));

// ---------- Duplicates ----------
app.get('/api/duplicates', wrap((req, res) => {
  if (scanner.state.running) return res.json({ scanning: true });
  const d = dupes.get();
  const kind = req.query.kind === 'similar' ? 'similar' : 'exact';
  const offset = Number(req.query.offset) || 0;
  res.json({ summary: dupes.summary(), kind, total: d[kind].length, groups: d[kind].slice(offset, offset + 50) });
}));

app.post('/api/duplicates/resolve', wrap(async (req, res) => {
  const r = await trash.batch(ids(req.body.remove), trash.moveToTrash);
  scanner.recomputeFolders(); dupes.invalidate();
  res.json(r);
}));

// Apply the keeper rules to every exact-copy group (only touches writable sources).
app.post('/api/duplicates/auto', wrap(async (req, res) => {
  const groups = dupes.get().exact;
  const remove = [], skipped = [];
  for (const g of groups) for (const it of g.items) if (!it.keep) (it.writable ? remove : skipped).push(it.id);
  const r = await trash.batch(remove, trash.moveToTrash);
  scanner.recomputeFolders(); dupes.invalidate();
  res.json({ ...r, skippedReadOnly: skipped.length });
}));

app.post('/api/duplicates/dismiss', wrap((req, res) => { dupes.dismiss(ids(req.body.ids)); res.json({ ok: true }); }));

// ---------- Trash ----------
app.get('/api/trash', wrap((req, res) => {
  res.json(db.prepare(`SELECT ${ITEM_COLS}, m.size, m.trash_path, m.trashed_at, s.name AS source_name, s.path AS root
    FROM media m JOIN sources s ON s.id = m.source_id WHERE m.status = 'trashed' ORDER BY m.trashed_at DESC`).all()
    .map((m) => ({ ...item(m), size: m.size, from: path.posix.join(m.root, m.trash_path), source: m.source_name, trashedAt: m.trashed_at })));
}));
app.post('/api/trash/restore', wrap(async (req, res) => {
  const r = await trash.batch(ids(req.body.ids), trash.restore);
  scanner.recomputeFolders(); dupes.invalidate();
  res.json(r);
}));
app.post('/api/trash/delete', wrap(async (req, res) => res.json(await trash.batch(ids(req.body.ids), trash.purge))));

// ---------- Front end ----------
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));

// ---------- Start ----------
function seedSources() {
  if (!config.seedSources || db.prepare('SELECT COUNT(*) AS n FROM sources').get().n) return;
  for (const part of config.seedSources.split(';').map((s) => s.trim()).filter(Boolean)) {
    const [name, p] = part.includes('=') ? part.split('=') : [path.basename(part), part];
    try {
      db.prepare('INSERT OR IGNORE INTO sources (name, path) VALUES (?, ?)').run(name.trim(), checkSourcePath(p.trim()));
    } catch (e) { console.warn(`Skipping source ${part}: ${e.message}`); }
  }
}

seedSources();
app.listen(config.port, () => {
  console.log(`Media Library on http://localhost:${config.port}  (data: ${config.dataDir}, sources root: ${config.sourcesRoot})`);
  if (config.scanOnStart) scanner.scanAll();
  if (config.scanIntervalMin > 0) setInterval(() => scanner.scanAll(), config.scanIntervalMin * 60000);
});
