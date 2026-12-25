/** Whole satoshis: a number, or the digits as text when a JavaScript number cannot hold them (`rpc.service.ts`). */
export type RpcSatoshis = number | string;

export interface RpcVin {
  txid?: string;
  vout?: number;
  scriptSig?: { asm: string; hex: string };
  coinbase?: string;
  sequence: number;
  value?: number;
  valueSat?: RpcSatoshis;
  address?: string;
}

export interface RpcVout {
  value: number;
  valueSat?: RpcSatoshis;
  n: number;
  scriptPubKey: {
    asm: string;
    hex: string;
    reqSigs?: number;
    type: string;
    address?: string;
    addresses?: string[];
  };
}

export interface RpcTransaction {
  txid: string;
  version: number;
  /** 0 for an ordinary transaction; a special one comes with its payload in a field of its own (domain/transactions/specialTx.ts). */
  type?: number;
  size: number;
  locktime: number;
  vin: RpcVin[];
  vout: RpcVout[];
}

export interface RpcBlock {
  hash: string;
  confirmations: number;
  size: number;
  height: number;
  version: number;
  merkleroot: string;
  tx: Array<RpcTransaction | string>;
  time: number;
  mediantime: number;
  nonce: number;
  bits: string;
  difficulty: number;
  mint?: number;
  moneysupply?: number;
  chainwork: string;
  nTx: number;
  previousblockhash?: string;
  nextblockhash?: string;
}
