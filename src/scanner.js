// Walks every source, keeps the database in sync with the folders on disk.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const db = require('./db');
const config = require('./config');
const { mediaType, processFile, sha256File, thumbPath } = require('./media');

const SKIP_DIRS = new Set([config.trashDirName, '@eaDir', '#recycle', '#snapshot', '$RECYCLE.BIN',
  'System Volume Information', 'lost+found', 'node_modules']);

const state = { running: false, phase: 'idle', source: null, done: 0, total: 0, errors: [], startedAt: null, finishedAt: null, added: 0, removed: 0 };
const listeners = new Set();
function onScanFinished(fn) { listeners.add(fn); }

function logError(rel, msg) {
  state.errors.unshift({ file: rel, error: String(msg).slice(0, 300) });
  state.errors.length = Math.min(state.errors.length, 50);
}

const q = {
  getFolder: db.prepare('SELECT id FROM folders WHERE source_id = ? AND rel_path = ?'),
  insFolder: db.prepare('INSERT INTO folders (source_id, rel_path, parent_id, name, seen) VALUES (?, ?, ?, ?, 1)'),
  seeFolder: db.prepare('UPDATE folders SET seen = 1, parent_id = ? WHERE id = ?'),
  getMedia: db.prepare('SELECT id, size, mtime, thumb_ok FROM media WHERE source_id = ? AND rel_path = ?'),
  seeMedia: db.prepare('UPDATE media SET seen = 1, folder_id = ? WHERE id = ?'),
  insMedia: db.prepare(`INSERT INTO media (source_id, folder_id, rel_path, filename, ext, type, size, mtime, seen)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`),
  updMedia: db.prepare(`UPDATE media SET folder_id=@folder_id, size=@size, mtime=@mtime, taken_at=@taken_at, width=@width,
      height=@height, duration=@duration, camera=@camera, lens=@lens, exposure=@exposure, lat=@lat, lng=@lng,
      phash=@phash, thumb_ok=@thumb_ok, sha256=NULL, seen=1 WHERE id=@id`),
};

function ensureFolder(sourceId, rel, parentId) {
  const name = rel === '' ? '' : path.posix.basename(rel);
  const row = q.getFolder.get(sourceId, rel);
  if (row) { q.seeFolder.run(parentId, row.id); return row.id; }
  return q.insFolder.run(sourceId, rel, parentId, name).lastInsertRowid;
}

async function walk(src) {
  const files = [];
  const rootId = ensureFolder(src.id, '', null);
  const stack = [{ rel: '', id: rootId }];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = await fsp.readdir(path.join(src.path, dir.rel), { withFileTypes: true }); } catch (e) { logError(dir.rel, e.message); continue; }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
      const rel = dir.rel ? `${dir.rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        stack.push({ rel, id: ensureFolder(src.id, rel, dir.id) });
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).slice(1).toLowerCase();
        const type = mediaType(ext);
        if (type) files.push({ rel, name: ent.name, ext, type, folderId: dir.id });
      }
    }
  }
  return files;
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, n) }, async () => {
    while (i < items.length) { const it = items[i++]; await fn(it); }
  }));
}

async function indexFile(src, f) {
  const abs = path.join(src.path, f.rel);
  let st;
  try { st = await fsp.stat(abs); } catch (e) { logError(f.rel, e.message); return; }
  const mtime = Math.round(st.mtimeMs);
  const row = q.getMedia.get(src.id, f.rel);
  if (row && row.size === st.size && row.mtime === mtime && row.thumb_ok) { q.seeMedia.run(f.folderId, row.id); return; }
  const id = row ? row.id : q.insMedia.run(src.id, f.folderId, f.rel, f.name, f.ext, f.type, st.size, mtime).lastInsertRowid;
  if (!row) state.added++;
  const meta = await processFile(id, abs, f.ext, f.type, st);
  if (meta.error) logError(f.rel, meta.error);
  delete meta.error;
  q.updMedia.run({ ...meta, id, folder_id: f.folderId, size: st.size, mtime });
}

async function scanSource(src) {
  state.source = src.name;
  state.phase = 'listing';
  try {
    const st = await fsp.stat(src.path);
    if (!st.isDirectory()) throw new Error('not a folder');
  } catch (e) { logError(src.path, `source unavailable: ${e.message}`); return; }
  db.prepare('UPDATE media SET seen = 0 WHERE source_id = ?').run(src.id);
  db.prepare('UPDATE folders SET seen = 0 WHERE source_id = ?').run(src.id);
  const files = await walk(src);
  state.phase = 'indexing';
  state.total = files.length; state.done = 0;
  await pool(files, config.concurrency, async (f) => {
    try { await indexFile(src, f); } catch (e) { logError(f.rel, e.message); }
    state.done++;
  });
  const gone = db.prepare("SELECT id FROM media WHERE source_id = ? AND seen = 0 AND status = 'ok'").all(src.id);
  for (const g of gone) for (const s of ['s', 'l']) fs.rm(thumbPath(g.id, s), { force: true }, () => {});
  db.prepare("DELETE FROM media WHERE source_id = ? AND seen = 0 AND status = 'ok'").run(src.id);
  db.prepare("DELETE FROM folders WHERE source_id = ? AND seen = 0 AND rel_path <> ''").run(src.id);
  state.removed += gone.length;
  db.prepare("UPDATE sources SET last_scan = datetime('now') WHERE id = ?").run(src.id);
}

// Hash only files whose size matches another file: cheap way to find exact copies.
async function hashPass() {
  const rows = db.prepare(`SELECT m.id, m.rel_path, s.path AS root FROM media m JOIN sources s ON s.id = m.source_id
    WHERE m.status = 'ok' AND m.sha256 IS NULL AND m.size IN
      (SELECT size FROM media WHERE status = 'ok' GROUP BY size HAVING COUNT(*) > 1)`).all();
  state.phase = 'hashing'; state.source = null; state.total = rows.length; state.done = 0;
  const upd = db.prepare('UPDATE media SET sha256 = ? WHERE id = ?');
  await pool(rows, 2, async (r) => {
    try { upd.run(await sha256File(path.join(r.root, r.rel_path)), r.id); } catch (e) { logError(r.rel_path, e.message); }
    state.done++;
  });
}

function recomputeFolders() {
  const folders = db.prepare('SELECT id, parent_id, rel_path FROM folders').all();
  const stats = new Map(db.prepare(`SELECT folder_id, COUNT(*) AS n, MIN(taken_at) AS mn, MAX(taken_at) AS mx,
      (SELECT id FROM media m2 WHERE m2.folder_id = m.folder_id AND m2.status = 'ok' AND m2.thumb_ok = 1
        ORDER BY favorite DESC, taken_at DESC LIMIT 1) AS cover
    FROM media m WHERE status = 'ok' GROUP BY folder_id`).all().map((r) => [r.folder_id, r]));
  const byId = new Map(folders.map((f) => [f.id, { ...f, direct: 0, total: 0, cover: null, mn: null, mx: null, coverDate: null }]));
  for (const f of byId.values()) {
    const s = stats.get(f.id);
    if (s) Object.assign(f, { direct: s.n, total: s.n, cover: s.cover, mn: s.mn, mx: s.mx, coverDate: s.mx });
  }
  const depth = (f) => (f.rel_path === '' ? 0 : f.rel_path.split('/').length);
  const sorted = [...byId.values()].sort((a, b) => depth(b) - depth(a));
  for (const f of sorted) {
    const p = f.parent_id && byId.get(f.parent_id);
    if (!p) continue;
    p.total += f.total;
    if (f.mn && (!p.mn || f.mn < p.mn)) p.mn = f.mn;
    if (f.mx && (!p.mx || f.mx > p.mx)) p.mx = f.mx;
    // A folder with its own photos uses one of them; an empty parent borrows its newest child's cover.
    if (f.cover && !p.direct && (!p.cover || (f.coverDate || '') > (p.coverDate || ''))) { p.cover = f.cover; p.coverDate = f.coverDate; }
  }
  const upd = db.prepare('UPDATE folders SET direct_count=?, total_count=?, cover_id=?, min_date=?, max_date=? WHERE id=?');
  db.transaction(() => { for (const f of byId.values()) upd.run(f.direct, f.total, f.cover, f.mn, f.mx, f.id); })();
}

// While files are being moved, scans wait: a scan running at the same time could index half-moved paths.
let holds = 0;
async function holdScans(fn) {
  holds++;
  try { return await fn(); } finally { holds--; }
}

async function scanAll(sourceId) {
  if (state.running || holds) return false;
  Object.assign(state, { running: true, errors: [], startedAt: new Date().toISOString(), finishedAt: null, added: 0, removed: 0, done: 0, total: 0 });
  (async () => {
    try {
      const sources = sourceId ? db.prepare('SELECT * FROM sources WHERE id = ?').all(sourceId) : db.prepare('SELECT * FROM sources').all();
      for (const src of sources) await scanSource(src);
      await hashPass();
      state.phase = 'finishing';
      recomputeFolders();
    } catch (e) { logError('', e.stack || e.message); }
    Object.assign(state, { running: false, phase: 'idle', source: null, finishedAt: new Date().toISOString() });
    for (const fn of listeners) { try { fn(); } catch { /* ignore */ } }
  })();
  return true;
}

module.exports = { scanAll, state, recomputeFolders, onScanFinished, holdScans };
