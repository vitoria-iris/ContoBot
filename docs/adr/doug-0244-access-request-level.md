# doug-0244 — An access request says its level

Accepted. Amends ADR 0015 (what `request_permission` asks for) and builds on ADR 0016 (scopes per agent) and ADR 0162 (approvals in words).

## Context

An agent without access to a connected app asks for it with a card. Approving that card turned on every tool of the app, to read and to write, and the card did not say so. The agent's page already has two levels, "Read" and "Read and write", but a person could not pick one from the request.

## Decision

1. **The agent says the level.** `request_permission` takes `access: "read" | "write"` for a connector, the least the request needs. Without it no card is posted. A refusal and `find_tools` name the level the tool needs.
2. **The person gives the level.** The card offers read only, or read and write, with what each does. The level given is written into the stored call and its hash in the decision's transaction, so what runs is what was given, whatever the agent asked. `decideApproval` takes `access`; a level the request does not offer is refused (`approval.access_unavailable`) and nothing is decided.
3. **No new permission.** Read grants the scopes the agent's page grants for "Read", write grants the whole connection (`connector:*`). The level is not stored: the grants are, and the Tool Gateway reads them again on every call. So the same block holds for a backup AI, a computer brain, a mini-app, git and another agent, each by its own grants.
4. **What is not known to only read is a write.** A tool nobody classified never runs at the read level, nor one that only its name says reads, nor one its server starts marking as destructive. A tool the app gains later comes in the same way.
5. **An app that can't separate the two says so.** When no tool of the connection is classified as a read, or one tool does everything, the card has one level and says that approving gives both. The agent can't ask to only read there.
6. **Writing is asked for later with a new card.** An agent that reads can ask for `write`. Refusing it leaves reading as it was. Turning a level on never takes away a grant the agent has.
7. **Requests from before keep their meaning.** A waiting card with no level gives the whole, unless the person picks reading.
8. **In bulk and in words.** "Approve all" gives each request what it asked, or what was picked on its card. `decide_approvals` has `read_only`, which only lowers: a request that can't be given to read only stays waiting.

Who may decide, the approval of sensitive actions and the runs that only read (doug-0242) are unchanged.

## Consequences

- Private mail stays apart: neither level gives Gmail's scopes on Google Workspace.
- An agent held to reading can still ask another agent that may write. That agent acts by its own access, as before.
- Whether a tool reads is what its classification says. A service that mislabels a write as a read is believed until an admin corrects it.
- An older app or a push notification sends no level, so it approves the level asked, which the title says.

## Alternatives considered

- **A third state on the agent, "read only".** It would be a second place for the same fact, and the two could disagree.
- **Deciding the level on the server from the tools the agent tried.** The person would still not see what they are giving.
