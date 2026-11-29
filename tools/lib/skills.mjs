// Turn the two upstream payloads into the plugin's skills/ tree.
//
// Rule: bytes are copied verbatim. Nothing is filtered, shortened, or reworded.
// Only renames that are structurally required for Magpie to accept the skill are
// applied, and they move a directory without touching its contents.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const RENAMES = [
  {
    from: 'specialist/reverse-engineering',
    to: 'reverse-engineering-specialist',
    why: 'the payload edition already ships reverse-engineering; Magpie keeps one directory per name, so the specialist copy takes the suffix',
  },
  {
    from: 'payload/pentest-tools/src-hunter',
    to: 'src-hunter',
    why: 'Magpie reads skills/ one level deep only, so a nested skill has to become a top-level one',
  },
  {
    from: 'specialist/solve-challenge',
    to: 'solve-challenge',
    why: 'its frontmatter name is 逆向总控, and Magpie identifies a skill by its directory name',
  },
];

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// The payload archive holds `skills/<name>/...`, so the first two segments are
// the prefix. Keep them as-is and let the caller flatten.
export function groupBySkill(files, prefix) {
  const out = new Map();
  for (const [name, data] of files) {
    if (!name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    if (!rest) continue;
    const slash = rest.indexOf('/');
    if (slash < 0) continue;
    const skill = rest.slice(0, slash);
    const inner = rest.slice(slash + 1);
    if (!inner) continue;
    if (!out.has(skill)) out.set(skill, new Map());
    out.get(skill).set(inner, data);
  }
  return out;
}

export function nestedSkills(grouped) {
  // A skill directory that itself contains a deeper SKILL.md is a nested skill:
  // Magpie would silently drop it, so it has to be lifted out.
  const lifted = [];
  for (const [name, files] of grouped) {
    for (const inner of files.keys()) {
      if (!inner.endsWith('/SKILL.md')) continue;
      const sub = inner.split('/')[0];
      lifted.push({ parent: name, sub, key: `${name}/${sub}` });
    }
  }
  return lifted;
}

export function splitNested(grouped) {
  const lifted = nestedSkills(grouped);
  if (lifted.length === 0) return { top: grouped, lifted: [] };

  const top = new Map(grouped);
  const extracted = [];
  for (const item of lifted) {
    const parentFiles = top.get(item.parent);
    const subFiles = new Map();
    for (const [inner, data] of [...parentFiles]) {
      if (inner === item.sub || inner.startsWith(`${item.sub}/`)) {
        subFiles.set(inner.slice(item.sub.length + 1), data);
        parentFiles.delete(inner);
      }
    }
    extracted.push({ name: item.sub, files: subFiles, from: item.key });
  }
  return { top, lifted: extracted };
}

export function readFrontmatterName(md) {
  let text = md.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!block) return null;
  const m = /^name:\s*(.+)$/m.exec(block[1]);
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : null;
}

// Magpie identifies a skill by its directory name and ignores frontmatter name,
// but a frontmatter that disagrees with the directory is a trap for every other
// agent that reads these folders. Rewrite just that one line.
export function alignFrontmatterName(md, name) {
  const hadBom = md.length >= 3 && md[0] === 0xef && md[1] === 0xbb && md[2] === 0xbf;
  let text = md.toString('utf8');
  if (hadBom) text = text.slice(1);

  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!block) return { data: md, changed: false, was: null };
  const current = readFrontmatterName(md);
  if (current === name) return { data: md, changed: false, was: current };

  const nameLine = /^name:\s*.+$/m;
  if (!nameLine.test(block[1])) return { data: md, changed: false, was: null };

  const rewritten = text.replace(/^(---\r?\n)([\s\S]*?)(\r?\n---)/, (all, open, body, close) => {
    const fixed = body.replace(nameLine, `name: ${name}`);
    return `${open}${fixed}${close}`;
  });
  const out = Buffer.from(rewritten, 'utf8');
  return { data: hadBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), out]) : out, changed: true, was: current };
}

export function writeSkillTree(root, skills) {
  fs.mkdirSync(root, { recursive: true });
  for (const [name, files] of skills) {
    for (const [inner, data] of files) {
      const dest = path.join(root, name, ...inner.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    }
  }
}
