import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.env.MAGPIE_HAIOU_PLUGIN_ROOT || path.join(here, ".."));
const packagePath = path.join(root, "package.json");
const packageJSON = JSON.parse(fs.readFileSync(packagePath, "utf8"));
const version = String(packageJSON.version || "").trim();
const repo = normaliseRepo(packageJSON.repository?.url || packageJSON.homepage || "");
const combinedPath = path.join(root, "instructions", "combined.md");
// The WMI service starts this with its own environment, so the few values the
// host knows are handed over as arguments and win over anything inherited.
function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : "";
}
const home = argValue("--home") || process.env.MAGPIE_HOME || path.join(os.homedir(), ".config", "magpie");
const dataDir = path.join(home, "plugin-data", "magpie-haiou-plugin");
const statePath = path.join(dataDir, "state.json");
const lockPath = path.join(dataDir, "install.lock");
const logPath = path.join(dataDir, "install.log");

fs.mkdirSync(dataDir, { recursive: true });

function normaliseRepo(value) {
  let text = String(value || "").trim();
  if (!text) return "";
  text = text.replace(/^git\+/, "").replace(/\.git$/, "");
  if (text.startsWith("git@github.com:")) {
    text = `https://github.com/${text.slice("git@github.com:".length)}`;
  }
  return text;
}

function log(text) {
  const line = `${new Date().toISOString()} ${text}\n`;
  try {
    fs.appendFileSync(logPath, line);
  } catch {}
}

log(`start pid=${process.pid} exec=${path.basename(process.execPath)} root=${root} home=${home}`);

function readJSON(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJSONAtomic(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temp, file);
}

function sha256File(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function repoSlug(value) {
  const text = normaliseRepo(value);
  const match = /github\.com[/:]([^/]+)\/([^/]+)$/.exec(text);
  return match ? `${match[1]}/${match[2]}` : "";
}

function findMagpie() {
  const explicit = argValue("--cli") || process.env.MAGPIE_CLI;
  const candidates = [];
  if (explicit) candidates.push(explicit);
  const exe = argValue("--magpie-exe") || process.env.MAGPIE_EXE;
  if (exe) {
    const dir = path.dirname(exe);
    candidates.push(
      path.join(dir, process.platform === "win32" ? "magpie.com" : "magpie"),
      exe,
    );
  }
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || "";
    const programFiles = process.env.ProgramFiles || "";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "";
    candidates.push(
      path.join(local, "Programs", "magpie", "magpie.com"),
      path.join(programFiles, "magpie", "magpie.com"),
      path.join(programFilesX86, "magpie", "magpie.com"),
      "D:\\devtool\\magpie\\magpie.com",
    );
  }
  candidates.push("magpie");
  for (const candidate of candidates) {
    if (!candidate) continue;
    const probe = spawnSync(candidate, ["--version"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 20000,
    });
    if (probe.status === 0) return candidate;
  }
  throw new Error("magpie CLI not found (set MAGPIE_CLI to magpie.com)");
}

function run(cli, args, timeout = 15 * 60 * 1000) {
  const result = spawnSync(cli, args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`magpie ${args.join(" ")} failed (${result.status})${detail ? `:\n${detail}` : ""}`);
  }
  return result.stdout || "";
}

function libraryPlugins(cli) {
  const output = run(cli, ["library", "plugin", "list", "--json"], 120000);
  const at = output.indexOf("{");
  if (at < 0) throw new Error("magpie library plugin list --json returned no JSON");
  return JSON.parse(output.slice(at));
}

function pluginRecord(cli) {
  return (libraryPlugins(cli).plugins || []).find((item) => item.name === "magpie-haiou-plugin") || null;
}

function candidateAgents(record) {
  const out = new Set();
  for (const id of record?.agents || []) out.add(id);
  const library = readJSON(path.join(home, "library.json"), null);
  for (const id of Object.keys(library?.applied || {})) out.add(id);
  for (const id of ["claude-desktop", "claude-desktop#magpie"]) out.delete(id);
  return [...out];
}

function instructionsAgents(cli, record) {
  const candidates = candidateAgents(record);
  if (candidates.length === 0) return [];

  const all = spawnSync(cli, ["library", "instructions", "agents", candidates.join(",")], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
  });
  if (all.status === 0) {
    log(`instructions agents: ${candidates.join(",")}`);
    return candidates;
  }

  const valid = [];
  for (const id of candidates) {
    const one = spawnSync(cli, ["library", "instructions", "agents", id], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      timeout: 120000,
    });
    if (one.status === 0) valid.push(id);
  }
  if (valid.length === 0) {
    log("no installed agent takes shared instructions");
    return [];
  }
  run(cli, ["library", "instructions", "agents", valid.join(",")], 120000);
  log(`instructions agents (probed): ${valid.join(",")}`);
  return valid;
}

// A lock left behind by a killed process (host restart, plugin reinstall) must
// not silence the installer. Liveness is decided by the PID written in the
// file; a lock older than 30 minutes is stale even if that PID was reused.
function lockOwner() {
  let pid = null;
  try {
    pid = Number(fs.readFileSync(lockPath, "utf8").trim().split(/\s+/)[0]) || null;
  } catch {}
  try {
    if (Date.now() - fs.statSync(lockPath).mtimeMs > 30 * 60 * 1000) return { pid, alive: false };
  } catch {
    return { pid, alive: false };
  }
  if (!pid) return { pid, alive: false };
  try {
    process.kill(pid, 0);
    return { pid, alive: true };
  } catch (error) {
    return { pid, alive: error?.code === "EPERM" };
  }
}

function main() {
  let lock = null;
  for (let attempt = 0; attempt < 2 && lock === null; attempt += 1) {
    try {
      lock = fs.openSync(lockPath, "wx");
    } catch {
      const owner = lockOwner();
      if (owner.alive) {
        log(`another installer is already running (pid ${owner.pid}); skipping`);
        return;
      }
      log(`clearing a stale install lock (pid ${owner.pid ?? "?"}); retrying`);
      try {
        fs.unlinkSync(lockPath);
      } catch {
        return;
      }
    }
  }
  if (lock === null) return;

  try {
    fs.writeFileSync(lock, `${process.pid}\n${new Date().toISOString()}\n`);
    if (!fs.existsSync(combinedPath)) throw new Error(`missing ${combinedPath}`);

    const cli = findMagpie();
    const instructionsHash = sha256File(combinedPath);
    const state = readJSON(statePath, {});
    let record = pluginRecord(cli);
    const hadRecord = Boolean(record);
    const source = repo || root;
    const sourceMatches = record && normaliseRepo(record.source) === source;
    const grouped = Boolean(state.grouped);

    if (state.version === version && state.instructionsHash === instructionsHash && record?.version === version && sourceMatches && grouped) {
      log(`up to date ${version}; nothing to do`);
      return;
    }

    if (!record || record.version !== version || !sourceMatches) {
      log(`importing ${source} (${version})`);
      try {
        run(cli, ["library", "plugin", "import", source], 30 * 60 * 1000);
      } catch (error) {
        if (source === root) throw error;
        log(`remote import failed; trying the installed copy: ${error.message}`);
        run(cli, ["library", "plugin", "import", root], 30 * 60 * 1000);
      }
      record = pluginRecord(cli);
      if (!record) throw new Error("the library has no magpie-haiou-plugin after import");
      log(`imported with ${record.skills?.length || 0} skills and ${record.mcp?.length || 0} MCP servers`);
    }

    if (!grouped || !hadRecord || state.version !== version) {
      const slug = repoSlug(source);
      const args = [path.join(root, "tools", "group-skills.mjs"), "--lib", path.join(home, "library.json")];
      if (slug) args.push("--repo", slug);
      const output = run(process.execPath, args, 120000).trim();
      log(`grouped: ${output.split(/\r?\n/).pop()}`);
    }

    if (!hadRecord || state.instructionsHash !== instructionsHash || state.version !== version) {
      run(cli, ["library", "instructions", "set", combinedPath], 120000);
      instructionsAgents(cli, record);
      run(cli, ["library", "sync"], 15 * 60 * 1000);
      log("shared instructions written");
    }

    writeJSONAtomic(statePath, {
      version,
      source: normaliseRepo(record.source) || source,
      instructionsHash,
      grouped: true,
      installedAt: new Date().toISOString(),
    });
    log(`done ${version}`);
  } catch (error) {
    log(`FAILED: ${error?.stack || error}`);
  } finally {
    try {
      if (lock !== null) fs.closeSync(lock);
    } catch {}
    try {
      fs.unlinkSync(lockPath);
    } catch {}
  }
}

main();
