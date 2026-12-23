// A ZIP archive written as it is read: every file goes out as soon as it is compressed, so an archive of any size takes no
// memory and no room on the disk. Sizes and checksums follow each file (the "data descriptor" of the format), which is why
// even what is not worth compressing is written as deflate, at level 0: a plain stored file could not be read that way.
import { pipeline } from "node:stream/promises";
import { constants, crc32, createDeflateRaw } from "node:zlib";

export interface ZipFile {
  /** Its path in the archive, `/` between the parts. */
  readonly name: string;
  readonly modifiedAt?: number;
  /** Off for what is compressed already (pictures, videos): it would only take time. */
  readonly compress?: boolean;
  readonly content: string | AsyncIterable<Buffer | string>;
}

const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;
/** Sizes after the content (bit 3), names in UTF-8 (bit 11). */
const FLAGS = 0x0808;
const DEFLATE = 8;
const VERSION = 45;
/** Made on Unix, a regular file its owner reads and writes and others read. */
const MADE_BY = (3 << 8) | VERSION;
const FILE_MODE = (0o100644 << 16) >>> 0;
const CHUNK_BYTES = 64 * 1024;

/** Text that comes line by line, put together: each buffer costs a trip to another thread to compress. */
async function* inBuffers(parts: Iterable<string> | AsyncIterable<Buffer | string>): AsyncGenerator<Buffer, void, undefined> {
  let text = "";
  for await (const part of parts) {
    if (typeof part === "string") text += part;
    if (text && (typeof part !== "string" || text.length >= CHUNK_BYTES)) {
      yield Buffer.from(text);
      text = "";
    }
    if (typeof part !== "string") yield part;
  }
  if (text) yield Buffer.from(text);
}

/** The files as one ZIP, in chunks. Stopping early (`return`) stops the file being read. */
export async function* zip(files: AsyncIterable<ZipFile>): AsyncGenerator<Buffer, void, undefined> {
  const directory: Buffer[] = [];
  let offset = 0;
  for await (const file of files) {
    const name = Buffer.from(file.name);
    const time = dosTime(file.modifiedAt ?? Date.now());
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(FLAGS, 6);
    header.writeUInt16LE(DEFLATE, 8);
    header.writeUInt32LE(time, 10);
    header.writeUInt16LE(name.length, 26);
    yield Buffer.concat([header, name]);

    let crc = 0;
    let size = 0;
    let packed = 0;
    const counted = async function* () {
      for await (const chunk of inBuffers(typeof file.content === "string" ? [file.content] : file.content)) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        yield chunk;
      }
    };
    for await (const chunk of deflated(counted(), file.compress ?? true)) {
      packed += chunk.length;
      yield chunk;
    }
    // Readers take the sizes after a file as 32 bits unless told otherwise before it, when nobody knows them yet.
    if (size > MAX_32 || packed > MAX_32) throw new Error(`${file.name} is too large for the archive`);
    const trailer = Buffer.alloc(16);
    trailer.writeUInt32LE(0x08074b50, 0);
    trailer.writeUInt32LE(crc, 4);
    trailer.writeUInt32LE(packed, 8);
    trailer.writeUInt32LE(size, 12);
    yield trailer;

    directory.push(directoryEntry({ name, time, crc, packed, size, offset }));
    offset += header.length + name.length + packed + trailer.length;
  }
  yield* directory;
  yield directoryEnd(
    directory.length,
    directory.reduce((sum, entry) => sum + entry.length, 0),
    offset,
  );
}

async function* deflated(source: AsyncIterable<Buffer>, compress: boolean): AsyncGenerator<Buffer, void, undefined> {
  const deflate = createDeflateRaw({ level: compress ? 6 : constants.Z_NO_COMPRESSION, chunkSize: CHUNK_BYTES });
  // An error of the source comes out of `deflate`; stopping early ends the source with it.
  const fed = pipeline(source, deflate).catch(() => undefined);
  try {
    yield* deflate as AsyncIterable<Buffer>;
  } finally {
    deflate.destroy();
    await fed;
  }
}

interface DirectoryEntry {
  readonly name: Buffer;
  readonly time: number;
  readonly crc: number;
  readonly packed: number;
  readonly size: number;
  readonly offset: number;
}

function directoryEntry({ name, time, crc, packed, size, offset }: DirectoryEntry): Buffer {
  // Where a file starts takes 64 bits once the archive is past 4 GB.
  const far = offset >= MAX_32;
  const extra = Buffer.alloc(far ? 12 : 0);
  if (far) {
    extra.writeUInt16LE(1, 0);
    extra.writeUInt16LE(8, 2);
    extra.writeBigUInt64LE(BigInt(offset), 4);
  }
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(MADE_BY, 4);
  entry.writeUInt16LE(far ? VERSION : 20, 6);
  entry.writeUInt16LE(FLAGS, 8);
  entry.writeUInt16LE(DEFLATE, 10);
  entry.writeUInt32LE(time, 12);
  entry.writeUInt32LE(crc, 16);
  entry.writeUInt32LE(packed, 20);
  entry.writeUInt32LE(size, 24);
  entry.writeUInt16LE(name.length, 28);
  entry.writeUInt16LE(extra.length, 30);
  entry.writeUInt32LE(FILE_MODE, 38);
  entry.writeUInt32LE(far ? MAX_32 : offset, 42);
  return Buffer.concat([entry, name, extra]);
}

function directoryEnd(count: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(count, MAX_16), 8);
  end.writeUInt16LE(Math.min(count, MAX_16), 10);
  end.writeUInt32LE(Math.min(size, MAX_32), 12);
  end.writeUInt32LE(Math.min(offset, MAX_32), 16);
  if (count < MAX_16 && size < MAX_32 && offset < MAX_32) return end;
  const large = Buffer.alloc(56 + 20);
  large.writeUInt32LE(0x06064b50, 0);
  large.writeBigUInt64LE(44n, 4);
  large.writeUInt16LE(MADE_BY, 12);
  large.writeUInt16LE(VERSION, 14);
  large.writeBigUInt64LE(BigInt(count), 24);
  large.writeBigUInt64LE(BigInt(count), 32);
  large.writeBigUInt64LE(BigInt(size), 40);
  large.writeBigUInt64LE(BigInt(offset), 48);
  large.writeUInt32LE(0x07064b50, 56);
  large.writeBigUInt64LE(BigInt(offset + size), 64);
  large.writeUInt32LE(1, 72);
  return Buffer.concat([large, end]);
}

/** The time in the format's own shape (the clock of the server's machine, two seconds apart), date in the high half. */
function dosTime(ms: number): number {
  const d = new Date(ms);
  const date = (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return ((date << 16) | (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) >>> 0;
}
