// Duplicate detection: exact copies (same SHA-256) and similar items (perceptual hash).
const db = require('./db');
const config = require('./config');

const FORMAT_RANK = { dng: 6, cr2: 6, cr3: 6, nef: 6, arw: 6, raf: 6, orf: 6, rw2: 6, heic: 5, heif: 5, tif: 5, tiff: 5,
  png: 4, jpg: 4, jpeg: 4, avif: 3, webp: 2, bmp: 2, gif: 1,
  mov: 4, mp4: 4, mkv: 4, m4v: 4, mts: 4, m2ts: 4, webm: 3, avi: 3, '3gp': 1 };

let cache = null;
function invalidate() { cache = null; }

function popcount32(n) { n -= (n >>> 1) & 0x55555555; n = (n & 0x33333333) + ((n >>> 2) & 0x33333333); return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
function hamming(a, b) {
  return popcount32((parseInt(a.slice(0, 8), 16) ^ parseInt(b.slice(0, 8), 16)) >>> 0)
    + popcount32((parseInt(a.slice(8), 16) ^ parseInt(b.slice(8), 16)) >>> 0);
}

// Higher is better. Compared element by element.
function keeperScore(m) {
  const pixels = (m.width || 0) * (m.height || 0);
  // A copy in a read-only (protected) source is treated as the canonical one when quality is equal.
  return [pixels, FORMAT_RANK[m.ext] || 0, m.type === 'video' ? m.size : 0, m.writable ? 0 : 1, m.priority, -m.mtime, -m.rel_path.length];
}
function better(a, b) {
  const sa = keeperScore(a), sb = keeperScore(b);
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sa[i] > sb[i];
  return a.id < b.id;
}

const ITEM_SQL = `SELECT m.id, m.type, m.ext, m.filename, m.rel_path, m.size, m.mtime, m.width, m.height, m.duration,
  m.taken_at, m.sha256, m.phash, m.source_id, s.name AS source_name, s.writable, s.priority
  FROM media m JOIN sources s ON s.id = m.source_id WHERE m.status = 'ok'`;

function shapeGroup(kind, items) {
  let keeper = items[0];
  for (const it of items) if (better(it, keeper)) keeper = it;
  const out = items.map((it) => ({
    id: it.id, type: it.type, ext: it.ext, name: it.filename, path: it.rel_path, size: it.size,
    w: it.width, h: it.height, dur: it.duration, taken: it.taken_at, source: it.source_name,
    writable: !!it.writable, keep: it.id === keeper.id,
  })).sort((a, b) => (b.keep - a.keep) || (a.id - b.id));
  const reclaim = out.filter((i) => !i.keep).reduce((s, i) => s + i.size, 0);
  return { kind, key: out.map((i) => i.id).join('-'), items: out, reclaim };
}

function compute() {
  const rows = db.prepare(ITEM_SQL).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const dismissed = new Set(db.prepare('SELECT a, b FROM dismissed_pairs').all().map((p) => `${p.a},${p.b}`));
  const isDismissed = (a, b) => dismissed.has(a < b ? `${a},${b}` : `${b},${a}`);

  // Exact copies
  const bySha = new Map();
  for (const r of rows) if (r.sha256) { if (!bySha.has(r.sha256)) bySha.set(r.sha256, []); bySha.get(r.sha256).push(r); }
  const exact = [];
  for (const list of bySha.values()) {
    if (list.length < 2) continue;
    if (list.every((a, i) => list.every((b, j) => j <= i || isDismissed(a.id, b.id)))) continue;
    exact.push(shapeGroup('exact', list));
  }

  // Similar: 8 bands of 8 bits; any pair within distance <= 7 shares at least one band.
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const hashed = rows.filter((r) => r.phash && r.phash !== '0000000000000000' && r.phash !== 'ffffffffffffffff');
  for (const r of hashed) parent.set(r.id, r.id);
  for (let band = 0; band < 8; band++) {
    const buckets = new Map();
    for (const r of hashed) {
      const k = r.phash.slice(band * 2, band * 2 + 2);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(r);
    }
    for (const list of buckets.values()) {
      if (list.length < 2 || list.length > 3000) continue;
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        for (let j = i + 1; j < list.length; j++) {
          const b = list[j];
          if (a.type !== b.type) continue;
          if (a.sha256 && a.sha256 === b.sha256) continue;
          if (a.type === 'video' && Math.abs((a.duration || 0) - (b.duration || 0)) > 1.5) continue;
          if (hamming(a.phash, b.phash) > config.similarThreshold) continue;
          if (isDismissed(a.id, b.id)) continue;
          union(a.id, b.id);
        }
      }
    }
  }
  const groups = new Map();
  for (const r of hashed) { const root = find(r.id); if (!groups.has(root)) groups.set(root, []); groups.get(root).push(byId.get(r.id)); }
  const similar = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    // Skip groups that are only exact copies of one file (already listed above).
    if (new Set(list.map((m) => m.sha256 || `id${m.id}`)).size < 2) continue;
    similar.push(shapeGroup('similar', list));
  }

  const sortGroups = (g) => g.sort((a, b) => b.reclaim - a.reclaim);
  return { exact: sortGroups(exact), similar: sortGroups(similar), at: new Date().toISOString() };
}

function get() { if (!cache) cache = compute(); return cache; }

function summary() {
  const d = get();
  const sum = (g) => ({ groups: g.length, files: g.reduce((s, x) => s + x.items.length - 1, 0), bytes: g.reduce((s, x) => s + x.reclaim, 0) });
  return { exact: sum(d.exact), similar: sum(d.similar) };
}

function dismiss(ids) {
  const ins = db.prepare('INSERT OR IGNORE INTO dismissed_pairs (a, b) VALUES (?, ?)');
  db.transaction(() => {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = Math.min(ids[i], ids[j]), b = Math.max(ids[i], ids[j]);
      ins.run(a, b);
    }
  })();
  invalidate();
}

module.exports = { get, summary, invalidate, dismiss };
