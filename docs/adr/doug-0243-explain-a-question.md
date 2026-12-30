# doug-0243 — "I don't understand" on an agent's question

Accepted. Amends ADR 0008 (`ask_user` could only be answered, skipped or left to expire) and ADR 0109's addendum (a run never asks the same question twice).

## Context

A question can be hard to follow. The person could only pick, write or skip, so whoever didn't understand guessed or gave up. The agent's reason for asking (`why`, ADR 0053) was kept on the message and never shown.

## Decision

1. **A way out that decides nothing.** "I don't understand" closes the question as `unclear` (`agent_questions.status`), with no answer. Anyone who may answer it may press it (`explainQuestion`, `POST …/questions/{id}/explain`). The run goes on and reads that nothing was chosen, approved or skipped, that it must explain in simple words with one example, and then ask again. It isn't told "Decided by", because nobody decided.
2. **The explanation is a message and the new question is a card.** The old card closes and says who asked, so the conversation keeps its order and there is one open card at a time.
3. **One more question per click, and no more.** The rule against repeating a question stays. `askedInPlaceOf` (`ask-again.ts`) reads from the run's own rows which question took the place of each unclear one, so no link is stored. Until one does, a question passes even with the same words. After that, asking either again is refused with what came of it. That question also skips the check on whether it needed asking, which the first already passed. One asking for a secret is still refused.
4. **An agent that explains and forgets to ask is told once** (turn-end rule `explain`). If it still doesn't ask, the run ends as usual.
5. **Twice is once.** A double click, or two people at the same moment, gets the same closed card. A question already answered, skipped or expired is a conflict, and the card says it ended.
6. **It is still for the same person.** The new question keeps who the unclear one was for, unless the agent names someone.
7. **The reason shows as one quiet line** (`questionWhy` in `packages/client`): the first sentence that adds something to the question. No line when it is empty, repeats the question, is long, or carries anything technical (code, a path, an address, a tool's name, an id). `ask_user` now asks agents for a sentence written for that place.

## Consequences

- An app from before reads the closed question as closed with no answer. An app newer than its server shows no button: the question says whether the server takes it (`explainable`). Questions already open during the update have no button until they close.
- The click carries none of the person's words, so another person's click doesn't take a run's personal connections or its trust away, as their answer would.
- The reason is hidden whenever it looks technical, so a useful one may be hidden too.
- `ask_choices` (ADR 0124) has no such button. No run waits on that card, and what is picked goes out as the person's own message. A button there would write to the agent in the person's name and leave the card open to be answered as well. The person can already write under "Other answer".

## Alternatives considered

- **Sending "explain this" as an answer.** It needs no new state, but it would count as the person's answer, with its text read as their words and the question refused when asked again.
- **Keeping the card open while the agent explains.** The run waits on that card, so it can't work while it is open.
