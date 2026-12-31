/** What each agent at work here says it does, in its own row (`RunSteps`): "Ada · Pensando", without its time. */
export const runLines = () =>
  [...document.querySelectorAll(".run-steps")].map((block) => {
    const doing = block.querySelector(".run-steps__doing")?.cloneNode(true) as HTMLElement;
    doing.querySelector(".run-steps__time")?.remove();
    const who = block.closest(".ac-msg")?.querySelector(".ac-msg__author")?.textContent ?? "";
    return `${who.trim()} · ${doing.textContent?.trim() ?? ""}`.trim();
  });
