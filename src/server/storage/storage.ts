/**
 * Storage abstraction for uploaded media. The default implementation writes to
 * a local directory (an EBS-backed Docker volume in production, included in
 * backups). An S3 implementation can be added later by implementing this
 * interface; nothing else in the app touches the filesystem directly.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

export interface MediaStorage {
  put(key: string, data: Buffer): Promise<void>;
  read(key: string): Promise<Buffer>;
  stream(key: string): Readable;
  exists(key: string): Promise<boolean>;
  remove(key: string): Promise<void>;
  describe(): string;
}

const KEY_RE = /^[a-z0-9]+(\/[a-z0-9-]+)*\.[a-z0-9]{2,5}$/;

export class LocalStorage implements MediaStorage {
  constructor(private readonly root: string) {
    fs.mkdirSync(root, { recursive: true });
  }

  private resolve(key: string): string {
    if (!KEY_RE.test(key)) throw new Error('Invalid storage key');
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Invalid storage key');
    return full;
  }

  async put(key: string, data: Buffer) {
    const full = this.resolve(key);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, data, { mode: 0o640 });
    await fsp.rename(tmp, full);
  }

  read(key: string) {
    return fsp.readFile(this.resolve(key));
  }

  stream(key: string) {
    return fs.createReadStream(this.resolve(key));
  }

  async exists(key: string) {
    try {
      await fsp.access(this.resolve(key));
      return true;
    } catch {
      return false;
    }
  }

  async remove(key: string) {
    await fsp.rm(this.resolve(key), { force: true });
  }

  describe() {
    return `local:${this.root}`;
  }
}

let instance: MediaStorage | null = null;

export function getStorage(root: string): MediaStorage {
  instance ??= new LocalStorage(root);
  return instance;
}

export function setStorageForTests(s: MediaStorage | null) {
  instance = s;
}
