// No imports: testable with plain node (test/sections.check.ts).
export const SECTIONS = ["Task", "Context", "Relevant files", "Current state", "What was tried", "Decisions", "Next steps", "Acceptance criteria", "Constraints"];

export function missingSections(body: string) {
  return SECTIONS.filter((name) => {
    const m = new RegExp(`^## ${name}[ \\t]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(body);
    return !m || !m[1].trim();
  });
}
