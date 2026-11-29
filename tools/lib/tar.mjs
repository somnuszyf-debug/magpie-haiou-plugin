// tar.xz reader.
//
// Upstream keeps specialist-skills.tar.xz. Node's zlib has no xz decoder, so
// hand the archive to the system `tar` (bsdtar ships with Windows 10+, macOS and
// every Linux) and walk the extracted tree. Every path is checked before use, so
// an archive cannot write outside the temporary directory.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function assertInside(root, rel) {
  const normalized = rel.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`absolute path in archive: ${rel}`);
  }
  if (normalized.split('/').includes('..')) {
    throw new Error(`path traversal in archive: ${rel}`);
  }
  const full = path.resolve(root, normalized);
  if (!full.startsWith(path.resolve(root) + path.sep)) {
    throw new Error(`path escapes the extraction root: ${rel}`);
  }
  return full;
}

export function readTarXz(buf) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'haiou-tar-'));
  const archive = path.join(work, 'payload.tar.xz');
  const out = path.join(work, 'out');
  fs.mkdirSync(out);
  fs.writeFileSync(archive, buf);

  try {
    execFileSync('tar', ['-xf', archive, '-C', out], { stdio: 'pipe' });
  } catch (err) {
    const detail = err.stderr ? err.stderr.toString().trim() : err.message;
    throw new Error(`tar could not unpack specialist-skills.tar.xz: ${detail}`);
  }

  const files = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(out, full).replace(/\\/g, '/');
        assertInside(out, rel);
        files.set(rel, fs.readFileSync(full));
      }
    }
  };
  walk(out);

  fs.rmSync(work, { recursive: true, force: true });
  return files;
}
