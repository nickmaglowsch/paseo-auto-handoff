// Run: node --experimental-strip-types test/sections.check.ts
import assert from "node:assert";
import { mkdtemp, readFile, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canClearInPlace, assertFree, missingSections, prepareHandoffDir, readNote, recordedAfter } from "../server/sections.ts";

const all = ["Task", "Context", "Relevant files", "Current state", "What was tried", "Decisions", "Next steps", "Acceptance criteria", "Constraints"];
const full = all.map((s) => `## ${s}\nsomething real\n`).join("\n");
assert.deepEqual(missingSections(full), []);
assert.deepEqual(missingSections(full.replace("## Task\nsomething real\n", "## Task\n\n")), ["Task"]);
assert.deepEqual(missingSections(full.replace("## Constraints\nsomething real\n", "")), ["Constraints"]);
assert.equal(missingSections("## Next steps\nx\n".repeat(50)).length, 8);
const claude = { provider: "claude", model: "opus", thinking: "high" };
const keep = { successorProvider: "", successorThinking: "" };
assert.equal(canClearInPlace(claude, keep), true);
assert.equal(canClearInPlace(claude, { successorProvider: "claude/opus", successorThinking: "high" }), true);
assert.equal(canClearInPlace(claude, { ...keep, successorProvider: "claude/sonnet" }), false);
assert.equal(canClearInPlace(claude, { ...keep, successorThinking: "low" }), false);
assert.equal(canClearInPlace({ ...claude, provider: "codex" }, keep), false);
assert.equal(canClearInPlace({ ...claude, model: null }, keep), false);
const ws = await mkdtemp(join(tmpdir(), "handoff-"));
await prepareHandoffDir(ws);
assert.equal(await readFile(join(ws, ".handoff/.gitignore"), "utf8"), "*\n");
await writeFile(join(ws, ".handoff/.gitignore"), "custom\n");
await prepareHandoffDir(ws);
assert.equal(await readFile(join(ws, ".handoff/.gitignore"), "utf8"), "custom\n"); // kept
const ws2 = await mkdtemp(join(tmpdir(), "handoff-")), outside = await mkdtemp(join(tmpdir(), "outside-"));
await symlink(outside, join(ws2, ".handoff"));
await assert.rejects(prepareHandoffDir(ws2), /is a link/);
const ws3 = await mkdtemp(join(tmpdir(), "handoff-"));
await mkdir(join(ws3, ".handoff"));
await symlink(join(outside, "victim"), join(ws3, ".handoff/.gitignore")); // dangling link out of the workspace
await prepareHandoffDir(ws3);
await assert.rejects(readFile(join(outside, "victim")), /ENOENT/); // not followed
const note = join(ws, ".handoff/n.md");
await assertFree(note);
await writeFile(note, "## Task\nx\n");
assert.equal(await readNote(ws, note, 0), "## Task\nx\n");
assert.equal(await readNote(ws, note, Date.now() + 60_000), ""); // stale
await writeFile(join(outside, "secret"), "outside");
const linked = join(ws, ".handoff/l.md");
await symlink(join(outside, "secret"), linked);
await assert.rejects(assertFree(linked), /already exists/); // a planted link blocks the write
assert.equal(await readNote(ws, linked, 0), ""); // and is never read

// send() resolves before the snapshot shows the prompt: wait for lastUserMessageAt to move off the old value.
{
  const seen = ["t1", "t1", "t2", "t3"];
  assert.equal(await recordedAfter(async () => seen.shift(), "t1", 1_000, 1), "t2");
  await assert.rejects(recordedAfter(async () => "t1", "t1", 20, 1), /never recorded/);
  assert.equal(await recordedAfter(async () => "t1", undefined, 1_000, 1), "t1"); // no earlier message at all
}
console.log("sections check ok");
