# ADR doug-0258: An agent's skills can apply on their own

- Status: Accepted
- Date: 2027-01-02

## Context

An agent makes skills and fixes them (ADR 0120). Some of those changes are in use at once: a skill asked for in the
person's own words, a fix to the agent's own skill. The others wait for a card: what was written after reading content
from outside, words that were not the person's own (a task's title, a teammate's answer), a skill a person made while
"Agents improve skills by themselves" is off, a locked one. People who trust one agent clicked the same card every day.

Inspired by Tucano's "An agent's skills can apply on their own" (0.9.0). The idea only, no code copied.

Two things had to be true before an automatic change was fair, and neither was:

- The receipt under the reply had no Undo button, and the server took an undo for five minutes only.
- An agent reads its own revision of a skill (`agent_skills.installed_revision`). Undo put `skills.body` back and left
  that revision, so the agent went on with the changed text. A change to a skill other agents use could not be undone.

## Decision

1. `agents.skills_auto`, off by default, changed by whoever manages the agent. It is the agent's own: copies of it in
   other workspaces do not take it, and the right hand does not have it.
2. On, a skill the agent creates or changes is in use at once, only when the run's trust is high (`learnTrust`): a
   person typed the request in ContoBot's own apps and nothing was read from outside, in the run or in the conversation
   it reads. A page, an email, a connected app's answer, a routine's feed or a relayed message keeps the card.
3. On, these still wait or are refused as before: a locked skill, one a person set to "no" for agents' changes, files
   that run as code, a skill of another agent, a house skill, a person who may not edit the agent, and a workspace
   that turned skill learning off.
4. Its receipt carries `params.auto` and shows in calm chat too, where the others do not. Under the sentence it says "Already in use", with Undo at the end of the line for
   the person it was done for and whoever manages the agent. It keeps a row of its own. Undo works for seven days
   (`SKILLS_AUTO_UNDO_MS`), since the reply may be read the next day. A fix made by the learn job after the reply was
   posted joins that reply's receipts.
5. Undo gives the agent the old text back (`flipAgentSkillChange`): the skill's text and files, and the revision the
   agent reads. For a skill other agents use, only this agent's revision moves, and the files everyone reads. Where the
   skill changed since, nothing is touched and the person is told. The undo on the skill's page follows the same rule.
6. An agent's `read_skill_file` and its copied folder read the files of the skill's version, not of its revision.

Off, nothing changes: the same cards, the same receipts.

## Consequences

- Two automatic changes to one skill undo from the last one back.
- The background memory reviewer (doug-0096) and updates from a skill's link keep their own rules.
