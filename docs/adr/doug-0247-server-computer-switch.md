# doug-0247: this server's computer has a switch, and is for the people its owner chose

Date: 2026-12-30 · Status: accepted

## Context

A self-hosted server can be the agents' computer (`HOST_COMPUTER_TOKEN` and the program that serves it, `packages/engine/src/host-computer.ts`). Agents then work on the machine that holds ContoBot's data. Any admin of the workspace could turn it back on after it was stopped, and it started open to everyone in the workspace.

## Decision

1. **The site turns it on and off, and installs nothing.** On and off is the computer's row in the workspace. The program is installed in the server's terminal, by whoever administers the machine. A server with no program shows how to install it.
2. **Only whoever installed the server turns it on** (`pinnedOwner`), giving their password again (`passwordProof`, with the limit of tries every password proof shares). An account with no password adds one first. Turning it off takes access away, so an admin may do it too, with no password.
3. **Off means off.** The row loses its token and the socket is closed. The hub also reads the row before each request to this computer, so nothing reaches it while its program is still connected, and the program gets no new token while it is off.
4. **A new one is its owner's alone** until they choose people or roles in Settings › Devices, with the rule every shared device has. Who isn't chosen can't put an agent there, their agents don't join it, and the right hand doesn't work there for them.
5. **Servers that already had it keep their rule.** Nothing is migrated: the rows stay open to whom they were.

## Consequences

- An agent that lives there works for whoever may talk to it, as on any other computer: who talks to an agent is the agent's own rule.
- In a new installation the right hand tells the people who weren't chosen that the computer isn't for them, and who can let them in.
- `POST …/machines/host` takes `password`. An app from before this gets `reauth.password` and says so.
- Refusals: `machine.host_owner`, `machine.host_not_yours`. `GET …/machines` says `mayUse`, and `GET …/machines/host` says `canTurnOn`.
