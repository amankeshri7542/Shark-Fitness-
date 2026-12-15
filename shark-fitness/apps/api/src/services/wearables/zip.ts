import { createInflateRaw } from 'node:zlib';

/**
 * A deliberately small zip reader for wearable exports (S08).
 *
 * It finds one named entry through the central directory and streams it out,
 * counting bytes as they inflate. That is the whole defence against a zip
 * bomb: nothing trusts the sizes the archive declares, and inflation stops the
 * moment the output passes the cap, before the next chunk is allocated.
 *
 * What it refuses, rather than half-supports: zip64 archives, encrypted
 * entries, compression other than stored or deflate, archives with more than
 * MAX_ENTRIES entries, and any offset that points outside the file. Nothing is
 * written to disk by this module, so entry names (`../../etc/passwd`) are only
 * ever compared, never used as paths.
 */

export class WearableFileError extends Error {
  constructor(
    readonly code: 'WRONG_FILE' | 'TOO_LARGE' | 'UNSAFE_XML' | 'UNREADABLE' | 'NO_DATA' | 'TOO_MANY_RECORDS',
    message: string,
  ) {
    super(message);
  }
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_ENTRIES = 5_000;

export interface ZipEntry {
  name: string;
  method: number;
  compressed: Buffer;
}

export function looksLikeZip(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.readUInt32LE(0) === LOCAL_SIGNATURE;
}

function unreadable(): WearableFileError {
  return new WearableFileError('UNREADABLE', 'That archive could not be read.');
}

/** The first entry whose name passes `pick`, or null when none does. */
export function findZipEntry(bytes: Buffer, pick: (name: string) => boolean): ZipEntry | null {
  // The end-of-central-directory record sits in the last 22 bytes plus at most
  // a 64 KB comment.
  const floor = Math.max(0, bytes.length - (22 + 0xffff));
  let eocd = -1;
  for (let at = bytes.length - 22; at >= floor; at -= 1) {
    if (bytes.readUInt32LE(at) === EOCD_SIGNATURE) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw unreadable();

  const entries = bytes.readUInt16LE(eocd + 10);
  const directorySize = bytes.readUInt32LE(eocd + 12);
  const directoryOffset = bytes.readUInt32LE(eocd + 16);
  if (entries === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new WearableFileError('UNREADABLE', 'That archive uses a format this importer does not read (zip64).');
  }
  if (entries > MAX_ENTRIES) throw new WearableFileError('TOO_LARGE', 'That archive holds too many files.');
  if (directoryOffset + directorySize > bytes.length) throw unreadable();

  let at = directoryOffset;
  for (let index = 0; index < entries; index += 1) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw unreadable();
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const compressedSize = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const localOffset = bytes.readUInt32LE(at + 42);
    if (at + 46 + nameLength > bytes.length) throw unreadable();
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extraLength + commentLength;

    if (!pick(name)) continue;
    if (flags & 0x1) throw new WearableFileError('UNREADABLE', 'That archive is encrypted.');
    if (method !== 0 && method !== 8) throw new WearableFileError('UNREADABLE', 'That archive uses a compression this importer does not read.');
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) throw unreadable();
    const dataStart = localOffset + 30 + bytes.readUInt16LE(localOffset + 26) + bytes.readUInt16LE(localOffset + 28);
    if (dataStart + compressedSize > bytes.length) throw unreadable();
    return { name, method, compressed: bytes.subarray(dataStart, dataStart + compressedSize) };
  }
  return null;
}

/**
 * Stream an entry's bytes to `onChunk`, refusing once more than `maxBytes`
 * have come out. Resolves with the number of bytes produced.
 */
export function inflateEntry(entry: ZipEntry, maxBytes: number, onChunk: (chunk: Buffer) => void): Promise<number> {
  if (entry.method === 0) {
    if (entry.compressed.length > maxBytes) return Promise.reject(tooLarge());
    for (let at = 0; at < entry.compressed.length; at += 64 * 1024) onChunk(entry.compressed.subarray(at, at + 64 * 1024));
    return Promise.resolve(entry.compressed.length);
  }
  return new Promise((resolve, reject) => {
    const inflate = createInflateRaw({ chunkSize: 64 * 1024 });
    let produced = 0;
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      inflate.destroy();
      reject(error);
    };
    inflate.on('data', (chunk: Buffer) => {
      if (settled) return;
      produced += chunk.length;
      if (produced > maxBytes) {
        fail(tooLarge());
        return;
      }
      try {
        onChunk(chunk);
      } catch (error) {
        fail(error instanceof Error ? error : unreadable());
      }
    });
    inflate.on('error', () => fail(unreadable()));
    inflate.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(produced);
    });
    inflate.end(entry.compressed);
  });
}

function tooLarge(): WearableFileError {
  return new WearableFileError('TOO_LARGE', 'That export unpacks to more than this importer accepts.');
}
