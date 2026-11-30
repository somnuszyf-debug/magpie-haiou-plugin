#!/usr/bin/env node
// Build the Magpie plugin from an upstream Seagull (海鸥工坊) release.
//
//   node tools/build.mjs --exe <path to 海鸥工坊.exe>
//   node tools/build.mjs --from-release        (reads dist/upstream/, as CI does)
//
// Output:
//   skills/<name>/...            334 skill directories from the release, bytes verbatim
//   skills/reverse-engineer-anything/...  from extras/skills/, verbatim
//   instructions/AGENTS.md       payload\codex\AGENTS.md, verbatim
//   instructions/system-prompt.md payload\codex\system-prompt.md, verbatim
//   instructions/combined.md     the two above, in the order Magpie hands them out
//   upstream.json                what this build came from, and every payload hash
//
// Nothing here filters a skill, strips a section, or rewrites prose. The only
// edits are the three directory renames and the one frontmatter name that
// disagrees with its directory.
//
// extras/skills/ holds skills this plugin ships that upstream does not. They
// are copied in as they are, after the executable's tree, and they are kept
// across a rebuild: emptying skills/ above cannot lose them.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { readArchive } from './lib/pyinstaller.mjs';
import { readZip } from './lib/zip.mjs';
import { readTarXz } from './lib/tar.mjs';
import { releaseDir } from './lib/upstream.mjs';
import {
  RENAMES,
  alignFrontmatterName,
  groupBySkill,
  sha256,
  splitNested,
  writeSkillTree,
} from './lib/skills.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const PAYLOAD = 'runtime/.core/payload.pkg';
const SPECIALIST = 'runtime/.core/specialist-skills.tar.xz';
const EXTRAS = path.join('extras', 'skills');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function fail(message) {
  console.error(`build: ${message}`);
  process.exit(1);
}

function findExe() {
  const explicit = arg('exe');
  if (explicit && explicit !== true) {
    const p = path.resolve(explicit);
    if (!fs.existsSync(p)) fail(`no such file: ${p}`);
    return p;
  }
  // A local dist/upstream/ wins (handy for testing one release); otherwise use
  // the shared cache fetch-upstream.mjs fills.
  for (const dir of [path.join(ROOT, 'dist', 'upstream'), releaseDir()]) {
    if (!fs.existsSync(dir)) continue;
    const found = fs
      .readdirSync(dir)
      .filter((n) => n.toLowerCase().endsWith('.exe'))
      .map((n) => path.join(dir, n));
    if (found.length === 0) continue;
    found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    return found[0];
  }
  return fail('no --exe given, dist/upstream/ is empty and the release cache has no .exe');
}

function emptyDir(dir) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

// Every file under dir, as paths relative to it with forward slashes.
function walkFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

// This repository's own address, when it has one. After `git remote add origin
// <url>` every later build records it, so an installed copy can check itself
// against the published build without a flag.
function originUrl() {
  try {
    const url = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return url || null;
  } catch {
    return null;
  }
}

function main() {
  const exe = findExe();
  console.log(`build: reading ${path.relative(ROOT, exe)} (${fs.statSync(exe).size} bytes)`);

  const outer = readArchive(fs.readFileSync(exe));
  console.log(`build: pyinstaller archive, ${outer.entryCount} entries, python ${outer.pyVersion}`);

  const payloadPkg = outer.files.get(PAYLOAD);
  const specialistXz = outer.files.get(SPECIALIST);
  if (!payloadPkg) fail(`${PAYLOAD} is not in the archive`);
  if (!specialistXz) fail(`${SPECIALIST} is not in the archive`);

  const inner = readZip(payloadPkg);
  const pkgMeta = JSON.parse(inner.get('PACKAGE.json').toString('utf8'));
  const versionFile = inner.get('VERSION').toString('utf8').trim();
  console.log(`build: payload.pkg -> ${inner.size} entries, PACKAGE.json ${pkgMeta.version}, VERSION ${versionFile}`);

  const specialist = readTarXz(specialistXz);
  const specialistSkillCount = [...specialist.keys()].filter(
    (n) => n.endsWith('/SKILL.md') && n.split('/').length === 2,
  ).length;
  console.log(`build: specialist-skills.tar.xz -> ${specialist.size} files, ${specialistSkillCount} skills`);

  if (pkgMeta.version !== versionFile) {
    console.warn(
      `build: PACKAGE.json says ${pkgMeta.version} but VERSION says ${versionFile}; using PACKAGE.json`,
    );
  }

  // ---- skills -------------------------------------------------------------

  const payloadGrouped = groupBySkill(inner, 'skills/');
  const { top: payloadTop, lifted: payloadLifted } = splitNested(payloadGrouped);
  for (const item of payloadLifted) {
    console.log(`build: lifted nested skill ${item.from} -> ${item.name}`);
    payloadTop.set(item.name, item.files);
  }

  const specialistGrouped = groupBySkill(specialist, '');
  const { top: specialistTop, lifted: specialistLifted } = splitNested(specialistGrouped);
  for (const item of specialistLifted) {
    console.log(`build: lifted nested skill ${item.from} -> ${item.name}`);
    specialistTop.set(item.name, item.files);
  }

  // Apply the renames before merging, so a collision is visible as one.
  const renamed = new Map();
  const applied = [];
  for (const [tag, group] of [
    ['payload', payloadTop],
    ['specialist', specialistTop],
  ]) {
    for (const [name, files] of group) {
      const key = `${tag}/${name}`;
      const rule = RENAMES.find((r) => r.from === key);
      const finalName = rule ? rule.to : name;
      if (rule) applied.push({ ...rule, name });
      if (renamed.has(finalName)) fail(`two skills would be called ${finalName}`);
      renamed.set(finalName, { files, tag, from: key });
    }
  }

  // A skill without SKILL.md is not a skill; report rather than drop silently.
  const missing = [...renamed].filter(([, v]) => !v.files.has('SKILL.md')).map(([k]) => k);
  if (missing.length) fail(`no SKILL.md in: ${missing.join(', ')}`);

  // ---- frontmatter --------------------------------------------------------

  const nameFixes = [];
  for (const [name, entry] of renamed) {
    const md = entry.files.get('SKILL.md');
    const result = alignFrontmatterName(md, name);
    if (result.changed) {
      entry.files.set('SKILL.md', result.data);
      nameFixes.push({ skill: name, was: result.was });
    }
  }

  // ---- write --------------------------------------------------------------

  const skillsDir = path.join(ROOT, 'skills');
  emptyDir(skillsDir);

  const plain = new Map();
  for (const [name, entry] of renamed) plain.set(name, entry.files);
  writeSkillTree(skillsDir, plain);

  // ---- extras -------------------------------------------------------------
  //
  // Skills this plugin carries that the release does not. They live outside
  // skills/ so that emptying it above never deletes them, and they go in
  // byte for byte: no rename, no frontmatter fix, no filtering.

  const extras = new Map();
  const extrasDir = path.join(ROOT, EXTRAS);
  if (fs.existsSync(extrasDir)) {
    for (const name of fs.readdirSync(extrasDir).sort()) {
      const dir = path.join(extrasDir, name);
      if (!fs.statSync(dir).isDirectory()) continue;
      if (renamed.has(name)) fail(`extras/skills/${name} collides with a skill from the release`);
      const files = new Map();
      for (const rel of walkFiles(dir)) files.set(rel, fs.readFileSync(path.join(dir, rel)));
      if (!files.has('SKILL.md')) fail(`extras/skills/${name} has no SKILL.md`);
      extras.set(name, files);
    }
    writeSkillTree(skillsDir, extras);
  }

  // ---- instructions -------------------------------------------------------

  const agentsMd = inner.get('codex/AGENTS.md');
  const systemPrompt = inner.get('codex/system-prompt.md');
  if (!agentsMd) fail('codex/AGENTS.md is not in payload.pkg');
  if (!systemPrompt) fail('codex/system-prompt.md is not in payload.pkg');

  const instrDir = path.join(ROOT, 'instructions');
  fs.mkdirSync(instrDir, { recursive: true });
  fs.writeFileSync(path.join(instrDir, 'AGENTS.md'), agentsMd);
  fs.writeFileSync(path.join(instrDir, 'system-prompt.md'), systemPrompt);

  const combined = Buffer.concat([
    Buffer.from(
      `<!-- ===== BEGIN seagull:system-prompt.md (${systemPrompt.length} bytes, sha256 ${sha256(systemPrompt)
        .slice(0, 8)
        .toUpperCase()}) — verbatim from payload\\codex\\system-prompt.md ===== -->\n`,
      'utf8',
    ),
    systemPrompt,
    Buffer.from('\n', 'utf8'),
    Buffer.from(
      `<!-- ===== END seagull:system-prompt.md ===== -->\n\n<!-- ===== BEGIN seagull:AGENTS.md (${agentsMd.length} bytes, sha256 ${sha256(agentsMd)
        .slice(0, 8)
        .toUpperCase()}) — verbatim from payload\\codex\\AGENTS.md ===== -->\n`,
      'utf8',
    ),
    agentsMd,
    Buffer.from('\n<!-- ===== END seagull:AGENTS.md ===== -->\n', 'utf8'),
  ]);
  fs.writeFileSync(path.join(instrDir, 'combined.md'), combined);

  // ---- plugin manifest ----------------------------------------------------

  const manifest = {
    name: 'magpie-haiou-plugin',
    version: pkgMeta.version,
    description:
      '海鸥工坊 (Seagull Workshop) 全量复刻：335 个技能目录（334 个正文逐字节保留 + 1 个 REA extras）与 REA 6.7.0 MCP 接入。Building on github.com/haiou-666/Haiou-workshop.',
    author: { name: 'haiou-magpie-plugin' },
    homepage: 'https://github.com/somnuszyf-debug/magpie-haiou-plugin',
    keywords: ['seagull', 'haiou', 'skills', 'magpie'],
  };
  fs.mkdirSync(path.join(ROOT, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(
    path.join(ROOT, '.claude-plugin', 'plugin.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  // ---- provenance ---------------------------------------------------------

  const skillHashes = {};
  for (const [name, entry] of [...renamed].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const md = entry.files.get('SKILL.md');
    skillHashes[name] = { tag: entry.tag, from: entry.from, skillMd: sha256(md) };
  }
  // Recorded the same way, so verify.mjs checks their hashes and
  // check-plugin.mjs sees them added or edited like any other skill.
  for (const [name, files] of [...extras].sort(([a], [b]) => (a < b ? -1 : 1))) {
    skillHashes[name] = { tag: 'extras', from: `${EXTRAS.replace(/\\/g, '/')}/${name}`, skillMd: sha256(files.get('SKILL.md')) };
  }

  const commit = arg('commit', null) ?? process.env.HAIOU_UPSTREAM_COMMIT ?? null;

  // Where *this* repository is published, so an installed copy can ask
  // check-plugin.mjs "is there a newer build of the plugin?" without a flag.
  // It survives a rebuild: the previous value is kept unless overridden.
  const previous = fs.existsSync(path.join(ROOT, 'upstream.json'))
    ? JSON.parse(fs.readFileSync(path.join(ROOT, 'upstream.json'), 'utf8'))
    : null;
  // --plugin-repo none clears a recorded address (used after testing, or when
  // the repository has moved and the old one must not be trusted).
  const givenRepo = arg('plugin-repo', null);
  const pluginRepo =
    givenRepo === 'none'
      ? null
      : givenRepo ??
        process.env.HAIOU_PLUGIN_REPO ??
        previous?.pluginRepo ??
        originUrl() ??
        null;

  const record = {
    product: pkgMeta.product,
    version: pkgMeta.version,
    versionFile,
    builtAt: new Date().toISOString(),
    pluginRepo,
    source: {
      repo: 'https://github.com/haiou-666/Haiou-workshop',
      commit,
      exe: path.basename(exe),
      exeSha256: sha256(fs.readFileSync(exe)),
    },
    payloads: {
      'payload.pkg': { bytes: payloadPkg.length, sha256: sha256(payloadPkg) },
      'specialist-skills.tar.xz': { bytes: specialistXz.length, sha256: sha256(specialistXz) },
    },
    instructions: {
      'AGENTS.md': { bytes: agentsMd.length, sha256: sha256(agentsMd) },
      'system-prompt.md': { bytes: systemPrompt.length, sha256: sha256(systemPrompt) },
      'combined.md': { bytes: combined.length, sha256: sha256(combined) },
    },
    counts: {
      skills: renamed.size,
      extras: extras.size,
      total: renamed.size + extras.size,
      payloadSkills: payloadTop.size,
      specialistSkills: specialistTop.size,
      files:
        [...renamed.values()].reduce((n, v) => n + v.files.size, 0) +
        [...extras.values()].reduce((n, v) => n + v.files.size, 0),
    },
    renames: applied,
    frontmatterNameFixes: nameFixes,
    skills: skillHashes,
  };
  fs.writeFileSync(path.join(ROOT, 'upstream.json'), `${JSON.stringify(record, null, 2)}\n`);

  console.log('');
  console.log(`build: ${renamed.size} skills, ${record.counts.files} files`);
  if (extras.size) console.log(`build: + ${extras.size} from ${EXTRAS.replace(/\\/g, '/')}: ${[...extras.keys()].join(', ')}`);
  console.log(`build: payload ${payloadTop.size} + specialist ${specialistTop.size}`);
  for (const r of applied) console.log(`build: renamed ${r.from} -> ${r.to}`);
  for (const f of nameFixes) console.log(`build: frontmatter ${f.skill}: name "${f.was}" -> "${f.skill}"`);
  console.log(`build: version ${pkgMeta.version}`);
  console.log('build: done');
}

main();
