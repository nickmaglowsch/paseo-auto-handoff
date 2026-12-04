// Run: node --experimental-strip-types test/sections.check.ts
import assert from "node:assert";
import { missingSections } from "../server/sections.ts";

const all = ["Task", "Context", "Relevant files", "Current state", "What was tried", "Decisions", "Next steps", "Acceptance criteria", "Constraints"];
const full = all.map((s) => `## ${s}\nsomething real\n`).join("\n");
assert.deepEqual(missingSections(full), []);
assert.deepEqual(missingSections(full.replace("## Task\nsomething real\n", "## Task\n\n")), ["Task"]);
assert.deepEqual(missingSections(full.replace("## Constraints\nsomething real\n", "")), ["Constraints"]);
assert.equal(missingSections("## Next steps\nx\n".repeat(50)).length, 8);
console.log("sections check ok");
