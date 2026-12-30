/** The fewest days of use before a pace says anything: a first week's use says too little. */
export const PACE_MIN_DAYS = 7;

/**
 * What is used a day, from what was used since `since`: the one pace of the wallet's balance and the monthly usage caps.
 * Null with under `PACE_MIN_DAYS` gone or nothing used, never a guess.
 */
export function dailyPace(used: number, since: string, now = new Date()): number | null {
  const days = (now.getTime() - Date.parse(since)) / 86_400_000;
  if (!Number.isFinite(days) || days < PACE_MIN_DAYS || !(used > 0)) return null;
  return used / days;
}
