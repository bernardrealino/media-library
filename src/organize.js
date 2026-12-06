// Moving files between albums (folders) and creating new albums. Only touches sources with "Allow changes" on.
const fsp = require('fs/promises');
const path = require('path');
const db = require('./db');
const config = require('./config');
const { safeJoin, move } = require('./trash');

const getItem = db.prepare(`SELECT m.*, s.path AS root, s.writable, s.name AS source_name
  FROM media m JOIN sources s ON s.id = m.source_id WHERE m.id = ?`);
const getFolder = db.prepare(`SELECT f.*, s.path AS root, s.writable, s.name AS source_name
  FROM folders f JOIN sources s ON s.id = f.source_id WHERE f.id = ?`);
const relTaken = db.prepare('SELECT 1 FROM media WHERE source_id = ? AND rel_path = ?');
const setPlace = db.prepare('UPDATE media SET source_id = ?, folder_id = ?, rel_path = ?, filename = ? WHERE id = ?');

const readOnly = (name) => new Error(`"${name}" is read-only. Turn on "Allow changes" for it in Sources first.`);
const join = (dir, name) => (dir ? `${dir}/${name}` : name);

function friendly(e) {
  if (e.code === 'EROFS') return new Error('This folder is mounted read-only (:ro) in the app\'s YAML, so files can\'t be moved.');
  if (e.code === 'EACCES' || e.code === 'EPERM') return new Error('The app isn\'t allowed to change files here. Give the "apps" user Modify permission on this dataset.');
  return e;
}

async function exists(p) { try { await fsp.access(p); return true; } catch { return false; } }

// "IMG_1.jpg" → "IMG_1 (1).jpg" … until the name is free on disk and in the index.
async function freeName(sourceId, root, dirRel, filename) {
  const ext = path.posix.extname(filename);
  const base = filename.slice(0, filename.length - ext.length);
  for (let i = 0; i < 1000; i++) {
    const name = i ? `${base} (${i})${ext}` : filename;
    const rel = join(dirRel, name);
    if (!relTaken.get(sourceId, rel) && !(await exists(safeJoin(root, rel)))) return { rel, name };
  }
  throw new Error('could not find a free file name');
}

// A plain file name (no folders), used when undoing a move to get the original name back.
const plainName = (s) => typeof s === 'string' && s && s.length <= 255 && !/[\\/\0]/.test(s) && s !== '.' && s !== '..';

// Returns where the item came from (for undo), or null if it was already in that album.
async function moveOne(id, dest, wantName) {
  const m = getItem.get(id);
  if (!m) throw new Error('not found');
  if (m.status !== 'ok') throw new Error('items in the trash can\'t be moved');
  if (m.source_id === dest.source_id && m.folder_id === dest.id) return null;
  if (!m.writable) throw readOnly(m.source_name);
  const { rel, name } = await freeName(dest.source_id, dest.root, dest.rel_path, plainName(wantName) ? wantName : m.filename);
  try { await move(safeJoin(m.root, m.rel_path), safeJoin(dest.root, rel)); } catch (e) { throw friendly(e); }
  setPlace.run(dest.source_id, dest.id, rel, name, id);
  return { id, from: m.folder_id, name: m.filename };
}

// names: optional { id: preferred file name }, used by undo.
async function moveItems(ids, folderId, names = {}) {
  const dest = getFolder.get(folderId);
  if (!dest) throw Object.assign(new Error('album not found'), { status: 404 });
  if (!dest.writable) throw Object.assign(readOnly(dest.source_name), { status: 400 });
  const done = [], failed = [], moved = [];
  for (const id of ids) {
    try {
      const r = await moveOne(id, dest, names[id]);
      done.push(id);
      if (r) moved.push(r);
    } catch (e) { failed.push({ id, error: e.message }); }
  }
  return { done, failed, moved, folder: { id: dest.id, name: dest.rel_path === '' ? dest.source_name : dest.name } };
}

async function createFolder(parentId, rawName) {
  const parent = getFolder.get(parentId);
  if (!parent) throw Object.assign(new Error('album not found'), { status: 404 });
  if (!parent.writable) throw Object.assign(readOnly(parent.source_name), { status: 400 });
  const name = String(rawName || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 120 || /[\\/:*?"<>|]/.test(name) || name.startsWith('.') || name === config.trashDirName) {
    throw Object.assign(new Error('Pick a different name (no / \\ : * ? " < > |, and not starting with a dot).'), { status: 400 });
  }
  const rel = join(parent.rel_path, name);
  try { await fsp.mkdir(safeJoin(parent.root, rel)); } catch (e) { if (e.code !== 'EEXIST') throw friendly(e); }
  db.prepare('INSERT OR IGNORE INTO folders (source_id, rel_path, parent_id, name, seen) VALUES (?, ?, ?, ?, 1)')
    .run(parent.source_id, rel, parent.id, name);
  return db.prepare('SELECT id, name FROM folders WHERE source_id = ? AND rel_path = ?').get(parent.source_id, rel);
}

module.exports = { moveItems, createFolder };
