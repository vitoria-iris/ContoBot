import {
  creditsPlace,
  hasWallet,
  topUpsClosed,
  useAuthConfig,
  useWallet,
  type WalletServiceId,
  walletServiceOf,
} from "@contobot/client";
import { cx } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "../org-context";

/*
 * Doug Wallet's way in (docs/adr/doug-0135-doug-wallet.md §9): where this server has a wallet, every "buy credits" in
 * the product opens its page; with none, there is no "buy credits" at all (`creditsPlace`).
 */

/** This server has Doug Wallet (`AuthConfig.wallet`): its page exists and the links lead there. */
export const useWalletOn = () => hasWallet(useAuthConfig().data);

/** Whether this person may add credits to this workspace's wallet, as the wallet's page itself offers it. */
export function useCanTopUp() {
  const { org } = useOrg();
  return useWallet(org.id, useWalletOn()).data?.canTopUp === true;
}

/** This server takes no new top-up (`AuthConfig.walletTopUps`): what offered credits says so instead. */
export const useTopUpsClosed = () => topUpsClosed(useAuthConfig().data);

/**
 * "Buy credits" beside what they pay for: the link, or, where top-ups are closed, that they are and that the balance
 * still counts (`spent`: there is none, so only that they are closed). Nothing where there is no wallet.
 */
export function BuyCredits({
  children,
  className,
  spent,
}: {
  children: ReactNode;
  className?: string;
  spent?: boolean;
}) {
  const { t } = useTranslation();
  const place = creditsPlace(useAuthConfig().data);
  const closed = useTopUpsClosed();
  if (!place) return null;
  if (closed)
    return <span className={cx(className, "muted")}>{t(spent ? "wallet.closed.short" : "wallet.closed.text")}</span>;
  return <CreditsLink className={className}>{children}</CreditsLink>;
}

/**
 * One "buy credits" link: Doug Wallet's page where the server has it, the Mídia page (which keeps its own dialog) on a
 * server from before the wallet, and nothing where there is no wallet. It takes what a kit button gives a link it
 * dresses (`<Button asChild>`).
 */
export function CreditsLink({
  children,
  ...rest
}: { children?: ReactNode } & Omit<ComponentPropsWithRef<"a">, "href">) {
  const { org } = useOrg();
  const place = creditsPlace(useAuthConfig().data);
  if (!place) return null;
  return (
    <Link to={place === "wallet" ? "/org/$orgId/wallet" : "/org/$orgId/media"} params={{ orgId: org.id }} {...rest}>
      {children}
    </Link>
  );
}

/**
 * One service as Doug Wallet's view says it here, for a card with a key of one's own (GPT-Live, Jev, speech): null
 * where the server has no wallet, the wallet didn't answer the view, or doesn't offer that service. Then the card stays
 * as it was before the wallet.
 */
export function useWalletService(id: WalletServiceId) {
  const { org } = useOrg();
  const on = useWalletOn();
  const view = useWallet(org.id, on).data;
  return on ? walletServiceOf(view, id) : null;
}
