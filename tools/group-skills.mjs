#!/usr/bin/env node
// Give every skill this plugin owns ONE heading on the Library page, with its
// name-prefix parts kept underneath it, so the whole plugin can be ticked once
// and handed to any agent.
//
// Two ways, and the default is the one that survives a Magpie update:
//
// 1. by source (default). Magpie splits a big group into parts only when the
//    group is a repository's; a group of the user's is drawn flat
//    (assets/plugins/library/client.js: `g.parts = g.mine ? null : partsOf(g)`).
//    Every skill here came from one repository, so each record gets
//    "from": "<owner/repo>" and the exclusive user group is dropped: the page then
//    draws one group with that heading, split into competition / ctf / hunt /
//    offensive / … by the name prefixes, each part with its own "All" and its
//    own agent chips, and the heading's chips give every one of them at once.
//    This is only library.json data: no Magpie file is patched, and an update
//    keeps it.
// 2. exclusive (--exclusive). One entry in "skillGroups". The heading can be
//    named anything ("haiou"), but a skill of the user's group is drawn flat
//    (no parts) and is taken out of the group by source, so the 10 parts are
//    gone and the heading is one flat list of 334 rows.
//
//   node tools/group-skills.mjs --lib <library.json> [--plugin magpie-haiou-plugin]
//                                [--repo owner/repo]
//   node tools/group-skills.mjs --lib <library.json> --exclusive [--group haiou]
//   node tools/group-skills.mjs --lib <library.json> --remove
//
// --remove takes both away: no "from" is written back, no group is kept.
//
// A skill the plugin ships that Magpie did not mark with its bundle (an import
// that skipped it because the library already had one by that name) is still
// the plugin's: it is named in the plugin's record, so it is stamped with the
// same heading instead of being left behind in "On this computer".
//
// The heading is also the address the page's GitHub button opens, so it is the
// plugin's own repository: --repo, else pluginRepo in upstream.json, else this
// checkout's git origin. It is never the upstream workshop the skills came
// from — that publishes a release executable, not this plugin, and installing
// from it fails.
//
// Prints JSON: { mode, group, from, skills, changed }

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function fail(message) {
  console.error(`group-skills: ${message}`);
  process.exit(1);
}

const libPath = arg('lib');
if (!libPath || libPath === true) fail('--lib <library.json> is required');
if (!fs.existsSync(libPath)) fail(`no such file: ${libPath}`);

const pluginName = arg('plugin', 'magpie-haiou-plugin');
const groupName = arg('group', 'haiou');
const remove = process.argv.includes('--remove');
const exclusive = process.argv.includes('--exclusive');

// The heading the page shows is also the address its GitHub button opens
// (client.js: `title = g.mine || g.repo`, `browse(repoURL(g.repo))`). So it
// must be this plugin's own repository, never the upstream workshop it was
// built from: upstream publishes a release executable, not this plugin, and
// installing from there fails. A plain name ("haiou") is not a repository
// either — repoURL() would turn it into github.com/haiou.
//
// Where the heading comes from, in order: --repo, then pluginRepo in
// upstream.json (written by build.mjs, and kept across rebuilds), then the
// git origin this checkout was cloned from.
function repoKey(value) {
  if (!value || typeof value !== 'string') return null;
  let s = value.trim().replace(/^git\+/, '');
  if (!s) return null;
  s = s.replace(/^[a-z+]+:\/\//i, '').replace(/^git@([^:]+):/i, '$1/');
  s = s.replace(/^[^/]+\//, (host) => (host.toLowerCase() === 'github.com/' ? '' : host));
  s = s.replace(/\.git$/, '').replace(/\/+$/, '');
  return /^[^/]+\/[^/]+$/.test(s) ? s : null;
}

function defaultRepo() {
  const explicit = arg('repo');
  if (explicit && explicit !== true) return repoKey(explicit) ?? explicit;
  const recordPath = path.join(ROOT, 'upstream.json');
  if (fs.existsSync(recordPath)) {
    try {
      const key = repoKey(JSON.parse(fs.readFileSync(recordPath, 'utf8')).pluginRepo);
      if (key) return key;
    } catch {
      // a broken upstream.json is build's problem, not this script's
    }
  }
  try {
    const origin = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const key = repoKey(origin);
    if (key) return key;
  } catch {
    // no checkout, no origin
  }
  fail('cannot tell which repository this plugin is published from; pass --repo owner/repo');
}

const repo = defaultRepo();

const original = fs.readFileSync(libPath, 'utf8');
let record;
try {
  record = JSON.parse(original);
} catch (err) {
  fail(`library.json is not valid JSON: ${err.message}`);
}

record.skills = Array.isArray(record.skills) ? record.skills : [];
const groups = Array.isArray(record.skillGroups) ? record.skillGroups : [];

const declared = new Set(
  (record.plugins || []).filter((p) => p?.name === pluginName).flatMap((p) => p.skills || []),
);
const owned = record.skills.filter((s) => s.bundle === pluginName || declared.has(s.name));
const names = owned.map((s) => s.name).sort((a, b) => a.localeCompare(b));

if (names.length === 0) fail(`no skills carry "bundle": "${pluginName}"`);
if (new Set(names).size !== names.length) fail('the library lists a skill twice');

const mine = new Set(names);
const before = JSON.stringify({ g: groups, f: owned.map((s) => s.from ?? null) });

// the exclusive user group never wins here: its skills are drawn flat
const keptGroups = groups
  .map((g) => ({ ...g, skills: (g.skills || []).filter((n) => !mine.has(n)) }))
  .filter((g) => g.name !== groupName && (g.skills || []).length > 0);

if (remove) {
  if (keptGroups.length) record.skillGroups = keptGroups;
  else delete record.skillGroups;
  for (const s of owned) delete s.from;
} else if (exclusive) {
  record.skillGroups = [{ name: groupName, skills: names }, ...keptGroups];
  for (const s of owned) delete s.from;
} else {
  for (const s of owned) s.from = repo;
  if (keptGroups.length) record.skillGroups = keptGroups;
  else delete record.skillGroups;
}

const after = JSON.stringify({
  g: record.skillGroups || [],
  f: owned.map((s) => s.from ?? null),
});
const changed = before !== after;

if (!changed) {
  console.log(JSON.stringify({ mode: remove ? 'remove' : exclusive ? 'exclusive' : 'source', group: exclusive ? groupName : repo, from: exclusive ? null : repo, skills: names.length, changed: false }));
  process.exit(0);
}

// Keep one untouched copy the first time this file is edited, so a bad run is
// always recoverable without the GUI.
const backup = `${libPath}.bak`;
if (!fs.existsSync(backup)) fs.writeFileSync(backup, original);

fs.writeFileSync(libPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');

console.log(JSON.stringify({ mode: remove ? 'remove' : exclusive ? 'exclusive' : 'source', group: exclusive ? groupName : repo, from: exclusive ? null : repo, skills: names.length, changed: true }));
