# doug-0253: Mini-apps read connected services, and follow their conversation

Status: accepted (2026-12-30). Changes §2 and §3 of doug-0133. Mini-apps stay off by default (`LOCAL_APPS`).

## Context

Mini-apps (doug-0133) are about to have a first internal test: a person asks an agent for a page in the chat, saves it as an app and opens it from the catalog. The first one is a fee simulator with made-up prices. That test only needs apps that keep their own values and, at most, read a connected service. It also needs one clear answer to who sees an app that came from a private conversation, and agents that know what a saved page can do.

## Decision

1. **Mini-apps only read.** The server runs a mini-app's call to a connected service only when the tool is known to read. Everything else answers `local_app.read_only`, in the reader's language, whatever the page sends. On a custom server, a tool counts as a read only when what the server says of it and its name agree (`knownToRead` in `packages/engine/src/connectors/classify.ts`), and what is unclear is refused. The page no longer reports a person's click and the server reads no such field. A change to a service stays something an agent does in the chat, with its approvals.
2. **An app follows its conversation (ADR 0151).** Who sees an app is decided in one place, `canSeeRow` in `packages/engine/src/local-apps/service.ts`, for the list, opening, versions, saved values, the window and removal:
   - from a channel: who reads that channel, administrators included as in ADR 0151;
   - from a direct conversation: its members, and nobody by role. Someone who saved it from a file shared with them keeps it while the file is still shared (ADR 0157);
   - from a task's or a file's conversation: who reads that conversation;
   - from a conversation that no longer exists: the person who saved it.
3. **Agents learn the saved app's functions only where they exist.** On a server with `LOCAL_APPS` on, `show_block`'s manual teaches `contobot.state` and `contobot.connectors` (reads only). With it off, agents read exactly what they read before.
4. **The four samples are an accounting office's, in Portuguese**: Fluxo de caixa, Rentabilidade por cliente, Painel de obrigações and Carteira de clientes, all with made-up data. They keep the ids of the ones they replace, so a sample a workspace removed stays removed, and a workspace that has them gets the new pages, keeping any name a person gave.

## Addendum (2026-12-31)

- `LOCAL_APPS` is now **on by default** (`default(true)` in `packages/config/src/schema.ts`); set `LOCAL_APPS=false` to disable it.
- Mini-apps (`localApps`) is included in `RAIL_DEFAULT` and in the primary grid of Ferramentas (`ToolsPage.tsx`).
- `LocalAppView` exposes `manifest.description` so the catalog displays each template's description.
- The catalog, cards, marks, open header bar and starter HTML templates use neutral monochrome tokens (no hardcoded green or rainbow palettes), with grouped sections (`Salvos pela equipe` / `Modelos prontos`), lightweight inline charts, and a single-line header menu.

## Consequences

- An app that already declared a tool that changes something keeps opening, and that call is refused with words that say where to do it.
- A few custom tools that only read, but don't say so, are refused too. Their server says it with `readOnlyHint`.
- Letting mini-apps write again needs a new decision, with a person's approval that the server itself can check.
- Data shared by a team inside an app, the phone app and people outside the workspace are not part of this.
