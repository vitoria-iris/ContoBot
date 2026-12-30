import type { TFunction } from "i18next";
import type { OrgStanding, OrgSummary } from "../api/types";
import { formatShortDate } from "./format";

/** Mirror of the server's billing holds (`packages/engine/src/standing.ts`, ADR 0079). */
export const BILLING_HOLDS = ["payment", "unpaid", "ended"] as const;
export type BillingHold = (typeof BILLING_HOLDS)[number];

/**
 * The billing hold a workspace is on, or null: a hold whose told reason is one of the codes, which the apps say in
 * the person's words, never as it comes.
 */
export const billingHoldOf = (
  standing: Pick<OrgStanding, "state" | "reason"> | null | undefined,
): BillingHold | null =>
  standing?.state === "hold" ? (BILLING_HOLDS.find((code) => code === standing.reason) ?? null) : null;

/**
 * The line before a billing hold (ADR 0079 §8): why, and the day the agents pause. Null with nothing coming, or once
 * the workspace is held, which its own line says.
 */
export function billingNoticeText(t: TFunction, locale: string, org: Pick<OrgSummary, "standing" | "billingNotice">) {
  const notice = org.billingNotice;
  if (!notice || !standingActive(org.standing)) return null;
  // Noon on the reader's own clock: a day alone is read as UTC, the day before in the Americas.
  return t(`standing.billing.soon.${notice.reason}`, {
    date: formatShortDate(locale, `${notice.pausesOn}T12:00:00`),
  });
}

/**
 * Nothing held over the workspace and no suspension: with billing on, the server's only word that its plan is in
 * force.
 */
export const standingActive = (standing: Pick<OrgStanding, "state"> | null | undefined) =>
  (standing?.state ?? "active") === "active";

/**
 * Back from a paid Checkout, the billing service adds `?paid=1` to the return path (ADR 0079). It is the address's
 * word, not the server's: until the hold lifts, the hold banner says the payment arrived, and the onboarding says it's
 * being confirmed, for a minute at most. The router reads `1` as a number, and the onboarding forwards it as `true`.
 */
export const isPaidReturn = (search: Record<string, unknown>) =>
  search.paid === 1 || search.paid === true || search.paid === "1";

/** The plan the onboarding offers: its key for the billing link, its name, and its price as the billing service writes it. */
export interface PlanOffer {
  key: string;
  name: string;
  price?: string;
  /** What it includes, in the billing service's words ("Up to 3 people"); none said, none shown. */
  includes?: string[];
  /** The billing service takes coupons: the onboarding offers the way to use one. */
  coupons?: true;
}

const PLAN_KEY = /^[a-z][a-z0-9_]{0,31}$/;
/** A plan's key as an address carries it (`/signup?plan=`, `/start?plan=`), or undefined when it can't be one. */
export const planKey = (v: unknown) => (typeof v === "string" && PLAN_KEY.test(v) ? v : undefined);
/** At most this many lines of what a plan includes: the card stays a card. */
const MAX_INCLUDES = 8;
const shortText = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() && v.length <= max ? v.trim() : undefined;

/** The plans of the billing service's public list (`GET {billingUrl}/plans.json`) that can be read, in its order. */
export function planListOf(json: unknown): PlanOffer[] {
  if (!json || typeof json !== "object") return [];
  const { plans, coupons } = json as { plans?: unknown; coupons?: unknown };
  if (!Array.isArray(plans)) return [];
  return plans.flatMap((p: unknown) => {
    const plan = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
    const key = planKey(plan.key);
    const name = shortText(plan.name, 40);
    if (!key || !name) return [];
    const price = shortText(plan.price, 24);
    const includes = (Array.isArray(plan.includes) ? plan.includes : [])
      .flatMap((line) => shortText(line, 60) ?? [])
      .slice(0, MAX_INCLUDES);
    return {
      key,
      name,
      ...(price ? { price } : {}),
      ...(includes.length > 0 ? { includes } : {}),
      ...(coupons === true ? { coupons } : {}),
    };
  });
}

/**
 * The plan to offer from the billing service's public list: the one the person picked on the way in (`wanted`) while
 * it is still sold, else the one it recommends, or null when the list isn't one: the onboarding then names no plan. The
 * core server never names a plan nor a price (ADR 0079 §6).
 */
export function planOfferOf(json: unknown, wanted?: string | null): PlanOffer | null {
  const plans = planListOf(json);
  const recommended = (json as { recommended?: unknown } | null)?.recommended;
  return plans.find((p) => p.key === wanted) ?? plans.find((p) => p.key === recommended) ?? null;
}
