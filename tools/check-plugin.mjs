#!/usr/bin/env node
// Answer "is the copy I installed older than the one published?" — the second
// of the two update questions this pack has to answer.
//
//   check-upstream.mjs  did 海鸥 工坊 ship new skills?   (upstream -> this repo)
//   check-plugin.mjs    did this repo publish a new build? (repo -> your library)
//
// Magpie copies a plugin's folder into its library on import and has no
// `plugin update`, so an installed copy never moves on its own. Re-importing the
// same plugin name replaces it in place, which is the update path; this script
// says whether that is worth doing.
//
// Where the published copy lives is read from Magpie's own library.json: the
// `source` Magpie recorded for this plugin. Install from a git address and this
// needs no configuration at all.
//
//   node tools/check-plugin.mjs              compare against the published copy
//   node tools/check-plugin.mjs --json       machine-readable
//   node tools/check-plugin.mjs --repo <url> check a specific repository
//   node tools/check-plugin.mjs --url <url>  read one specific upstream.json
//   node tools/check-plugin.mjs --repo none  force the "nothing to compare" path
//
// Exit codes: 0 = same build, 10 = a newer build is published, 1 = error.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PLUGIN = 'magpie-haiou-plugin';

function fail(message) {
  console.error(`check-plugin: ${message}`);
  process.exit(1);
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function magpieHome() {
  return path.join(os.homedir(), '.config', 'magpie');
}

// Magpie records where a plugin came from. That is the most reliable answer to
// "which repository is this copy from?" and needs no flag.
function sourceFromLibrary() {
  const file = path.join(magpieHome(), 'library.json');
  if (!fs.existsSync(file)) return null;
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    const plugin = (record.plugins || []).find((p) => p?.name === PLUGIN);
    return plugin?.source ?? null;
  } catch {
    return null;
  }
}

function isGitAddress(value) {
  if (!value || typeof value !== 'string') return false;
  return (
    /^https?:\/\/[^/]+\/[^/]+\/[^/]+/.test(value) ||
    /^git@[^:]+:.+/.test(value) ||
    /^ssh:\/\/.+/.test(value) ||
    /^file:\/\/.+/.test(value)
  );
}

// A GitHub-style address plus a path inside the repository becomes the raw
// endpoint that serves one file. The protocol of the address is kept, so a
// self-hosted forge on plain http, or a local test server, is not silently
// upgraded to https.
function rawUrl(repo, file) {
  const cleaned = repo.replace(/\.git$/, '').replace(/\/+$/, '');
  const https = cleaned.match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (https) {
    const [, host, owner, name] = https;
    const scheme = cleaned.startsWith('http://') ? 'http' : 'https';
    const rawHost = host === 'github.com' ? 'raw.githubusercontent.com' : host;
    return `${scheme}://${rawHost}/${owner}/${name}/HEAD/${file}`;
  }
  const ssh = cleaned.match(/^git@([^:]+):(.+)$/);
  if (ssh) {
    const [, host, rest] = ssh;
    const rawHost = host === 'github.com' ? 'raw.githubusercontent.com' : host;
    return `https://${rawHost}/${rest}/HEAD/${file}`;
  }
  return null;
}

async function readRemote(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return await res.text();
}

// Raw-file endpoints are a GitHub convenience. A GitLab, Gitea, or self-hosted
// forge has a different one, so when the guess fails we ask git for the file:
// a blob-filtered shallow clone downloads the commit and trees, and only the
// one blob we read.
function readViaGit(repo, file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haiou-plugin-check-'));
  try {
    execFileSync(
      'git',
      ['clone', '--quiet', '--depth', '1', '--filter=blob:none', '--no-checkout', repo, dir],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    return execFileSync('git', ['-C', dir, 'show', `HEAD:${file}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function localRecord() {
  const file = path.join(ROOT, 'upstream.json');
  if (!fs.existsSync(file)) fail(`no upstream.json in ${ROOT} — not a plugin folder`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function payloadDigest(record) {
  const out = {};
  for (const [name, value] of Object.entries(record.payloads || {})) {
    out[name] = value?.sha256 ?? null;
  }
  return out;
}

function skillDigest(record) {
  const out = {};
  for (const [name, value] of Object.entries(record.skills || {})) {
    out[name] = value?.skillMd ?? null;
  }
  return out;
}

function compare(mine, theirs) {
  const a = payloadDigest(mine);
  const b = payloadDigest(theirs);
  const payloads = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[key] !== b[key]) payloads.push(key);
  }

  // Payload hashes catch "upstream shipped new skills". They do not catch a
  // rebuild that only changed the plugin itself (a tool, the README), so the
  // per-skill SKILL.md hashes are compared as well.
  const sa = skillDigest(mine);
  const sb = skillDigest(theirs);
  const added = [...Object.keys(sb)].filter((k) => !(k in sa)).sort();
  const removed = [...Object.keys(sa)].filter((k) => !(k in sb)).sort();
  const edited = [...Object.keys(sa)]
    .filter((k) => k in sb && sa[k] !== sb[k])
    .sort();

  return {
    changed: payloads,
    added,
    removed,
    edited,
    counts: { mine: mine.counts ?? null, theirs: theirs.counts ?? null },
    commit: { mine: mine.source?.commit ?? null, theirs: theirs.source?.commit ?? null },
    version: { mine: mine.version ?? null, theirs: theirs.version ?? null },
  };
}

function report(info, asJson) {
  if (asJson) {
    console.log(JSON.stringify(info, null, 2));
    return;
  }
  if (info.status === 'current') {
    console.log(`check-plugin: your copy is the published build (${info.version}, ${String(info.commit).slice(0, 8)})`);
    return;
  }
  console.log('check-plugin: a newer build is published');
  console.log(`  installed  ${info.version}  ${String(info.commit).slice(0, 8)}`);
  console.log(`  published  ${info.publishedVersion}  ${String(info.publishedCommit).slice(0, 8)}`);
  if (info.changed.length) console.log(`  payloads   ${info.changed.join(', ')}`);
  if (info.added.length) console.log(`  new skills ${info.added.join(', ')}`);
  if (info.removed.length) console.log(`  gone       ${info.removed.join(', ')}`);
  if (info.edited.length) console.log(`  edited     ${info.edited.join(', ')}`);
  console.log('  update:    re-import the plugin (see README: 更新)');
}

async function main() {
  const asJson = process.argv.includes('--json');
  const mine = localRecord();

  const explicit = arg('repo');
  const fromLibrary = sourceFromLibrary();
  const forcedNone = explicit === 'none';
  const direct = arg('url');
  const hasDirect = Boolean(direct && direct !== true);
  const repo = forcedNone
    ? null
    : hasDirect
      ? direct
      : (explicit && explicit !== true ? explicit : null) ||
      process.env.HAIOU_PLUGIN_REPO ||
      mine.pluginRepo ||
      (isGitAddress(fromLibrary) ? fromLibrary : null);

  if (!repo) {
    const detail = {
      status: 'unknown',
      reason: 'no published repository to compare against',
      hint: 'install from a git address, or pass --repo <git url>, or set HAIOU_PLUGIN_REPO',
      librarySource: fromLibrary,
      version: mine.version ?? null,
    };
    if (asJson) console.log(JSON.stringify(detail, null, 2));
    else {
      console.log('check-plugin: nothing to compare against');
      console.log(`  this copy came from ${fromLibrary ?? 'an unknown source'}`);
      console.log('  install it from its git address to make this check work,');
      console.log('  or run: node tools/check-plugin.mjs --repo <git url>');
    }
    return;
  }

  let theirs;

  if (hasDirect) {
    try {
      theirs = JSON.parse(await readRemote(direct));
    } catch (err) {
      fail(`could not read ${direct}: ${err.message}`);
    }
  } else if (fs.existsSync(repo) && fs.statSync(repo).isDirectory()) {
    const file = path.join(repo, 'upstream.json');
    if (!fs.existsSync(file)) fail(`${repo} has no upstream.json`);
    theirs = JSON.parse(fs.readFileSync(file, 'utf8'));
  } else if (!isGitAddress(repo) && !/^file:\/\//.test(repo)) {
    fail(`"${repo}" is not a git address, a folder, or a file:// URL`);
  } else {
    const url = rawUrl(repo, 'upstream.json');
    let text = null;
    if (url) {
      try {
        text = await readRemote(url);
      } catch {
        text = null;
      }
    }
    if (text === null) {
      try {
        text = readViaGit(repo, 'upstream.json');
      } catch (err) {
        fail(`could not read the published build from ${repo}: ${String(err.message).split('\n')[0]}`);
      }
    }
    try {
      theirs = JSON.parse(text);
    } catch {
      fail(`the published upstream.json from ${repo} is not valid JSON`);
    }
  }

  const diff = compare(mine, theirs);
  const status =
    diff.changed.length || diff.added.length || diff.removed.length || diff.edited.length
      ? 'behind'
      : 'current';

  report(
    {
      status,
      repo,
      version: diff.version.mine,
      commit: diff.commit.mine,
      publishedVersion: diff.version.theirs,
      publishedCommit: diff.commit.theirs,
      changed: diff.changed,
      added: diff.added,
      removed: diff.removed,
      edited: diff.edited,
      counts: diff.counts,
    },
    asJson,
  );

  if (status === 'behind') process.exitCode = 10;
}

main();
