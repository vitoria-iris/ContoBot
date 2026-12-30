# doug-0246 — What a choice leads to, and the one the agent recommends

Accepted. Amends ADR 0008 (a choice of `ask_user` was only its words) and ADR 0124 (an option of `ask_choices` had a description and no recommendation).

## Context

An agent's question offered short choices and nothing else. A person picked "Send now" without reading that forty clients would get the email and that it can't be undone. The agent knew, and had nowhere to say it except the question's own text.

## Decision

1. **A choice may say what happens if it is picked**, in one sentence of at most 200 characters, and **at most one may be marked as recommended**. Both are optional. A choice with neither looks exactly as before.
2. **The new data sits beside the choices and never replaces them.** `choices` stays a list of texts. `choiceNotes` (`choice_notes` in the tool and in the table) names a choice by its exact words. An app from before ignores it and shows the plain choices; a question from before has none. The answer the agent reads is still the choice's words.
3. **A recommendation decides nothing.** It is a word in a quiet outline, never a color alone. The recommended choice is not picked, focused, moved to the top or sent by default, and there is no "use the recommended one" button.
4. **More than one recommended is none.** Marking the first would put words in the agent's mouth. The consequences stay. The server and the apps both apply it (`choiceNotesOf`, `choiceRows`).
5. **A note about a choice that isn't there is refused to the agent**, with no card posted: a consequence shown nowhere is worse than one more try. So is one over the limit, which is not cut, since the end of the sentence is often the part that matters.
6. **The agent is told when to use each**: a consequence only when it adds something to the choice's words; in a sensitive action, always a clear one (who is affected, what it costs, whether it can be undone); a recommendation only with a reason, which the question or the consequence gives.
7. **Where one is picked per question, yes; where several are, or a group votes, no.** Each question of `ask_choices` takes exactly one pick, so one option of each may be recommended, and its description already says the consequence. A poll doesn't get it: it may take several picks, where "the recommended one" isn't clear, and an agent's mark would lean on a vote that is the people's.
8. **Everywhere the question shows**: the card in the conversation in both its looks, the inbox, the notice island, the bar above the composer, and the phone's card and island.
9. **No quick answers on the lock screen when a choice has a consequence.** Those buttons have no room for it, so answering there would be choosing without reading it. A tap opens the app. Without a consequence the buttons stay.
10. **A screen reader hears one sentence per choice**: its words, the recommendation, the consequence (`choiceSpoken`).

## Consequences

- One nullable column (`agent_questions.choice_notes`), added by a migration. Nothing already stored changes.
- An app from before shows the choices without the consequence, as today. The server doesn't know which app a person will open, so it can't tell the agent.
- A choice with a consequence takes more height, so a long question scrolls sooner on a phone.

## Alternatives considered

- **Turning each choice into an object.** Cleaner to read, and every app already installed would show nothing or break.
- **Two lists by position** (`consequences[i]`). A list one item short would put a consequence on the wrong choice, silently.
- **Marking only the first of several recommended.** See 4.
- **Cutting a long consequence.** See 5.
