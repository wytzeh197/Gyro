# Gyro as the shared agent cockpit

**Date:** 2026-12-08
**Status:** product idea, from the coding-agent context research the same day
**Fits:** open-source cockpit in front of Claude Code, Cursor, Codex, and the other agents Gyro already runs

## The idea

Gyro is the place a project’s agents share one memory, one approval policy, and one spend cap.

The memory is a project file the person controls (`.gyro/memory.md` already is). Every agent Gyro dispatches reads the same selected facts. Approvals, secret checks, and the action log are Gyro’s, so a rule does not get weaker because the session got long or the model changed. Spend is one budget across providers, not a separate ceiling inside each vendor account.

Sell that as the cockpit. Do not spin it out as a memory API.

## Why this shape

Developers already pay for the agents. Stack Overflow’s 2026 survey (30,903 responses) has 65.9% using a coding assistant or agent. At SF Ruby Conf in November 2026, 69% of a startup-heavy sample used two or more agents, 59% paid $100 or more a month for agents, and 28% paid $20–$50. The sample size was not published.

What they do not have is one project memory those agents share:

- Stack Overflow: 53.4% say needed context is spread across too many tools. 85.2% want agents to have project requirements. 73.3% want the code and docs. 44.0% want prior decisions. 53.6% want memory controlled by themselves, 11.1% by the team, 14.2% want no retained memory (n=12,825).
- Feedback Bench, 31 Aug–6 Dec 2026: 291 user-weeks where a new session starts blank, 167 where context never crosses tools, and a long-session decay complaint share of 82.5% (1,416 rated user-weeks). Quotes on that bench were not reopened on Reddit or X.
- Claude, Codex, and Cursor each keep their own notes. `AGENTS.md` is the shared instruction file (60k+ open-source projects, Agentic AI Foundation). Claude’s docs say those files are context, not a block. Learned memory stays inside one vendor.

A local, user-controlled project memory matches the survey. An org-wide memory platform does not.

## What Gyro already has

This is a sharpening of the current product, not a new subsystem.

| Piece | Today | The idea uses it as |
| --- | --- | --- |
| Project memory | `.gyro/memory.md`, selected into every fresh chat, not owned by a provider. See `docs/features/project-memory.md`. | The one memory. Keep it in the repo, bounded, and human-editable. |
| Permissions | Ask, Approve for Me, Full Access, with provider-specific leftovers. See `docs/permissions.md`. | The safety layer that still holds after a long thread, because the host enforces it. |
| Usage safety | Ledger, budgets, preflight, and breakers are built. Visibility is partial. See `docs/usage-safety.md`. | The spend cap across agents. Finish the part a person can see and trust. |

Agents used outside Gyro still keep their own memory. The idea only holds while the work runs through Gyro.

## What to build next

1. **One memory, checked.** Facts stay in `.gyro/memory.md`. Show when an entry is stale, superseded, or contradicted. Do not let the agent treat its own unverified note as current. Stack Overflow and the bench both describe memory that is loaded and then ignored or wrong.
2. **Handoff that is the memory.** A model switch or a new chat continues from the same facts, the open task, and what was already verified. The differentiation plan already calls for this (`docs/plans/gyro-differentiation-implementation.md`).
3. **Approvals that are the product.** Secret paths, pushes, and destructive commands stay on Gyro’s policy for every provider. Markdown in `CLAUDE.md` or `AGENTS.md` is a hint. The host decision is the rule.
4. **One spend number.** A person sets a budget. Gyro pauses with a reason when it is hit, across providers, and shows what was spent. Layer 4 in `docs/usage-safety.md` is the remaining gap.
5. **Action log the person can read.** What ran, what was blocked, which memory facts were sent. Enough to answer “why did it do that?” after a compaction or a provider switch.

## What not to build

- A hosted memory product, an embeddings index, or an MCP memory server as the business. Mem0 leads a fragmented category at 20% of 1,392 Stack Overflow respondents who were asked about memory tools, and it no longer sells a $19 plan to new accounts. Pieces charges $18.99 per user per month for personal capture. That is a different product.
- Enterprise codebase search. Sourcegraph starts at $16k a year. Harness bought Augment’s Context Engine on 8 Oct 2026. Gyro does not win that market.
- Org-controlled memory. The survey majority wants personal control.

Pricing that fits the evidence: the cockpit stays open source. If something is paid later, it is team logs and shared spend controls, monthly, not a one-time license. No one-time price for a memory layer could be verified. Sublime Text’s $99 license is an editor, not this.

## Risks

Shared instruction files and per-agent memory already shipped in 2026. Claude auto-memory is on by default. Codex memories exist and start off. Harness owns the enterprise code index and says Cosmos has shared review memory and budget controls inside its own agents.

None of those vendors will enforce policy inside a competitor’s loop. That gap stays while people keep more than one agent. Stack Overflow’s agent users: Claude Code 65.5%, Copilot 58.7%, Codex 29.5%, Cursor 25.5% (n=12,255). If one agent becomes enough that people stop switching, the cockpit’s reason shrinks. That is the risk to watch, and it has not happened yet.

## Sources

- [Stack Overflow Developer Survey 2026](https://survey.stackoverflow.co/2026)
- [AI memory retention](https://survey.stackoverflow.co/2026/ai/data/ai-retain)
- [AI tool usage](https://survey.stackoverflow.co/2026/ai/data.md)
- [Feedback Bench, long-session decay](https://feedbackbench.com/coding-agents/criteria/context.long_context_decay.md)
- [Feedback Bench, memory across sessions](https://feedbackbench.com/coding-agents/criteria/context.session_memory.md)
- [AGENTS.md](https://agents.md/)
- [How Claude remembers your project](https://code.claude.com/docs/en/memory)
- [State of Agentic Engineering 2026](https://www.superconductor.com/state-of-agentic-engineering-2026)
- [Harness acquires Augment Code, 8 Oct 2026](https://www.harness.io/press-and-news/harness-acquires-augment-code)
- [Augment pricing](https://www.augmentcode.com/pricing)
- [Sourcegraph pricing](https://sourcegraph.com/pricing)
- [Greptile pricing](https://www.greptile.com/pricing)
- [Mem0 pricing](https://mem0.ai/pricing)
- [Supermemory pricing](https://supermemory.ai/pricing/)
- [Pieces pricing](https://pieces.app/pricing)
- [Claude Code compaction issue #91351](https://github.com/anthropics/claude-code/issues/91351)

Company revenue, a verified one-time price for a memory layer, and the original permalinks behind Feedback Bench quotes were not verified.
