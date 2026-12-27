# doug-0232: Silencing one agent's notifications

Status: accepted. This instance's own. 2026-12-27. Builds on ADR 0071 §8 (each person chooses what notifies them).

## Context

A person chooses what notifies them by category. An agent that talks too much could only be quieted by turning a
category off, which quiets every other agent too. And an agent's messages aren't its requests: silencing the first must
not leave it stopped on an approval nobody saw.

## Decision

- Each person chooses, per agent and workspace, two things apart: its **requests** (`approvals`: the `waiting` category,
  so approvals, questions, secrets and a browser handed over) and its **messages** (everything else it does). Kept as ids
  in `mutedMessages` and `mutedApprovals` of `organization_members.notice_prefs`, so no migration.
  `PUT …/notification-prefs/agents/{agentId}` `{messages?, approvals?}`; what is left out stays.
- Silenced, it reaches no device of the person: no push, banner, island or sound. The inbox, its counts and "Esperando
  você" keep everything, and the agent itself is told nothing.
- A notification is silenced only when everyone in it is an agent silenced for it (`agentsMuted`). Someone else joining a
  thread row only that agent was in pushes then, though it isn't the row's first event.
- A category turned off stays off: an agent's choice only takes away.
- On the web: two items in the agent's menu (right click and "…") and Configurações › Notificações, "Notificações por
  agente" (Tudo, Só mensagens, Só autorizações, Nada). On the phone: two switches on the agent's profile and the same list
  in Você › Notificações. "Silenciar um agente" there starts at "Só autorizações".

## Consequences

- A request of an agent silenced for requests can wait unseen until the person opens the app.
- Emails and WhatsApp messages an agent sends are not notifications and are not silenced.
