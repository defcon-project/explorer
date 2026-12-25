import type { SpecialTxContract } from '../contracts/specialTx';
import type { TxLiveContract } from '../contracts/txLive';

export interface IVin {
  txid?: string;
  vout?: number;
  scriptSig?: {
    asm: string;
    hex: string;
  };
  coinbase?: string;
  sequence: number;
  valueSat?: number | string;
  address?: string;
  // Derived coin-denominated field for API responses.
  value?: number;
}

export interface IVout {
  value?: number;
  valueSat: number | string;
  n: number;
  scriptPubKey: {
    asm: string;
    hex: string;
    reqSigs?: number;
    type: string;
    addresses?: string[];
  };
}

export interface ITransaction {
  txid: string;
  blockhash: string;
  blockheight: number;
  blocktime: number;
  version: number;
  size: number;
  locktime: number;
  vin: IVin[];
  vout: IVout[];
  totalValueInSat: number | string;
  totalValueOutSat: number | string;
  feeSat: number | string;
  isCoinbase: boolean;
  /** DeFCoN Core's number for the transaction's type, 0 for an ordinary one; absent when it is not known. */
  txType?: number;
  /** Transaction detail: what a special transaction did; absent for the others, and while it is not known. */
  special?: SpecialTxContract;
  confirmations: number;
  /** Transaction detail: the ChainLock state of its block, as on a block; absent when the server cannot say. */
  chainLocked?: boolean;
  /** Transaction detail: what the explorer saw of it before it was in a block; absent when it did not look. */
  live?: TxLiveContract;
  // Derived coin-denominated fields for API responses.
  totalValueIn?: number;
  totalValueOut?: number;
  fee?: number;
}

/**
 * Transaction detail of a transaction the explorer's node knows, and that is not in a block the
 * explorer holds: it comes without block fields, and `live.state` says where the node has it.
 * The transaction itself is there once the node has given it; an input's amount and address only
 * when the output it spends is in the explorer's database.
 */
export interface IPendingTransaction
  extends Partial<Omit<ITransaction, 'txid' | 'blockhash' | 'blockheight' | 'blocktime' | 'confirmations' | 'chainLocked' | 'live'>> {
  txid: string;
  pending: true;
  confirmations: 0;
  live: TxLiveContract;
}
