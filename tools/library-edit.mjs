#!/usr/bin/env node
// Edit Magpie's library.json without going through a GUI or a shell that might
// re-encode it. Magpie has no `plugin rm`, so removing a plugin means removing
// its entry and its skills from this file and deleting the folders afterwards.
//
//   node tools/library-edit.mjs --lib <library.json> --remove-plugin magpie-haiou-plugin
//   node tools/library-edit.mjs --lib <library.json> --remove-skills <file>
//
// --remove-skills takes a text file with one skill name per line.
// --remove-plugin removes the plugin entry and every skill, MCP server, hook
//   and subagent it owns (the ones carrying "bundle": "<name>").
//
// Prints JSON: { removedSkills, removedMcp, removedHooks, removedSubagents,
//   removedPlugin, skills, plugins, mcp }
// The caller deletes the folders; this only touches the index.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function fail(message) {
  console.error(`library-edit: ${message}`);
  process.exit(1);
}

const libPath = arg('lib');
if (!libPath || libPath === true) fail('--lib <library.json> is required');
if (!fs.existsSync(libPath)) fail(`no such file: ${libPath}`);

const original = fs.readFileSync(libPath, 'utf8');
let record;
try {
  record = JSON.parse(original);
} catch (err) {
  fail(`library.json is not valid JSON: ${err.message}`);
}

record.skills = Array.isArray(record.skills) ? record.skills : [];
record.plugins = Array.isArray(record.plugins) ? record.plugins : [];

const removedSkills = [];
const removedMcp = [];
const removedHooks = [];
const removedSubagents = [];
let removedPlugin = null;

const pluginName = arg('remove-plugin');
if (pluginName && pluginName !== true) {
  const before = record.plugins.length;
  record.plugins = record.plugins.filter((p) => p.name !== pluginName);
  if (record.plugins.length === before) {
    console.error(`library-edit: no plugin called ${pluginName} in the library`);
  } else {
    removedPlugin = pluginName;
  }
  const keep = [];
  for (const skill of record.skills) {
    if (skill.bundle === pluginName) removedSkills.push(skill.name);
    else keep.push(skill);
  }
  record.skills = keep;

  for (const [key, removed] of [
    ['mcp', removedMcp],
    ['hooks', removedHooks],
    ['subagents', removedSubagents],
  ]) {
    if (!Array.isArray(record[key])) continue;
    record[key] = record[key].filter((item) => {
      if (item && item.bundle === pluginName) {
        removed.push(item.name);
        return false;
      }
      return true;
    });
  }
}

const skillsFile = arg('remove-skills');
if (skillsFile && skillsFile !== true) {
  if (!fs.existsSync(skillsFile)) fail(`no such file: ${skillsFile}`);
  const names = new Set(
    fs
      .readFileSync(skillsFile, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean),
  );
  const keep = [];
  for (const skill of record.skills) {
    if (names.has(skill.name)) {
      removedSkills.push(skill.name);
      names.delete(skill.name);
    } else {
      keep.push(skill);
    }
  }
  record.skills = keep;
  if (names.size) {
    console.error(`library-edit: not in the library, skipped: ${[...names].join(', ')}`);
  }
}

if (
  removedSkills.length === 0 &&
  removedMcp.length === 0 &&
  removedHooks.length === 0 &&
  removedSubagents.length === 0 &&
  !removedPlugin
) {
  console.log(JSON.stringify({ removedSkills: [], removedPlugin: null, changed: false }));
  process.exit(0);
}

// Keep one untouched copy the first time this file is edited, so a bad run is
// always recoverable without the GUI.
const backup = `${libPath}.bak`;
if (!fs.existsSync(backup)) fs.writeFileSync(backup, original);

fs.writeFileSync(libPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');

console.log(
  JSON.stringify({
    removedSkills,
    removedMcp,
    removedHooks,
    removedSubagents,
    removedPlugin,
    changed: true,
    skills: record.skills.length,
    plugins: record.plugins.length,
    mcp: Array.isArray(record.mcp) ? record.mcp.length : 0,
  }),
);
