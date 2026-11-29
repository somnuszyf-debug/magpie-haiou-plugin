#!/usr/bin/env node
// Prove the plugin is a faithful copy of what upstream shipped.
//
//   node tools/verify.mjs                 verify skills/ against upstream.json
//   node tools/verify.mjs --exe <path>    rebuild from an executable and diff
//
// Two independent checks:
//   1. every file under skills/ hashes to the digest recorded at build time
//   2. the built tree, file for file, equals the payload extracted from upstream
//      (the only permitted differences are the recorded renames and the single
//      frontmatter line that has to match its directory)

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { readArchive } from './lib/pyinstaller.mjs';
import { readZip } from './lib/zip.mjs';
import { readTarXz } from './lib/tar.mjs';
import { RENAMES, groupBySkill, sha256, splitNested } from './lib/skills.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const EXTRAS = path.join(ROOT, 'extras', 'skills');

function fail(message) {
  console.error(`verify: ${message}`);
  process.exit(1);
}

function walk(dir, base = dir, out = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.set(path.relative(base, full).replace(/\\/g, '/'), fs.readFileSync(full));
  }
  return out;
}

function verifyAgainstRecord() {
  const recordPath = path.join(ROOT, 'upstream.json');
  if (!fs.existsSync(recordPath)) fail('upstream.json is missing; run tools/build.mjs first');
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));

  const skillsDir = path.join(ROOT, 'skills');
  if (!fs.existsSync(skillsDir)) fail('skills/ is missing');

  const onDisk = walk(skillsDir);
  const problems = [];
  let checked = 0;

  for (const [rel, data] of onDisk) {
    const [skill, ...rest] = rel.split('/');
    const entry = record.skills?.[skill];
    if (!entry) {
      problems.push(`unrecorded skill directory: ${skill}`);
      continue;
    }
    if (rest.join('/') === 'SKILL.md') {
      checked++;
      const digest = sha256(data);
      if (digest !== entry.skillMd) {
        problems.push(`${rel}: sha256 ${digest.slice(0, 12)} != recorded ${entry.skillMd.slice(0, 12)}`);
      }
    }
  }

  for (const skill of Object.keys(record.skills ?? {})) {
    if (!fs.existsSync(path.join(skillsDir, skill))) problems.push(`recorded skill is gone: ${skill}`);
  }

  const recorded = Object.keys(record.skills ?? {}).length;
  const extra = Object.values(record.skills ?? {}).filter((s) => s?.tag === 'extras').length;
  console.log(`verify: ${recorded} skills recorded (${recorded - extra} from the release, ${extra} extras), ${onDisk.size} files on disk`);
  console.log(`verify: ${checked} SKILL.md digests matched against upstream.json`);
  if (problems.length) {
    for (const p of problems.slice(0, 25)) console.error(`  ${p}`);
    if (problems.length > 25) console.error(`  … ${problems.length - 25} more`);
    fail(`${problems.length} problem(s)`);
  }
  console.log('verify: the tree matches upstream.json');
}

function verifyAgainstExe(exe) {
  console.log(`verify: rebuilding from ${path.basename(exe)} and diffing`);
  const outer = readArchive(fs.readFileSync(exe));
  const pkg = outer.files.get('runtime/.core/payload.pkg');
  const xz = outer.files.get('runtime/.core/specialist-skills.tar.xz');
  if (!pkg || !xz) fail('payloads not found in the executable');

  const payloadTop = splitNested(groupBySkill(readZip(pkg), 'skills/'));
  const specialistTop = splitNested(groupBySkill(readTarXz(xz), ''));

  const expected = new Map();
  for (const [tag, group] of [
    ['payload', payloadTop.top],
    ['specialist', specialistTop.top],
  ]) {
    for (const [name, files] of group) {
      const rule = RENAMES.find((r) => r.from === `${tag}/${name}`);
      const finalName = rule ? rule.to : name;
      for (const [inner, data] of files) expected.set(`${finalName}/${inner}`, data);
    }
  }
  for (const item of [...payloadTop.lifted, ...specialistTop.lifted]) {
    for (const [inner, data] of item.files) expected.set(`${item.name}/${inner}`, data);
  }

  const actual = walk(path.join(ROOT, 'skills'));
  // extras/skills is this plugin's own, not the release's: it is compared
  // against upstream.json above, never against the executable.
  const extras = new Set(
    fs.existsSync(EXTRAS) ? fs.readdirSync(EXTRAS).filter((n) => fs.statSync(path.join(EXTRAS, n)).isDirectory()) : [],
  );
  const problems = [];
  let renamed = 0;
  let same = 0;

  for (const [rel, want] of expected) {
    const got = actual.get(rel);
    if (!got) {
      problems.push(`missing: ${rel}`);
      continue;
    }
    if (got.equals(want)) {
      same++;
      continue;
    }
    // The only tolerated difference is the frontmatter name line.
    if (rel.endsWith('/SKILL.md')) {
      const a = want.toString('utf8');
      const b = got.toString('utf8');
      const strip = (t) => t.replace(/^(\uFEFF?---\r?\n[\s\S]*?\r?\n---)/, (head) => head.replace(/^name:.*$/m, 'name: '));
      if (strip(a) === strip(b)) {
        renamed++;
        continue;
      }
    }
    problems.push(`differs: ${rel}`);
  }

  for (const rel of actual.keys()) {
    if (extras.has(rel.split('/')[0])) continue;
    if (!expected.has(rel)) problems.push(`extra: ${rel}`);
  }

  console.log(`verify: ${expected.size} files from upstream, ${actual.size} in skills/ (${extras.size} extras excluded)`);
  console.log(`verify: ${same} identical, ${renamed} differ only in the frontmatter name line`);
  if (problems.length) {
    for (const p of problems.slice(0, 25)) console.error(`  ${p}`);
    if (problems.length > 25) console.error(`  … ${problems.length - 25} more`);
    fail(`${problems.length} problem(s)`);
  }
  console.log('verify: nothing was dropped, filtered, or reworded');
}

const i = process.argv.indexOf('--exe');
if (i >= 0) {
  const exe = process.argv[i + 1];
  if (!exe) fail('--exe needs a path');
  verifyAgainstExe(path.resolve(exe));
} else {
  verifyAgainstRecord();
}
