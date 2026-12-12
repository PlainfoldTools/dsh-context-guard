import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

/** Track process-local, session-owned spill files and enforce retention budgets. */
export function createCatalog({ maxSessionBytes, maxGlobalBytes, ttlHours }) {
  const entries = new Map();
  const sessionBytes = new Map();
  let globalBytes = 0;

  async function retireExpired(now = Date.now()) {
    for (const [id, entry] of entries) {
      if (now - entry.createdAt < ttlHours * 3_600_000) continue;
      entries.delete(id);
      globalBytes -= entry.bytes;
      sessionBytes.set(entry.sessionId, (sessionBytes.get(entry.sessionId) ?? 0) - entry.bytes);
      if (sessionBytes.get(entry.sessionId) === 0) sessionBytes.delete(entry.sessionId);
      try {
        const info = await lstat(entry.path);
        const contents = await readEntry(entry);
        if (info.isFile() && !info.isSymbolicLink() && info.dev === entry.dev && info.ino === entry.ino
          && contents !== undefined) await unlink(entry.path);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }

  return {
    /** Save text after reserving its full UTF-8 size against both budgets. */
    async save(sessionId, text, write) {
      await retireExpired();
      const bytes = Buffer.byteLength(text);
      const ownBytes = sessionBytes.get(sessionId) ?? 0;
      if (bytes > maxSessionBytes - ownBytes || bytes > maxGlobalBytes - globalBytes) {
        throw new Error('spill catalog quota exceeded');
      }
      sessionBytes.set(sessionId, ownBytes + bytes);
      globalBytes += bytes;
      let saved;
      let info;
      try {
        saved = await write();
        if (saved.bytes !== bytes || typeof saved.locator !== 'string' || !isAbsolute(saved.locator)) {
          throw new Error('spill store returned inconsistent metadata');
        }
        info = await lstat(saved.locator);
        if (!info.isFile() || info.isSymbolicLink() || info.size !== bytes) throw new Error('spill store returned a non-file or unexpected file');
      } catch (error) {
        globalBytes -= bytes;
        const remaining = (sessionBytes.get(sessionId) ?? bytes) - bytes;
        if (remaining === 0) sessionBytes.delete(sessionId);
        else sessionBytes.set(sessionId, remaining);
        throw error;
      }
      const id = randomUUID();
      entries.set(id, {
        sessionId, path: resolve(saved.locator), bytes,
        digest: createHash('sha256').update(text, 'utf8').digest('hex'),
        createdAt: Date.now(), dev: info.dev, ino: info.ino,
        ref: { locator: saved.locator, bytes: saved.bytes, retrievalHint: saved.retrievalHint },
      });
      return { id, ref: { locator: saved.locator, bytes: saved.bytes, retrievalHint: saved.retrievalHint } };
    },

    /** Read only a cataloged file owned by this session, with size and digest checks. */
    async read(sessionId, id) {
      await retireExpired();
      const entry = entries.get(id);
      if (!entry || entry.sessionId !== sessionId) return undefined;
      const buffer = await readEntry(entry);
      return buffer?.toString('utf8');
    },

    /** Find a live, integrity-checked entry with identical text for this session. */
    async find(sessionId, text) {
      await retireExpired();
      const digest = createHash('sha256').update(text, 'utf8').digest('hex');
      for (const [id, entry] of entries) {
        if (entry.sessionId !== sessionId || entry.digest !== digest || entry.bytes !== Buffer.byteLength(text)) continue;
        if (await this.read(sessionId, id) === text) return { id, ref: entry.ref };
      }
      return undefined;
    },

    /** Detect direct references without attempting to parse or execute shell code. */
    references(sessionId, command) {
      if (typeof command !== 'string') return false;
      for (const entry of entries.values()) {
        if (entry.sessionId === sessionId && (command.includes(entry.path)
            || command.includes(entry.path.replaceAll('\\', '/')))) return true;
      }
      return false;
    },

    /** Recognize a locator only when it belongs to this session's live catalog. */
    hasPath(sessionId, path) {
      const target = resolve(path);
      return [...entries.values()].some(entry => entry.sessionId === sessionId && entry.path === target);
    },
  };
}

async function readEntry(entry) {
  try {
    const info = await lstat(entry.path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.bytes
      || info.dev !== entry.dev || info.ino !== entry.ino) return undefined;
    const handle = await open(entry.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== entry.bytes || opened.dev !== entry.dev || opened.ino !== entry.ino) return undefined;
      const buffer = Buffer.alloc(entry.bytes);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (bytesRead === 0) return undefined;
        offset += bytesRead;
      }
      return createHash('sha256').update(buffer).digest('hex') === entry.digest ? buffer : undefined;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ELOOP') return undefined;
    throw error;
  }
}
