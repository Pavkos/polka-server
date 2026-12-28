// The Worker's file store (Cloudflare KV) as a folder: books' parts and covers, each a file with its
// name hashed, and a small .json with what is known about it. A file is written whole or not at all.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';

const bytesOf = async (v) => {
  if (typeof v === 'string') return new TextEncoder().encode(v);
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (v && typeof v.getReader === 'function') return new Uint8Array(await new Response(v).arrayBuffer());
  throw new Error('put: unsupported value');
};

export function openFiles(dir) {
  const at = (key) => {
    const h = createHash('sha256').update(key).digest('hex');
    return join(dir, h.slice(0, 2), h);
  };
  const whole = async (path, data) => {
    const part = `${path}.${randomBytes(4).toString('hex')}.part`;
    await writeFile(part, data);
    await rename(part, path);
  };
  async function info(key) {
    try {
      const i = JSON.parse(await readFile(`${at(key)}.json`, 'utf8'));
      if (!i.until || i.until > Date.now() / 1000) return i;
      await store.delete(key);
    } catch {
      /* not there */
    }
    return null;
  }
  const typeOf = (o) => (typeof o === 'string' ? o : (o && o.type) || 'text');
  async function read(key, type) {
    const path = at(key);
    if (type === 'stream') {
      await stat(path);
      return Readable.toWeb(createReadStream(path));
    }
    const b = await readFile(path);
    if (type === 'arrayBuffer') return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    const text = b.toString('utf8');
    return type === 'json' ? JSON.parse(text) : text;
  }
  const store = {
    async put(key, value, options = {}) {
      const path = at(key);
      await mkdir(dirname(path), { recursive: true });
      const until = options.expiration || (options.expirationTtl ? Math.floor(Date.now() / 1000) + options.expirationTtl : null);
      await whole(path, await bytesOf(value));
      await whole(`${path}.json`, JSON.stringify({ key, metadata: options.metadata ?? null, until }));
    },
    async getWithMetadata(key, options) {
      const i = await info(key);
      if (!i) return { value: null, metadata: null };
      try {
        return { value: await read(key, typeOf(options)), metadata: i.metadata };
      } catch {
        return { value: null, metadata: null };
      }
    },
    async get(key, options) {
      return (await store.getWithMetadata(key, options)).value;
    },
    async delete(key) {
      const path = at(key);
      await rm(`${path}.json`, { force: true });
      await rm(path, { force: true });
    },
  };
  return store;
}
