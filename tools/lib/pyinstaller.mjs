// PyInstaller onefile reader.
//
// Upstream (github.com/haiou-666/Haiou-workshop) ships only Windows executables.
// The skill payload lives inside them as an appended PyInstaller archive, so the
// only way to follow upstream is to read that archive directly.
//
// Cookie layout (PyInstaller 5.x / 6.x, big-endian):
//   0  magic          8 bytes  4d 45 49 0c 0b 0a 0b 0e
//   8  packageLength  4
//  12  tocOffset      4   (relative to archive start)
//  16  tocLength      4
//  20  pyVersion      4
//  24  pythonLibName 64
//
// pkgLength counts the cookie itself, so the archive begins 88 bytes later than
// a naive `cookie - pkgLength`.
//
// TOC entry:
//   0  entryLength    4
//   4  dataOffset     4   (relative to archive start)
//   8  compressedLen  4
//  12  rawLength      4
//  16  compressFlag   1   (1 = zlib deflate)
//  17  typeCode       1
//  18  name           entryLength - 18 bytes

import zlib from 'node:zlib';

const MAGIC = Buffer.from([0x4d, 0x45, 0x49, 0x0c, 0x0b, 0x0a, 0x0b, 0x0e]);
const COOKIE_SIZE = 88;

export function readArchive(buf) {
  const cookie = buf.lastIndexOf(MAGIC);
  if (cookie < 0) throw new Error('no PyInstaller cookie (not a onefile executable?)');

  const packageLength = buf.readUInt32BE(cookie + 8);
  const tocOffset = buf.readUInt32BE(cookie + 12);
  const tocLength = buf.readUInt32BE(cookie + 16);
  const pyVersion = buf.readUInt32BE(cookie + 20);
  const start = cookie - packageLength + COOKIE_SIZE;

  if (start < 0) throw new Error('cookie points past the start of the file');
  if (start + tocOffset + tocLength > cookie) throw new Error('toc runs past the cookie');

  const entries = [];
  let off = start + tocOffset;
  const tocEnd = off + tocLength;
  while (off < tocEnd) {
    const entryLength = buf.readUInt32BE(off);
    if (entryLength < 18) throw new Error(`bad toc entry length at ${off}`);
    const dataOffset = buf.readUInt32BE(off + 4);
    const compressedLength = buf.readUInt32BE(off + 8);
    const compressFlag = buf[off + 16];
    const typeCode = String.fromCharCode(buf[off + 17]);
    const name = buf
      .subarray(off + 18, off + entryLength)
      .toString('utf8')
      .replace(/\0+$/, '')
      .trim();
    entries.push({ name, dataOffset, compressedLength, compressFlag, typeCode });
    off += entryLength;
  }

  const files = new Map();
  for (const e of entries) {
    const from = start + e.dataOffset;
    const raw = buf.subarray(from, from + e.compressedLength);
    if (raw.length !== e.compressedLength) throw new Error(`truncated entry ${e.name}`);
    if (e.typeCode === 'z') continue;
    let data = raw;
    if (e.compressFlag === 1) {
      try {
        data = zlib.inflateSync(raw);
      } catch (err) {
        throw new Error(`cannot inflate ${e.name}: ${err.message}`);
      }
    }
    files.set(e.name.replace(/\\/g, '/'), Buffer.from(data));
  }

  return { files, pyVersion, packageLength, entryCount: entries.length };
}
