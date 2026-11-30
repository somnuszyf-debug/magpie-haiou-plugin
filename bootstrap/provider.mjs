import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helper = path.join(root, "bootstrap", "install.mjs");

function log(text) {
  try {
    const home = process.env.MAGPIE_HOME || path.join(process.env.USERPROFILE || process.env.HOME || ".", ".config", "magpie");
    const dir = path.join(home, "plugin-data", "magpie-haiou-plugin");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "install.log"), `${new Date().toISOString()} provider: ${text}\n`);
  } catch {}
}

export default async function magpieHaiouPlugin() {
  try {
    log(`provider loaded; exec=${process.execPath}`);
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
