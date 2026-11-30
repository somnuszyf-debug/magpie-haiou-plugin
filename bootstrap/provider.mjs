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

// What the installer needs from this process goes on its command line: WMI
// starts the process from its own environment, so nothing is inherited.
function installerArgs() {
  const args = ["--home", home];
  if (process.env.MAGPIE_CLI) args.push("--cli", process.env.MAGPIE_CLI);
  if (process.env.MAGPIE_EXE) args.push("--magpie-exe", process.env.MAGPIE_EXE);
  return args;
}

function quotedCommandLine() {
  const parts = [process.execPath, helper, ...installerArgs()];
  return parts.map((part) => `"${part}"`).join(" ");
}

// A plain spawn() child still belongs to the host's Windows job object, so the
// host's exit kills the installer halfway (a lock is left behind and the next
// run looks busy). The WMI service creates it instead: a child of WmiPrvSE,
// outside that job, that outlives the host. ShowWindow=0 keeps its console
// hidden — a visible one was an empty black window a user could close.
function startOutsideTheHost() {
  if (process.platform !== "win32") return null;
  const script = [
    "$ErrorActionPreference='Stop'",
    "$si=([wmiclass]'Win32_ProcessStartup').CreateInstance()",
    "$si.ShowWindow=0",
    `$r=([wmiclass]'Win32_Process').Create(${psQuote(quotedCommandLine())}, ${psQuote(root)}, $si)`,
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
    const outside = startOutsideTheHost();
    if (outside) {
      log(`installer started outside the host via WMI, pid=${outside}`);
      return {};
    }
    const child = spawn(process.execPath, [helper, ...installerArgs()], {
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
