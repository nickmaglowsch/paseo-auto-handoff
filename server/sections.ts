// Small helpers, node built-ins only: testable with plain node (test/sections.check.ts).
import { lstat, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
export const SECTIONS = ["Task", "Context", "Relevant files", "Current state", "What was tried", "Decisions", "Next steps", "Acceptance criteria", "Constraints"];

export function missingSections(body: string) {
  return SECTIONS.filter((name) => {
    const m = new RegExp(`^## ${name}[ \\t]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(body);
    return !m || !m[1].trim();
  });
}

// In place = send /clear to the same agent: only Claude is verified to start a fresh session that
// way, and the model, mode and thinking cannot change in place, so any switch needs a new agent.
export function canClearInPlace(
  old: { provider: string; model: string | null; thinking: string | null },
  s: { successorProvider: string; successorThinking: string },
) {
  if (old.provider !== "claude" || !old.model) return false;
  const same = `${old.provider}/${old.model}`;
  return (s.successorProvider || same) === same && (!s.successorThinking || s.successorThinking === old.thinking);
}

// Creates <cwd>/.handoff and returns its path. Refuses a .handoff that is a link (or sits behind one),
// so notes never land outside the workspace, and never overwrites an existing .gitignore there.
export async function prepareHandoffDir(cwd: string) {
  const dir = join(cwd, ".handoff");
  await mkdir(dir, { recursive: true });
  if ((await realpath(dir)) !== join(await realpath(cwd), ".handoff")) throw new Error(`${dir} is a link; refusing to write outside the workspace`);
  // "wx" creates only: it keeps existing ignore rules and does not follow a link at that path.
  await writeFile(join(dir, ".gitignore"), "*\n", { flag: "wx" }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "EEXIST") throw e;
  });
  return dir;
}

// The note path must be free before the writer runs, so a planted link can't redirect the write.
// (Not pre-created: Claude refuses to overwrite a file it has not read.)
export async function assertFree(path: string) {
  const hit = await lstat(path).then(() => true, (e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? false : Promise.reject(e)));
  if (hit) throw new Error(`${path} already exists; refusing to reuse it`);
}

// Reads the note only if it still resolves to <cwd>/.handoff/<name> and was written after `since`.
// ponytail: check-then-read; a swap in between needs a racer inside the workspace, which could already
// write anywhere the agent can. Read through one descriptor if that ever matters.
export async function readNote(cwd: string, path: string, since: number) {
  const real = await realpath(path).catch(() => "");
  if (real !== join(await realpath(cwd), ".handoff", basename(path))) return "";
  const info = await stat(real);
  return info.isFile() && info.mtimeMs >= since ? readFile(real, "utf8") : "";
}

// `send()` resolves once the daemon accepts a prompt, before the agent snapshot shows it. Read
// `lastUserMessageAt` until it moves off `prev`: the first new value is that prompt when the agent was idle.
export async function recordedAfter(
  read: () => Promise<string | null | undefined>,
  prev: string | null | undefined,
  timeoutMs = 30_000,
  intervalMs = 250,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const at = await read();
    if (at && at !== prev) return at;
    if (Date.now() >= deadline) throw new Error("the prompt was never recorded as the agent's last message");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
