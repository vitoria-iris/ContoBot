/** The wallet's page exists on this server: it said how it reaches the wallet (`AuthConfig.wallet`). */
export const hasWallet = (config: { wallet?: "direct" | "relay" | null } | null | undefined) =>
  config?.wallet === "direct" || config?.wallet === "relay";

/**
 * This server takes no new top-up (`AuthConfig.walletTopUps`, docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-30):
 * no app offers credits, each says top-ups are closed where it did. An older server says nothing and takes them.
 */
export const topUpsClosed = (config: { walletTopUps?: boolean } | null | undefined) => config?.walletTopUps === false;

/**
 * This server has a wallet to come and hasn't reached it yet (`AuthConfig.walletUnreached`): its page says that, and
 * nothing else changes (nothing offers credits there).
 */
export const walletUnreached = (
  config: { wallet?: "direct" | "relay" | null; walletUnreached?: boolean } | null | undefined,
) => !hasWallet(config) && config?.walletUnreached === true;
