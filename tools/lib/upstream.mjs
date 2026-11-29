// Talk to the upstream Seagull repository.
//
// The repository ships only Windows executables, so "is there a new version" is
// answered by hashing the two payloads inside the newest executable rather than
// by reading a tag or a changelog. The payload hashes move only when the skills
// actually change, which makes them a better signal than the commit id (upstream
// also commits README edits and duplicate folders).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const UPSTREAM_REPO = 'https://github.com/haiou-666/Haiou-workshop';

// Release executables are ~20 MB, so they are cached outside the plugin folder:
// Magpie copies a plugin's whole directory into the library on import.
export function releaseDir() {
  if (process.env.HAIOU_RELEASE_DIR) return path.resolve(process.env.HAIOU_RELEASE_DIR);
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
      : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'haiou-magpie', 'upstream');
}

function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
}

export function remoteHead(repo = UPSTREAM_REPO) {
  const out = git(['ls-remote', repo, 'HEAD']);
  const [sha] = out.split(/\s+/);
  if (!sha) throw new Error(`could not read HEAD of ${repo}`);
  return sha;
}

// A shallow fetch of one commit: enough to read the executables, small enough to
// run on every check.
export function fetchCommit(sha, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  git(['init', '--quiet'], { cwd: dest });
  git(['remote', 'add', 'origin', UPSTREAM_REPO], { cwd: dest });
  git(['fetch', '--quiet', '--depth', '1', 'origin', sha], { cwd: dest });
  git(['checkout', '--quiet', 'FETCH_HEAD'], { cwd: dest });
  return dest;
}

// Upstream keeps the same release twice (a folder and a zip of it), so pick the
// executable with the newest mtime and, on a tie, the largest.
export function findExecutables(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) out.push(full);
    }
  };
  walk(dir);
  out.sort((a, b) => {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    return sb.size - sa.size || sb.mtimeMs - sa.mtimeMs;
  });
  return out;
}
