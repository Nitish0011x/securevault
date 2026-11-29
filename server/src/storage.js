import fs from 'node:fs/promises';
import path from 'node:path';

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Local-disk storage for *already encrypted* blobs.
 * The interface (put / get / remove) is deliberately tiny so an S3/MinIO/GCS
 * implementation can replace it without touching the routes.
 * File names are only ever generated UUIDs, which rules out path traversal.
 */
export function createLocalStorage(dataDir) {
  const dir = path.join(dataDir, 'files');
  const file = (id) => {
    if (!ID_RE.test(id)) throw new Error('Invalid storage id');
    return path.join(dir, `${id}.enc`);
  };
  return {
    async put(id, buf) {
      await fs.writeFile(file(id), buf, { mode: 0o600 });
    },
    async get(id) {
      return fs.readFile(file(id));
    },
    async remove(id) {
      await fs.rm(file(id), { force: true });
    },
  };
}
