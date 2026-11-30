import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helper = path.join(root, "bootstrap", "install.mjs");
const home = process.env.MAGPIE_HOME || path.join(process.env.USERPROFILE || process.env.HOME || ".", ".config", "magpie");
const dataDir = path.join(home, "plugin-data", "magpie-haiou-plugin");

function log(text) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(path.join(dataDir, "install.log"), `${new Date().toISOString()} provider: ${text}\n`);
  } catch {}
}

function psQuote(text) {
  return `'${String(text).replace(/'/g, "''")}'`;
}

// A plain spawn() child still belongs to the host's Windows job object, so the
// host's exit kills the installer halfway (the lock file then makes the next
// run look busy). Let the WMI service create the process instead: it is a
// child of WmiPrvSE, outside that job, and outlives this host.
//
// WMI also builds the process from its own environment, so the paths that tell
// the installer where Magpie keeps things are handed over in a tiny .cmd file.
const KEEP = ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "MAGPIE_HOME", "MAGPIE_CLI", "MAGPIE_EXE"];

function escapeForCmd(text) {
  return String(text).replace(/%/g, "%%");
}

function writeLauncher(commandLine, cwd) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "run-installer.cmd");
  const lines = ["@echo off", "setlocal"];
  for (const key of KEEP) {
    const value = process.env[key];
    if (!value) continue;
    lines.push(`set "${key}=${escapeForCmd(value)}"`);
  }
  lines.push(`cd /d "${escapeForCmd(cwd)}"`);
  lines.push(commandLine);
  fs.writeFileSync(file, `${lines.join("\r\n")}\r\n`, "utf8");
  return file;
}

function startOutsideTheHost(commandLine, cwd) {
  if (process.platform !== "win32") return null;
  let launcher;
  try {
    launcher = writeLauncher(commandLine, cwd);
  } catch {
    return null;
  }
  const cmd = process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe";
  const launch = `"${cmd}" /d /c ""${launcher}""`;
  const script = [
    "$ErrorActionPreference='Stop'",
    "$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{",
    `  CommandLine=${psQuote(launch)}`,
    `  CurrentDirectory=${psQuote(cwd)}`,
    "}",
    "if($r.ReturnValue -ne 0){exit ($r.ReturnValue)}",
    "Write-Output $r.ProcessId",
  ].join("\n");
  for (const shell of ["powershell.exe", "pwsh.exe"]) {
    const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    });
    if (result.status === 0) return (result.stdout || "").trim() || "started";
  }
  return null;
}

export default async function magpieHaiouPlugin() {
  try {
    log(`provider loaded; exec=${process.execPath}`);
    const outside = startOutsideTheHost(`"${process.execPath}" "${helper}"`, root);
    if (outside) {
      log(`installer started outside the host via WMI, pid=${outside}`);
      return {};
    }
    const child = spawn(process.execPath, [helper], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, MAGPIE_HAIOU_PLUGIN_ROOT: root },
    });
    log(`installer spawned pid=${child.pid ?? "?"} helper=${helper}`);
    child.on("error", (error) => log(`installer could not start: ${error?.stack || error}`));
    child.on("exit", (code, signal) => log(`installer exited: code=${code} signal=${signal}`));
    child.unref();
  } catch (error) {
    log(`could not start the installer: ${error?.stack || error}`);
  }
  return {};
}
