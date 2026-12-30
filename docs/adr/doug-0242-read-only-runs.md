# doug-0242 — Runs that only read

Accepted. Amends ADR 0109 (§1, which left no read-only run) and ADR 0106 (its webhook trigger gains an option). Builds on ADR 0053's one table of what a run may do.

## Context

A webhook brings text from whoever holds its address. The run it starts has the agent's own tools, so a sentence in that text can lead the agent to change its memory, the Drive or the wiki, run code or write to someone. The untrusted envelope and the approvals lower the odds and do not remove them. Some routines only need to look at what arrived and say what they saw.

## Decision

1. **An option of the webhook trigger, off by default.** `routines.read_only` (made by `EXTRA_COLUMNS`), shown and changed as `trigger.readOnly`. A change that leaves it out keeps it, a trigger of another type clears it. Existing routines are unchanged. A person turns it on or off: an agent's tools show it and can't set it.
2. **The run carries it.** A firing copies the option into its brief (`RoutineBrief.readOnly`), so a change made while it runs applies from the next one. `readOnlyRun(authority)` is the one question the engine asks. Another trigger can use it by setting the same field of the brief.
3. **The Tool Gateway holds it**, when it lists tools and again on every call (`tools/run-policy.ts`). What is allowed is named: reads, the tool directories (what is behind them is judged on its own), the run's report (`hand_off`), its goal and result, and `request_approval`. Anything else is refused, a tool made later too. A refusal is not a card: no approval level, standing rule, own action or approval ahead lifts it.
4. **A computer brain is locked to our tools** for that turn, as an app's run already is, because its own shell and files don't pass through the gateway. A computer whose version can't lock is refused the turn.
5. **Nothing is learned from it.** No memory, skill or memory review comes out of such a run, since those are writes made after it.
6. **What it wakes only reads too.** The report can carry the text it read, so a run woken by the report or by its work keeps the option, whichever agent it is. A person's message never joins such a run and starts one of their own, with the agent's tools. News of a run that only reads never joins one that may act, nor the other way round.
7. **An approval is an answer, not a key.** The agent asks with `request_approval` and says why. The yes doesn't open the run: it is reported, and a person has the work done from the conversation.

8. **A backup AI is held the same way.** When the agent's AI stops halfway and another goes on (a model or a computer), the question is asked again of the same run: its tools are the reads, and a computer's turn is locked.

## Consequences

- A tool that both reads and writes is refused whole: the browser, a connected app's SQL tool with a write scope. `web_search` and `web_fetch` stay, so a run can still make GET requests to addresses it chooses. This option protects what the agent can change, not what it can look up.
- Whether a connected app's tool reads is what its scope says. A service that mislabels a write as a read is believed.
- A person who acts on the report acts with what the outside text said in front of the agent. That is their decision, as with any message.

## Alternatives considered

- **Only telling the agent.** The text it has to resist reaches it by the same channel.
- **Letting an approval lift the block for one call.** The card would be written by a run that outside text may be steering, and the option would stop meaning that nothing can change.
- **Bringing back `routines.access`.** ADR 0109 made every stored value read as `act`. Giving the old values a meaning again would change routines nobody touched.
