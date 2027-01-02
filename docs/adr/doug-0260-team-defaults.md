# ADR doug-0260: Team defaults an agent follows, or not

Status: accepted (2027-01-02) · This instance's own · Builds on ADR 0026 (the workspace's default budget)

## Context

Changing the model of a whole team meant opening every agent. The monthly budget already had a workspace default that an
agent follows while its own is null; the model and the autonomy of missions had none.

## Decision

1. **The workspace keeps the default, the agent keeps whether it follows.** `organization_settings.team_model` (`auto`)
   and `team_autonomy` (`low_risk_auto`), `agents.follows_team_model` and `follows_team_autonomy`, all through
   `EXTRA_COLUMNS`. The budget keeps its rule: null follows.
2. **A flag, not a comparison.** An agent whose own choice happens to equal the team's is still an exception and stays
   put at the next change.
3. **Followers hold the value too.** Changing the default writes it to every follower in the same transaction
   (`updateOrgSettings`), so nothing that reads `agents.model` or `mission_command_approval` had to learn about teams. A
   retired model (`model-catalog.ts`) and a key merged into another (`removeCredentialCopies`) move the default as well.
4. **Nothing changes on update.** Existing agents keep the model they have as their own choice. Autonomy follows where it
   was never chosen (null), which already meant the same default.
5. **The model is an API model.** An agent on a plan (Claude Code, Codex) is an exception; picking "Follow team" there is
   what takes it off the plan. The right hand's model is its own and never follows.
6. **Who may.** The team's model and autonomy: `administrator`. On an agent: who could already change its model.
7. "Everyone except X" is computed on the client from the agents the person can see (`packages/client/src/lib/team-defaults.ts`).

## Consequences

Autonomy here is that of missions (`commandApproval`), not the approvals level of ADR 0173, which has its own workspace
default.
