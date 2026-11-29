#!/usr/bin/env node
// Prove the update check and the tree check work, without touching the library.
//
//   node tools/selftest.mjs
//
// Exit code 0 means every check behaved as documented.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RECORD = path.join(ROOT, 'upstream.json');
const SEEN = path.join(ROOT, '.upstream-seen.json');

let failed = 0;

function check(name, ok, detail = '') {
  const mark = ok ? 'ok  ' : 'FAIL';
  console.log(`selftest: ${mark} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed++;
}

function run(script, args = []) {
  const out = spawnSync(process.execPath, [path.join(ROOT, 'tools', script), ...args], {
    encoding: 'utf8',
    cwd: ROOT,
  });
  return { code: out.status, out: `${out.stdout}${out.stderr}` };
}

function parseJson(text) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

// check-plugin compares an installed copy against a published one. A folder
// holding an upstream.json is a valid "published copy", so the three states can
// be produced without a network or a second repository.
function checkPluginStates(original) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haiou-published-'));
  try {
    const base = JSON.parse(original.toString('utf8'));
    const published = path.join(dir, 'upstream.json');

    fs.writeFileSync(published, `${JSON.stringify(base, null, 2)}\n`);
    const same = run('check-plugin.mjs', ['--repo', dir, '--json']);
    const sameJson = parseJson(same.out);
    check(
      'an identical published copy answers "current"',
      same.code === 0 && sameJson?.status === 'current',
      sameJson ? `status=${sameJson.status}` : same.out.slice(-300),
    );

    const newer = JSON.parse(JSON.stringify(base));
    newer.version = `${base.version}+newer`;
    newer.source = { ...(newer.source || {}), commit: '1111111111111111111111111111111111111111' };
    newer.payloads = {
      ...(newer.payloads || {}),
      'payload.pkg': { bytes: 1, sha256: 'deadbeef'.repeat(8) },
    };
    fs.writeFileSync(published, `${JSON.stringify(newer, null, 2)}\n`);
    const behind = run('check-plugin.mjs', ['--repo', dir, '--json']);
    const behindJson = parseJson(behind.out);
    check(
      'a changed payload answers "behind" with exit 10',
      behind.code === 10 && behindJson?.status === 'behind' && behindJson?.changed?.includes('payload.pkg'),
      behindJson ? `status=${behindJson.status} exit=${behind.code}` : behind.out.slice(-300),
    );

    // A rebuilt plugin whose payloads are unchanged still counts as newer when
    // a SKILL.md hash moved.
    const edited = JSON.parse(JSON.stringify(base));
    const firstSkill = Object.keys(edited.skills || {})[0];
    if (firstSkill) edited.skills[firstSkill].skillMd = 'f'.repeat(64);
    fs.writeFileSync(published, `${JSON.stringify(edited, null, 2)}\n`);
    const skillOnly = run('check-plugin.mjs', ['--repo', dir, '--json']);
    const skillJson = parseJson(skillOnly.out);
    check(
      'an edited SKILL.md alone still answers "behind"',
      skillOnly.code === 10 && skillJson?.edited?.length === 1,
      skillJson ? `edited=${skillJson.edited?.length} exit=${skillOnly.code}` : skillOnly.out.slice(-300),
    );

    const unknown = run('check-plugin.mjs', ['--repo', 'none', '--json']);
    const unknownJson = parseJson(unknown.out);
    check(
      'no repository answers "unknown" without failing',
      unknown.code === 0 && unknownJson?.status === 'unknown',
      unknownJson ? `status=${unknownJson.status}` : unknown.out.slice(-300),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const original = fs.readFileSync(RECORD);
  const seenBefore = fs.existsSync(SEEN) ? fs.readFileSync(SEEN) : null;

  try {
    // 1. The published tree matches its own manifest.
    const verify = run('verify.mjs');
    check('the skill tree matches upstream.json', verify.code === 0, verify.code === 0 ? '' : verify.out.slice(-400));

    // 2. A commit that is not the recorded one but whose payloads were already
    //    proven identical must answer from the cache, not download 20 MB.
    const record = JSON.parse(original.toString('utf8'));
    const realCommit = record.source.commit;
    const fakeCommit = '0000000000000000000000000000000000000000';
    record.source.commit = fakeCommit;
    fs.writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`);
    fs.writeFileSync(SEEN, `${JSON.stringify({ [realCommit]: record.payloads }, null, 2)}\n`);

    const cached = run('check-upstream.mjs', ['--json']);
    let parsed = null;
    try {
      parsed = JSON.parse(cached.out.slice(cached.out.indexOf('{')));
    } catch {
      parsed = null;
    }
    check(
      'a known-identical commit is answered from the cache',
      cached.code === 0 && parsed?.status === 'same-payload' && parsed?.cached === true,
      parsed ? `status=${parsed.status} cached=${parsed.cached}` : cached.out.slice(-300),
    );

    // 3. The recorded commit short-circuits before any network call.
    record.source.commit = realCommit;
    fs.writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`);
    const fast = run('check-upstream.mjs', ['--json']);
    let fastParsed = null;
    try {
      fastParsed = JSON.parse(fast.out.slice(fast.out.indexOf('{')));
    } catch {
      fastParsed = null;
    }
    check(
      'the recorded commit answers "current"',
      fast.code === 0 && fastParsed?.status === 'current',
      fastParsed ? `status=${fastParsed.status}` : fast.out.slice(-300),
    );

    // 4. The second question: is the installed copy older than the published one?
    checkPluginStates(original);
  } finally {
    fs.writeFileSync(RECORD, original);
    if (seenBefore) fs.writeFileSync(SEEN, seenBefore);
    else fs.rmSync(SEEN, { force: true });
  }

  console.log('');
  if (failed) {
    console.log(`selftest: ${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('selftest: all checks passed');
}

main();
