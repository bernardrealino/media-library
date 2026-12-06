// Metadata extraction, thumbnails and hashing for one file.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const sharp = require('sharp');
const exifr = require('exifr');
const config = require('./config');

sharp.cache(false);
sharp.concurrency(1);

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'avif', 'tif', 'tiff', 'bmp',
  'dng', 'cr2', 'cr3', 'nef', 'arw', 'raf', 'orf', 'rw2']);
const VIDEO_EXT = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', '3gp', 'mts', 'm2ts']);
const RAW_EXT = new Set(['dng', 'cr2', 'cr3', 'nef', 'arw', 'raf', 'orf', 'rw2']);
// Formats a browser can show as-is in the viewer.
const BROWSER_IMAGE = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp']);

function mediaType(ext) {
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  return null;
}

const thumbDir = path.join(config.dataDir, 'thumbs');
function thumbPath(id, size) {
  return path.join(thumbDir, String(id % 256).padStart(3, '0'), `${id}-${size}.webp`);
}

function pad(n) { return String(n).padStart(2, '0'); }
function localIso(d) {
  if (!(d instanceof Date) || isNaN(d)) return null;
  const y = d.getFullYear();
  if (y < 1970 || y > 2100) return null;
  return `${y}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// IMG_20241130_164201.jpg, PXL_20241130_164201123.jpg, 2024-11-30 16.42.01.png, IMG-20241130-WA0001.jpg
function dateFromFilename(name) {
  const m = name.match(/(?:^|[^\d])((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[-_ T.]?([01]\d|2[0-3])[-_.:]?([0-5]\d)[-_.:]?([0-5]\d))?/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4] || '12'}:${m[5] || '00'}:${m[6] || '00'}`;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, encoding: opts.encoding || 'utf8', timeout: opts.timeout || 120000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

async function readImageInput(file, ext) {
  if (ext === 'heic' || ext === 'heif') {
    try {
      await sharp(file).metadata().then((m) => { if (!m.width) throw new Error('no size'); });
      // sharp can read container but often not HEVC pixels; test a tiny decode.
      await sharp(file).resize(8).raw().toBuffer();
      return file;
    } catch {
      const convert = require('heic-convert');
      const out = await convert({ buffer: await fsp.readFile(file), format: 'JPEG', quality: 0.92 });
      return Buffer.from(out);
    }
  }
  if (RAW_EXT.has(ext)) {
    try {
      await sharp(file).resize(8).raw().toBuffer();
      return file;
    } catch {
      // Fall back to the JPEG preview embedded in most RAW files.
      const buf = await exifr.thumbnail(file);
      if (!buf) throw new Error('no embedded preview');
      return Buffer.from(buf);
    }
  }
  return file;
}

async function videoInfo(file) {
  const out = await run('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(out);
  const v = (j.streams || []).find((s) => s.codec_type === 'video') || {};
  const tags = (j.format && j.format.tags) || {};
  let rot = Number((v.tags && v.tags.rotate) || 0);
  for (const sd of v.side_data_list || []) if (sd.rotation != null) rot = Number(sd.rotation);
  let width = v.width || null, height = v.height || null;
  if (Math.abs(rot) % 180 === 90) [width, height] = [height, width];
  let taken = null;
  const apple = tags['com.apple.quicktime.creationdate'];
  if (apple) {
    const m = apple.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
    if (m) taken = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`; // already local wall time
  }
  if (!taken && tags.creation_time && !tags.creation_time.startsWith('1970')) taken = localIso(new Date(tags.creation_time));
  return {
    duration: Number(j.format && j.format.duration) || null,
    width, height, taken,
    codec: v.codec_name || null,
    camera: [tags['com.apple.quicktime.make'], tags['com.apple.quicktime.model']].filter(Boolean).join(' ') || null,
  };
}

async function videoPoster(file, duration) {
  const t = duration && duration > 2 ? Math.min(1, duration / 3) : 0;
  return run('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'],
    { encoding: 'buffer' });
}

// 64-bit difference hash as 16 hex chars.
async function dhash(input) {
  const px = await sharp(input).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? '1' : '0';
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

async function writeThumbs(id, input) {
  const large = await sharp(input, { failOn: 'none' }).rotate()
    .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  const small = await sharp(large).resize(360, 360, { fit: 'cover' }).webp({ quality: 78 }).toBuffer();
  const lp = thumbPath(id, 'l');
  await fsp.mkdir(path.dirname(lp), { recursive: true });
  await fsp.writeFile(lp, large);
  await fsp.writeFile(thumbPath(id, 's'), small);
  return { phash: await dhash(large), large };
}

// Returns the metadata fields for the media row. Thumbnails are written as a side effect.
async function processFile(id, file, ext, type, stat) {
  const meta = { taken_at: null, width: null, height: null, duration: null, camera: null, lens: null,
    exposure: null, lat: null, lng: null, phash: null, thumb_ok: 0 };
  if (type === 'image') {
    try {
      const x = await exifr.parse(file, { tiff: true, exif: true, gps: true, xmp: false, icc: false, iptc: false });
      if (x) {
        meta.taken_at = localIso(x.DateTimeOriginal) || localIso(x.CreateDate) || null;
        meta.camera = [x.Make, x.Model].filter(Boolean).join(' ').trim() || null;
        if (meta.camera && x.Make && x.Model && x.Model.startsWith(x.Make)) meta.camera = x.Model;
        meta.lens = x.LensModel || null;
        const exp = [];
        if (x.FNumber) exp.push(`f/${x.FNumber}`);
        if (x.ExposureTime) exp.push(x.ExposureTime >= 1 ? `${x.ExposureTime}s` : `1/${Math.round(1 / x.ExposureTime)}s`);
        if (x.ISO) exp.push(`ISO ${x.ISO}`);
        if (x.FocalLength) exp.push(`${Math.round(x.FocalLength)}mm`);
        meta.exposure = exp.join(' · ') || null;
        if (typeof x.latitude === 'number' && typeof x.longitude === 'number') { meta.lat = x.latitude; meta.lng = x.longitude; }
      }
    } catch { /* no exif */ }
    try {
      const input = await readImageInput(file, ext);
      const m = await sharp(input, { failOn: 'none' }).metadata();
      meta.width = m.width || null; meta.height = m.height || null;
      if (m.orientation >= 5) [meta.width, meta.height] = [meta.height, meta.width];
      if (RAW_EXT.has(ext) && Buffer.isBuffer(input)) { meta.width = null; meta.height = null; }
      const t = await writeThumbs(id, input);
      meta.phash = t.phash; meta.thumb_ok = 1;
    } catch (e) { meta.error = `thumbnail: ${e.message}`; }
  } else {
    try {
      const v = await videoInfo(file);
      Object.assign(meta, { duration: v.duration, width: v.width, height: v.height, taken_at: v.taken, camera: v.camera });
      const poster = await videoPoster(file, v.duration);
      const t = await writeThumbs(id, poster);
      meta.phash = t.phash; meta.thumb_ok = 1;
    } catch (e) { meta.error = `video: ${e.message}`; }
  }
  if (!meta.taken_at) meta.taken_at = dateFromFilename(path.basename(file)) || localIso(new Date(stat.mtimeMs));
  return meta;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file, { highWaterMark: 1 << 20 }).on('data', (d) => h.update(d)).on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

module.exports = { mediaType, processFile, sha256File, thumbPath, BROWSER_IMAGE, RAW_EXT, readImageInput, writeThumbs };
