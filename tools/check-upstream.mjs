#!/usr/bin/env node
// Answer "did upstream change?" without touching the published tree.
//
//   node tools/check-upstream.mjs            compare against upstream.json
//   node tools/check-upstream.mjs --json     machine-readable, for scripts
//
// Exit codes: 0 = up to date, 10 = a new build is available, 1 = error.
//
// The comparison is on payload hashes, not commits, so a README edit does not
// look like a new skill release.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { readArchive } from './lib/pyinstaller.mjs';
import { sha256 } from './lib/skills.mjs';
import { fetchCommit, findExecutables, remoteHead } from './lib/upstream.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SEEN = path.join(ROOT, '.upstream-seen.json');

function fail(message) {
  console.error(`check-upstream: ${message}`);
  process.exit(1);
}

function main() {
  const asJson = process.argv.includes('--json');
  const recordPath = path.join(ROOT, 'upstream.json');
  if (!fs.existsSync(recordPath)) fail('upstream.json is missing');
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));

  const head = remoteHead();
  const knownCommit = record.source?.commit;
  const seen = readSeen();

  if (head === knownCommit) {
    report({ status: 'current', head, known: knownCommit, version: record.version }, asJson);
    return;
  }
  // A commit whose payloads were already proven identical. Remembering it keeps
  // a repository that commits README edits from costing a 20 MB fetch every run.
  if (seen[head] && !process.argv.includes('--force')) {
    report(
      { status: 'same-payload', head, known: knownCommit ?? null, version: record.version, payloads: seen[head], cached: true },
      asJson,
    );
    return;
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'haiou-upstream-'));
  let exes;
  try {
    fetchCommit(head, path.join(work, 'repo'));
    exes = findExecutables(path.join(work, 'repo'));
  } catch (err) {
    fs.rmSync(work, { recursive: true, force: true });
    fail(err.message);
  }

  if (exes.length === 0) {
    fs.rmSync(work, { recursive: true, force: true });
    fail('upstream has no executable at this commit');
  }

  const newest = exes[0];
  const outer = readArchive(fs.readFileSync(newest));
  const pkg = outer.files.get('runtime/.core/payload.pkg');
  const xz = outer.files.get('runtime/.core/specialist-skills.tar.xz');
  fs.rmSync(work, { recursive: true, force: true });

  if (!pkg || !xz) fail('the newest executable has no skill payload');

  const current = {
    'payload.pkg': sha256(pkg),
    'specialist-skills.tar.xz': sha256(xz),
  };
  const before = record.payloads ?? {};
  const changed = Object.keys(current).filter((k) => before[k]?.sha256 !== current[k]);

  if (changed.length === 0) writeSeen(head, current);

  report(
    {
      status: changed.length ? 'behind' : 'same-payload',
      head,
      known: knownCommit ?? null,
      version: record.version,
      exe: path.basename(newest),
      changed,
      payloads: current,
    },
    asJson,
  );
}

function readSeen() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SEEN, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Keep the file small: only the last few commits are worth remembering.
function writeSeen(head, payloads) {
  const seen = readSeen();
  seen[head] = payloads;
  const recent = Object.keys(seen).slice(-20);
  const trimmed = {};
  for (const key of recent) trimmed[key] = seen[key];
  fs.writeFileSync(SEEN, `${JSON.stringify(trimmed, null, 2)}\n`);
}

function report(info, asJson) {
  if (asJson) {
    console.log(JSON.stringify(info, null, 2));
  } else if (info.status === 'current') {
    console.log(`check-upstream: up to date at ${info.head.slice(0, 8)} (version ${info.version})`);
  } else if (info.status === 'same-payload') {
    console.log(`check-upstream: upstream moved to ${info.head.slice(0, 8)} but the skill payload is unchanged`);
    console.log('check-upstream: nothing to rebuild');
  } else {
    console.log(`check-upstream: new build available`);
    console.log(`  commit  ${info.head.slice(0, 8)}  (was ${String(info.known).slice(0, 8)})`);
    console.log(`  exe     ${info.exe}`);
    console.log(`  changed ${info.changed.join(', ')}`);
    console.log('  run: node tools/build.mjs --from-release');
  }

  if (info.status === 'behind') process.exitCode = 10;
}

main();
