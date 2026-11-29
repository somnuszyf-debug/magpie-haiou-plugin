// Minimal zip reader driven by the central directory, so that entries written
// with a data descriptor or zip64 still resolve. Stored and deflate only, which
// is all the Seagull payload uses.

import zlib from 'node:zlib';

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;

function findEocd(buf) {
  const floor = Math.max(0, buf.length - 66_000);
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === EOCD) return i;
  }
  throw new Error('no zip end-of-central-directory record');
}

export function readZip(buf) {
  const eocd = findEocd(buf);
  let count = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  // zip64: the 32-bit fields are saturated and a real record sits before the locator.
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    const locator = eocd - 20;
    if (locator >= 0 && buf.readUInt32LE(locator) === EOCD64_LOCATOR) {
      const at = Number(buf.readBigUInt64LE(locator + 8));
      if (buf.readUInt32LE(at) === EOCD64) {
        count = Number(buf.readBigUInt64LE(at + 32));
        cdSize = Number(buf.readBigUInt64LE(at + 40));
        cdOffset = Number(buf.readBigUInt64LE(at + 48));
      }
    }
  }

  const files = new Map();
  let off = cdOffset;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== CENTRAL) throw new Error(`bad central header at ${off}`);
    const method = buf.readUInt16LE(off + 10);
    const compressedLength = buf.readUInt32LE(off + 20);
    const rawLength = buf.readUInt32LE(off + 24);
    const nameLength = buf.readUInt16LE(off + 28);
    const extraLength = buf.readUInt16LE(off + 30);
    const commentLength = buf.readUInt16LE(off + 32);
    const localOffset = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLength);

    const localNameLength = buf.readUInt16LE(localOffset + 26);
    const localExtraLength = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buf.subarray(dataStart, dataStart + compressedLength);

    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`unsupported compression method ${method} for ${name}`);

    if (data.length !== rawLength) {
      throw new Error(`size mismatch for ${name}: ${data.length} != ${rawLength}`);
    }

    if (name.endsWith('/')) continue;
    files.set(name, data);
    off += 46 + nameLength + extraLength + commentLength;
  }

  return files;
}
