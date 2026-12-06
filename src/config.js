const path = require('path');

const env = process.env;

module.exports = {
  port: Number(env.PORT || 3000),
  // Where the database, thumbnails and cache live (mount a dataset here).
  dataDir: path.resolve(env.DATA_DIR || './data'),
  // Folder browser in the Sources screen is limited to this root.
  // In Docker, mount each source under /sources.
  sourcesRoot: path.resolve(env.SOURCES_ROOT || '/sources'),
  // Optional: seed sources on first start, e.g. "Photos=/sources/photos;Phone=/sources/phone"
  seedSources: env.SOURCES || '',
  // Rescan every N minutes (0 = only manual / on start).
  scanIntervalMin: Number(env.SCAN_INTERVAL_MIN || 60),
  scanOnStart: env.SCAN_ON_START !== 'false',
  concurrency: Number(env.SCAN_CONCURRENCY || 3),
  // Optional basic auth. Leave empty to disable.
  authUser: env.AUTH_USER || '',
  authPass: env.AUTH_PASS || '',
  // Perceptual-hash distance (0-64) to call two photos "similar".
  similarThreshold: Number(env.SIMILAR_THRESHOLD || 6),
  trashDirName: '.gallery-trash',
};
