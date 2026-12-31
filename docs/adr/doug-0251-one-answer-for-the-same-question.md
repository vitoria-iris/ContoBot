# doug-0251 — One answer for the same question asked again

Accepted. Amends ADR 0008 (each `ask_user` card was closed only by its own answer).

## Context

An agent asked again for something while its question about it is still open starts another run, and that run asks the same question on another card. A run never repeats its own question, but nothing looked at the other runs, so three requests left three identical cards and the person answered the same thing three times. Reproduced in `packages/engine/test/same-questions.test.ts`. A routine doesn't do this: its background work can't ask a question.

## Decision

1. **A choice picked on a card closes the same agent's other open cards that ask the same**: the same words, character by character, the same choices in the same order and the same consequences (doug-0246).
2. **Only a choice, alone.** An answer in the person's own words, a choice with a comment, a skip, "I don't understand" and a message typed in the conversation may be about that one request, so they close that card alone.
3. **Only where the person may answer.** The question is for the room or for them, it hasn't expired, and they can read its conversation now.
4. **Only where nobody new reads the answer**: the same conversation, or the person's own DM with that agent. An answer given in a DM or a private channel never goes to another channel. When it isn't certain, the card stays open.
5. **Approvals are never touched.** They are another table, with their own decision.
6. **The other runs hear where the answer came from.** The same words may be about another client or file, so each is told the answer was given on another card, that it is no answer and no permission for something else, and to ask again naming what it is about. Its reply stays for whoever asked there.

## Consequences

- No migration: the card's message keeps `meta.answeredWith`, the id of the question that was answered.
- The card shows the answer and who gave it, as any answered card, in every app already installed.
- Whether a generic question ("Can I send it?") is about the same thing is the agent's to tell, by 6. An action whose approval is required still asks for its own.

## Alternatives considered

- **Closing the others with no answer.** Each run would go on by its own guess, which is worse than the answer the person just gave.
- **Every conversation the person can read.** An answer from a private conversation would show in one with other people.
- **Stopping the second question from being asked.** Out of this decision: it needs the agent to know what its other runs wait on.
