# Auto handoff

Keeps long agent sessions cheap. Every turn re-reads the whole context, so a session at 900k tokens costs several times one at 200k. When an agent's context passes a threshold after a completed turn, this plugin has a briefing written and gives the agent a fresh context that starts from it. Claude agents keep going in the same tab: the old conversation stays there to read, but the model no longer sees it. Other providers, or a switch of model, get a new agent instead.

## How it works

1. After each completed, non-background turn, it reads the agent's last context-window usage.
2. Past the threshold, a note writer writes `.handoff/<agent id>-<timestamp>.md` in the agent's working directory. The `.handoff` folder ignores itself in Git.
3. **In place** (Claude, same model and thinking): the plugin sends `/clear` to the same agent, adds a "Context cleared" row to its timeline, and prompts it to read the note and check the real Git state before acting. The agent id stays the same, so orchestrators and child agents keep reaching it.
4. **New agent** (any other provider, or a different successor model or thinking): a successor starts in the same workspace with the same prompt. The old agent gets a timeline row naming its successor and is archived.

## Settings

- **Enabled**: off by default. When you turn it on, every running agent over the threshold hands off after its next completed turn.
- **Context threshold**: default 200,000 tokens.
- **Note writer**: `self` (default) asks the old agent to write its own note. Its context is already cached and it knows why decisions were made. Picking a model instead starts a background helper agent that writes the note from the last 400 timeline entries. The helper re-reads that history uncached, so it is rarely cheaper.
- **Successor model** and **Successor thinking**: dropdowns list the models and thinking levels of the providers configured in Paseo. "Same as old agent" keeps the old agent's provider, model, mode and thinking. Set them to switch models on handoff, for example to a different family for review.
- **Archive old agent**: on by default, new-agent handoffs only. Skipped while the old agent has running child agents or started new work, because archiving would stop them.

## Commands

- `/handoff` hands off now.
- `/handoff off` and `/handoff on` turn auto handoff off or on for one agent.

## Limits

- The trigger needs a provider that reports context-window usage.
- In place is verified on Claude only. Other providers always get a new agent.
- A new-agent handoff skips subagents (agents with a parent) and agents with running child agents. Paseo routes finish notifications and follow-ups by agent id, so the successor would lose its orchestrator or its children. Children: it retries after a later turn, once they finish. Subagents: detach one to make it eligible. `/handoff` still works on both but warns in the timeline. In-place handoffs keep the id, so they do not skip these.
- If `/clear` does not start a new session, the handoff fails and the context stays as it was. If resuming fails after the clear, the timeline names the note to point the agent at.
- A handoff that fails leaves the old agent running, adds a timeline row with the reason, and pauses auto handoff for that agent until `/handoff`.
- An agent hands off to a new agent at most once. In place it can hand off again, but not on the turn right after a clear. The state is kept in the agent's metadata, so it survives plugin reloads.
- A successor on the same provider keeps the old agent's provider options. A different provider starts with its defaults.
- The note writer gets 15 minutes.
