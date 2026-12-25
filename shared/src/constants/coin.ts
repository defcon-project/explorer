export const COIN = {
  NAME: 'DeFCoN',
  TICKER: 'DFCN',
  ADDRESS_PREFIX: 'D',
  DECIMALS: 8,
  MAX_SUPPLY: null, // Uncapped: fixed per-block emission, no hard cap
  BLOCK_TIME_SECONDS: 150,
  INITIAL_REWARD: 10000, // Per-block masternode payment (DFCN) before v23.1; the stake reward is on top. See masternodePaymentAt()
  HALVING_INTERVAL: 0, // No halving schedule
  GENESIS_BLOCK_HASH: '',
  DEFAULT_RPC_PORT: 8193,
  DEFAULT_P2P_PORT: 8192,
  MASTERNODE_COLLATERAL: 1000000,
} as const;

/**
 * The mainnet block from which the masternode payment is 5 000 DFCN instead of 10 000, as built
 * into DeFCoN Core v23.1.1 (`V231_MAINNET_ACTIVATION_HEIGHT` in `chainparams.cpp`, read by
 * `GetMasternodePayment` in `validation.cpp`). The stake reward stays 500 DFCN. The server prefers
 * the height its node reports and falls back to this one.
 */
export const V231_ACTIVATION_HEIGHT = 191232;
export const MASTERNODE_PAYMENT_FROM_V231 = 5000;

/** The masternode payment (DFCN) in the block at `height`, given the block where v23.1 activates. */
export function masternodePaymentAt(height: number, v231Height: number): number {
  return height >= v231Height ? MASTERNODE_PAYMENT_FROM_V231 : COIN.INITIAL_REWARD;
}

/** How many of an address's transactions one CSV file holds: the newest ones. */
export const ADDRESS_CSV_MAX_ROWS = 10_000;

export function satoshiToCoin(satoshi: number): number {
  return satoshi / 1e8;
}

export function coinToSatoshi(coin: number): number {
  return Math.round(coin * 1e8);
}

export function formatCoin(amount: number, decimals = 8): string {
  return amount.toFixed(decimals).replace(/\.?0+$/, '');
}
