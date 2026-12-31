# doug-0252 — Agents that may answer a captcha, chosen by a person

Accepted. Amends ADR 0040 §6 (a captcha in the agent's browser is always handed to a person): that stays the default, and a workspace may now let the agents it chooses try first.

## Context

An agent that reads a public catalogue stops at a captcha and waits for a person, who may be away for hours. Some owners want it to go on by itself. A captcha is also how a site says it doesn't want programs there, and some sites block the account of whoever ignores that. So this is a person's choice, narrow, and easy to take back.

The behaviour is inspired by v0.9.3 of the open source project Tucano (github.com/eduwxyz/tucano); no code was copied. What it does beyond this list (proxies, many tries, no question at all in an unguarded mode) was left out on purpose.

## Decision

1. **Off for everyone.** `organization_settings.captcha_enabled` starts false. Only an owner or administrator (`administrator`) reads or changes it.
2. **On, no agent has it until a person chooses it** (`captcha_agents`, one row per agent). A new agent, a copy or one another agent made has no row. No approvals level gives it. The right hand never has it: its browser is on a person's own screen.
3. **The first captcha on each site asks a person**, per agent and per site (`captcha_sites`), at every approvals level, "Never ask" included, and in routines. A site is its exact host name. The usual approvers decide.
4. **Some sites are always a person's**: government, banks and payment services, sign-in, payment, making an account. Rules over the address and the page say "a person" and never "go on". What they let through still needs the decision model to say, surely, that it is an ordinary page. No decision model, an error or a doubt is a person's. Nobody is asked to approve such a site.
5. **Three wrong answers and it stops** and calls a person. An answer is counted before it is given, so a restart never adds one. The box is ticked once.
6. **A site that refuses isn't insisted on**: no agent of the workspace tries there for 24 hours. After a person was called, the next captcha there is a person's for an hour. An agent passes at most five a day on one site, which is plenty for reading and useless for making accounts.
7. **No outside service.** The agent's own browser and its own model, nothing else. Not in a shared, signed-in profile, nor in a person's own browser.
8. **Turning it off counts at once.** Nothing about it is cached: the switch and the agent's row are read before every press. What was under way ends as `stopped` and a person is called. Taking an agent out forgets the sites approved for it.
9. **The history** (`captcha_attempts`) keeps the agent, the site's name, when and how it ended. Never the picture, the answer or the whole address. The picture goes to the model as any screenshot of the browser does.
10. **The server holds all of this**, in the one tool that may press on a captcha (`browser_captcha`). An ordinary click, tick, key or text that would land on one is refused, for every agent. Every way out of the tool but a pass calls a person from the server, never left to the model.
11. **The settings say the risk where the switch is**: some sites forbid it and may block the account.

## Consequences

- Three tables and a column, all in `EXTRA_COLUMNS`. Nothing stored changes.
- An app from before shows no such setting, and the server behaves as before until somebody turns it on. An app from now on an older server gets a 404 and shows no card.
- A workspace with no decision model can turn it on, and every captcha still goes to a person.
- The word lists take some ordinary sites for a bank or a sign-in. That is the safe side: a person is called, as today.

## Alternatives considered

- **A switch per site, typed by hand in the settings.** One more list to keep, for sites nobody has met yet. The card asks when it matters.
- **An outside service that answers captchas.** Sends the customer's pages to a stranger and pays people to pass for them.
- **Letting "Never ask" skip the first question.** It would make an agent's general setting decide something each site has its own rules on.
