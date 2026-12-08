// Installs the hook that lets Cursor's CLI tell Herdr when it is ready, working
// or finished. Without it Workflows cannot run Cursor steps: Herdr learns an
// agent's status only from the agent itself, and Cursor reports none.
//
// Copies cursor-herdr-status.sh to ~/.cursor/hooks/herdr-status.sh and adds it
// to ~/.cursor/hooks.json, keeping any other hooks. Run it again at any time:
// it replaces only its own entries. Run it on every machine that runs Cursor steps.
import { chmod, copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Cursor hook events and the status each one reports.
export const HOOK_EVENTS = { sessionStart: "idle", beforeSubmitPrompt: "working", stop: "idle" };
export const HOOK_SCRIPT = "herdr-status.sh";

// The hooks configuration with this hook's entries in place of any earlier ones.
export function withStatusHook(config, script) {
  const hooks = { ...(config.hooks ?? {}) };
  const command = `'${script.replaceAll("'", "'\\''")}'`;
  for (const [event, state] of Object.entries(HOOK_EVENTS)) {
    const others = (Array.isArray(hooks[event]) ? hooks[event] : []).filter(h => !String(h?.command ?? "").includes(HOOK_SCRIPT));
    hooks[event] = [...others, { command: `${command} ${state}` }];
  }
  return { ...config, version: config.version ?? 1, hooks };
}

export async function installCursorHook({ home = homedir(), source = join(dirname(fileURLToPath(import.meta.url)), "cursor-herdr-status.sh") } = {}) {
  const file = join(home, ".cursor", "hooks.json"), script = join(home, ".cursor", "hooks", HOOK_SCRIPT);
  let text = null, config = {};
  try { text = await readFile(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (text !== null) {
    try { config = JSON.parse(text); } catch { throw new Error(`${file} is not valid JSON. Fix it, then run this again.`); }
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error(`${file} does not hold a hooks configuration object.`);
  }
  await mkdir(dirname(script), { recursive: true });
  await copyFile(source, script);
  await chmod(script, 0o755);
  const next = `${JSON.stringify(withStatusHook(config, script), null, 2)}\n`;
  if (next === text) return { file, script, changed: false, backup: null };
  const backup = text === null ? null : `${file}.bak`;
  if (backup) await writeFile(backup, text);
  const temporary = `${file}.tmp-${process.pid}`;
  await writeFile(temporary, next);
  await rename(temporary, file);
  return { file, script, changed: true, backup };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await installCursorHook();
    console.log(result.changed
      ? `Installed Cursor's Herdr status hook in ${result.file}${result.backup ? ` (previous file saved as ${result.backup})` : ""}.`
      : `Cursor's Herdr status hook is already installed in ${result.file}; its script is up to date.`);
    console.log("Refresh agents in Workflows to use Cursor steps. New Cursor sessions report their status; restart any open ones.");
  } catch (e) {
    console.error(`Could not install the hook: ${e.message}`);
    process.exitCode = 1;
  }
}
