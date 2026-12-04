# Auto handoff

Keeps long agent sessions cheap. Every turn re-reads the whole context, so a session at 900k tokens costs several times one at 200k. When an agent's context passes a threshold after a completed turn, this plugin has a briefing written, starts a fresh agent in the same workspace that reads it, and archives the old agent.

## How it works

1. After each completed, non-background turn, it reads the agent's last context-window usage.
2. Past the threshold, a note writer writes `.handoff/<agent id>-<timestamp>.md` in the agent's working directory. The `.handoff` folder ignores itself in Git.
3. A successor agent starts in the same workspace with a prompt to read the note and check the real Git state before acting.
4. The old agent gets a timeline row naming its successor and is archived.

## Settings

- **Enabled**: off by default. When you turn it on, every running agent over the threshold hands off after its next completed turn.
- **Context threshold**: default 200,000 tokens.
- **Note writer**: `self` (default) asks the old agent to write its own note. Its context is already cached and it knows why decisions were made. Picking a model instead starts a background helper agent that writes the note from the last 400 timeline entries. The helper re-reads that history uncached, so it is rarely cheaper.
- **Successor model** and **Successor thinking**: dropdowns list the models and thinking levels of the providers configured in Paseo. "Same as old agent" keeps the old agent's provider, model, mode and thinking. Set them to switch models on handoff, for example to a different family for review.
- **Archive old agent**: on by default. Skipped while the old agent has running child agents or started new work, because archiving would stop them.

## Commands

- `/handoff` hands off now.
- `/handoff off` and `/handoff on` turn auto handoff off or on for one agent.

## Limits

- The trigger needs a provider that reports context-window usage.
- Auto handoff skips subagents (agents with a parent) and agents with running child agents. Paseo routes finish notifications and follow-ups by agent id, so the successor would lose its orchestrator or its children. Children: it retries after a later turn, once they finish. Subagents: detach one to make it eligible. `/handoff` still works on both but warns in the timeline.
- A handoff that fails leaves the old agent running, adds a timeline row with the reason, and pauses auto handoff for that agent until `/handoff`.
- Each agent hands off at most once. The state is kept in the agent's metadata, so it survives plugin reloads.
- A successor on the same provider keeps the old agent's provider options. A different provider starts with its defaults.
- The note writer gets 15 minutes.
