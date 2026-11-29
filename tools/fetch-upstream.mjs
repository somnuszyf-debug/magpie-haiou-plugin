#!/usr/bin/env node
// Put the newest upstream release executable where build.mjs --from-release
// looks for it, and print the commit it came from.
//
//   node tools/fetch-upstream.mjs               HEAD of the upstream repo
//   node tools/fetch-upstream.mjs --commit <sha>
//
// Output: dist/upstream/<exe>  and a JSON line with { commit, exe, bytes, sha256 }

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { sha256 } from './lib/skills.mjs';
import { fetchCommit, findExecutables, releaseDir, remoteHead } from './lib/upstream.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function fail(message) {
  console.error(`fetch-upstream: ${message}`);
  process.exit(1);
}

const commit = arg('commit') ?? remoteHead();
if (commit === true) fail('--commit needs a sha');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'haiou-fetch-'));
const outDir = releaseDir();

try {
  console.log(`fetch-upstream: fetching ${commit.slice(0, 8)}`);
  fetchCommit(commit, path.join(work, 'repo'));
  const exes = findExecutables(path.join(work, 'repo'));
  if (exes.length === 0) fail('this commit has no executable');

  const newest = exes[0];
  fs.mkdirSync(outDir, { recursive: true });
  // Clear older executables so build.mjs cannot pick the wrong one.
  for (const name of fs.readdirSync(outDir)) {
    if (name.toLowerCase().endsWith('.exe')) fs.rmSync(path.join(outDir, name), { force: true });
  }
  const dest = path.join(outDir, path.basename(newest));
  fs.copyFileSync(newest, dest);

  const bytes = fs.readFileSync(dest);
  console.log(
    JSON.stringify({
      commit,
      exe: path.basename(dest),
      bytes: bytes.length,
      sha256: sha256(bytes),
    }),
  );
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
