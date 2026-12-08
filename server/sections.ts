// Small helpers, node built-ins only: testable with plain node (test/sections.check.ts).
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
