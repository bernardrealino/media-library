// Removing never deletes: files move to <source>/.gallery-trash/<original path> and can be restored.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const db = require('./db');
const config = require('./config');
const { thumbPath } = require('./media');

const getRow = db.prepare(`SELECT m.*, s.path AS root, s.writable, s.name AS source_name
  FROM media m JOIN sources s ON s.id = m.source_id WHERE m.id = ?`);

function safeJoin(root, rel) {
  const abs = path.resolve(root, rel);
  const r = path.resolve(root);
  if (abs !== r && !abs.startsWith(r + path.sep)) throw new Error('path escapes source');
  return abs;
}

async function exists(p) { try { await fsp.access(p); return true; } catch { return false; } }

// Same filesystem → rename. Different filesystem (rare) → copy then remove.
async function move(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try { await fsp.rename(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fsp.copyFile(from, to);
    await fsp.unlink(from);
  }
}

async function moveToTrash(id) {
  const m = getRow.get(id);
  if (!m) throw new Error('not found');
  if (m.status !== 'ok') throw new Error('already in trash');
  if (!m.writable) throw new Error(`"${m.source_name}" is read-only. Allow changes for this source in Sources first.`);
  let destRel = `${config.trashDirName}/${m.rel_path}`;
  if (await exists(safeJoin(m.root, destRel))) {
    const ext = path.posix.extname(destRel);
    destRel = `${destRel.slice(0, -ext.length || undefined)}~${id}${ext}`;
  }
  await move(safeJoin(m.root, m.rel_path), safeJoin(m.root, destRel));
  db.prepare("UPDATE media SET status = 'trashed', trash_path = rel_path, rel_path = ?, trashed_at = datetime('now') WHERE id = ?")
    .run(destRel, id);
}

async function restore(id) {
  const m = getRow.get(id);
  if (!m || m.status !== 'trashed') throw new Error('not in trash');
  if (!m.writable) throw new Error(`"${m.source_name}" is read-only`);
  const orig = safeJoin(m.root, m.trash_path);
  if (await exists(orig)) throw new Error('a file already exists at the original location');
  await move(safeJoin(m.root, m.rel_path), orig);
  db.prepare("UPDATE media SET status = 'ok', rel_path = trash_path, trash_path = NULL, trashed_at = NULL WHERE id = ?").run(id);
}

async function purge(id) {
  const m = getRow.get(id);
  if (!m || m.status !== 'trashed') throw new Error('not in trash');
  if (!m.writable) throw new Error(`"${m.source_name}" is read-only`);
  await fsp.rm(safeJoin(m.root, m.rel_path), { force: true });
  for (const s of ['s', 'l']) fs.rm(thumbPath(id, s), { force: true }, () => {});
  db.prepare('DELETE FROM media WHERE id = ?').run(id);
}

async function batch(ids, fn) {
  const done = [], failed = [];
  for (const id of ids) {
    try { await fn(Number(id)); done.push(Number(id)); } catch (e) { failed.push({ id: Number(id), error: e.message }); }
  }
  return { done, failed };
}

module.exports = { moveToTrash, restore, purge, batch, safeJoin, move };
