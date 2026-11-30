#!/usr/bin/env node
// Runs the pinned REA MCP server that 海鸥工坊 installs, from this plugin.
//
// Its runtime is not committed: rea/node_modules is ~114 MB. On the first run
// this launcher runs the pinned package-lock through `npm ci`, keeps the result
// under %LOCALAPPDATA%\magpie-haiou\rea\<version>, and starts it. `--prepare`
// does only the install, for install.ps1 to call before Magpie starts the
// server. An existing 海鸥 REA runtime is reused through
// ~/.config/magpie/haiou-rea-adopt.json instead of downloading another copy.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "6.7.0";
const NODE_REQUIREMENT = "22.19+, 24.11+ or 26+";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROVENANCE = readJson(path.join(HERE, "provenance.json")) || {};
const HOME = process.env.USERPROFILE || os.homedir();
const ADOPT = path.join(HOME, ".config", "magpie", "haiou-rea-adopt.json");
const CACHE = path.join(process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local"), "magpie-haiou", "rea", VERSION);
const LOCK = path.join(path.dirname(CACHE), ".install.lock");

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function entryIn(root) {
  return path.join(root, "node_modules", "rea-agents", "scripts", "rea.mjs");
}

function versionIn(root) {
  const pkg = readJson(path.join(root, "node_modules", "rea-agents", "package.json"));
  return pkg && pkg.version;
}

function usable(root) {
  if (!root) return false;
  try {
    return versionIn(root) === VERSION && fs.statSync(entryIn(root)).isFile();
  } catch {
    return false;
  }
}

function say(text) {
  process.stderr.write(`[haiou-rea] ${text}\n`);
}

function nodeSupported() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return (major === 22 && minor >= 19) || (major === 24 && minor >= 11) || major >= 26;
}

function candidates() {
  const out = [];
  const add = (p) => {
    if (p) out.push(path.resolve(p));
  };
  for (const env of [process.env.MAGPIE_HAIOU_REA_HOME, process.env.SEAGULL_REA_HOME]) {
    if (!env) continue;
    add(env);
    add(path.join(env, VERSION));
  }
  const adopt = readJson(ADOPT);
  if (adopt) {
    const entry = adopt.entry || (adopt.args || []).find((a) => /rea-agents[\\/]scripts[\\/]rea\.mjs$/i.test(a));
    if (entry) add(path.resolve(path.dirname(entry), "..", "..", ".."));
  }
  add(path.join(HOME, ".seagull-suite", "rea", VERSION));
  add(CACHE);
  return [...new Set(out)];
}

function toolEnvironment(env) {
  const tools = process.env.SEAGULL_TOOLS_HOME || path.join(HOME, ".seagull-suite", "tools");
  const state = readJson(path.join(tools, "installed.json")) || {};
  const paths = [];
  for (const [name, item] of Object.entries(state)) {
    const exe = item && item.executable;
    if (!exe || !fs.existsSync(exe)) continue;
    paths.push(path.dirname(exe));
    if (name === "jdk" && !env.JAVA_HOME) env.JAVA_HOME = path.dirname(path.dirname(exe));
    if (name === "ghidra" && !env.GHIDRA_INSTALL_DIR) env.GHIDRA_INSTALL_DIR = path.dirname(exe);
    if (name === "rizin" && !env.REA_RIZIN_COMMAND) env.REA_RIZIN_COMMAND = exe;
  }
  if (paths.length) env.PATH = [...paths, env.PATH || ""].filter(Boolean).join(path.delimiter);
}

function childEnv() {
  const env = { ...process.env };
  const adopt = readJson(ADOPT);
  if (adopt && adopt.env) {
    for (const [k, v] of Object.entries(adopt.env)) {
      if (v && !env[k]) env[k] = v;
    }
  }
  toolEnvironment(env);
  env.PATH = [path.dirname(process.execPath), env.PATH || ""].filter(Boolean).join(path.delimiter);
  env.MAGPIE_HAIOU_REA_VERSION = VERSION;
  return env;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function takeLock() {
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  try {
    fs.writeFileSync(LOCK, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    try {
      const age = Date.now() - fs.statSync(LOCK).mtimeMs;
      if (age > 30 * 60 * 1000) fs.rmSync(LOCK, { force: true });
    } catch {}
    return false;
  }
}

function releaseLock() {
  try {
    fs.rmSync(LOCK, { force: true });
  } catch {}
}

function run(cmd, args, options) {
  return spawnSync(cmd, args, { ...options, stdio: ["ignore", 2, 2] });
}

function npmInstall(stage) {
  const args = ["ci", "--prefix", stage, "--ignore-scripts", "--omit=optional", "--omit=dev", "--no-audit", "--no-fund"];
  say(`installing REA ${VERSION} (first run only; this may take a few minutes)`);
  const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const result = fs.existsSync(npmCli)
    ? run(process.execPath, [npmCli, ...args], { cwd: stage })
    : run(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: stage, shell: process.platform === "win32" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ci failed with exit code ${result.status}`);
}

function installRuntime(root) {
  const parent = path.dirname(root);
  fs.mkdirSync(parent, { recursive: true });
  const stage = path.join(parent, `stage-${crypto.randomUUID()}`);
  fs.mkdirSync(stage, { recursive: true });
  try {
    fs.copyFileSync(path.join(HERE, "package.json"), path.join(stage, "package.json"));
    fs.copyFileSync(path.join(HERE, "package-lock.json"), path.join(stage, "package-lock.json"));
    const lock = sha256(path.join(stage, "package-lock.json"));
    if (PROVENANCE.package_lock_sha256 && lock !== PROVENANCE.package_lock_sha256) {
      throw new Error("package-lock.json did not match provenance.json");
    }
    npmInstall(stage);
    if (versionIn(stage) !== VERSION) throw new Error(`npm installed ${versionIn(stage) || "nothing"}, want ${VERSION}`);
    fs.writeFileSync(path.join(stage, "seagull-runtime.json"), JSON.stringify({ version: VERSION, lock_sha256: lock, installed_at: new Date().toISOString() }, null, 2));
    fs.rmSync(root, { recursive: true, force: true });
    fs.renameSync(stage, root);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function ensure() {
  const found = candidates().find(usable);
  if (found) return found;
  say(`no REA ${VERSION} runtime found; preparing ${CACHE}`);
  const deadline = Date.now() + 30 * 60 * 1000;
  while (!takeLock()) {
    if (Date.now() > deadline) throw new Error("another install has held the REA lock for 30 minutes");
    await sleep(1000);
    const ready = candidates().find(usable);
    if (ready) return ready;
  }
  try {
    if (!usable(CACHE)) installRuntime(CACHE);
    return CACHE;
  } finally {
    releaseLock();
  }
}

async function main() {
  if (!nodeSupported()) {
    throw new Error(`REA ${VERSION} needs Node ${NODE_REQUIREMENT}; this is ${process.versions.node}`);
  }
  const root = await ensure();
  if (process.argv.includes("--prepare")) {
    process.stdout.write(`${root}\n`);
    return;
  }
  const child = spawn(process.execPath, [entryIn(root), ...process.argv.slice(2)], {
    stdio: "inherit",
    env: childEnv(),
    windowsHide: true,
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      try {
        child.kill(signal);
      } catch {}
    });
  }
  child.on("error", (error) => {
    say(error.message);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code == null ? 1 : code);
  });
}

main().catch((error) => {
  say(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
