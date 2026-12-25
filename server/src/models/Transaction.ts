import mongoose, { Schema, Document } from 'mongoose';
import { BURN, type SpecialTxContract } from '@defcon/shared';

export interface TransactionDocument extends Document {
  txid: string;
  blockhash: string;
  blockheight: number;
  blocktime: number;
  involvedAddresses?: string[];
  version?: number;
  size?: number;
  locktime?: number;
  vin: Array<{
    txid?: string;
    vout?: number;
    scriptSig?: { asm?: string; hex?: string };
    coinbase?: string;
    sequence?: number;
    valueSat?: mongoose.Types.Decimal128;
    address?: string;
  }>;
  vout: Array<{
    valueSat?: mongoose.Types.Decimal128;
    n?: number;
    scriptPubKey?: {
      asm?: string;
      hex?: string;
      reqSigs?: number;
      type?: string;
      addresses?: string[];
    };
  }>;
  totalValueInSat: mongoose.Types.Decimal128;
  totalValueOutSat: mongoose.Types.Decimal128;
  feeSat: mongoose.Types.Decimal128;
  isCoinbase: boolean;
  /** DeFCoN Core's number for its type, 0 for an ordinary transaction; absent on those indexed before it was stored. */
  txType?: number;
  /** What a special transaction did (domain/transactions/specialTx.ts). */
  special?: SpecialTxContract;
  addressUpdatesApplied?: boolean;
}

const scriptSigSchema = new Schema(
  {
    asm: String,
    hex: String,
  },
  { _id: false }
);

// Important: `type` is a reserved key in Mongoose schema definitions, so it must be
// defined as `{ type: String }` to represent a field actually named "type".
const scriptPubKeySchema = new Schema(
  {
    asm: String,
    hex: String,
    reqSigs: Number,
    type: { type: String },
    addresses: [String],
  },
  { _id: false }
);

const vinSchema = new Schema(
  {
    txid: String,
    vout: Number,
    scriptSig: scriptSigSchema,
    coinbase: String,
    sequence: Number,
    valueSat: Schema.Types.Decimal128,
    address: String,
  },
  { _id: false }
);

const voutSchema = new Schema(
  {
    valueSat: Schema.Types.Decimal128,
    n: Number,
    scriptPubKey: scriptPubKeySchema,
  },
  { _id: false }
);

const transactionSchema = new Schema<TransactionDocument>(
  {
    txid: { type: String, required: true, unique: true, index: true },
    blockhash: { type: String, required: true, index: true },
    blockheight: { type: Number, required: true, index: true },
    blocktime: { type: Number, required: true },
    involvedAddresses: [{ type: String }],
    version: { type: Number },
    size: { type: Number },
    locktime: { type: Number },
    vin: [vinSchema],
    vout: [voutSchema],
    totalValueInSat: { type: Schema.Types.Decimal128, default: '0' },
    totalValueOutSat: { type: Schema.Types.Decimal128, default: '0' },
    feeSat: { type: Schema.Types.Decimal128, default: '0' },
    isCoinbase: { type: Boolean, default: false },
    txType: { type: Number },
    special: { type: Schema.Types.Mixed },
    addressUpdatesApplied: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

/** The transactions of an address, newest first. The name is the one MongoDB gave the index. */
export const ADDRESS_TX_INDEX = 'involvedAddresses_1_blockheight_-1__id_-1';

transactionSchema.index({ blockheight: -1, _id: -1 });
transactionSchema.index({ blocktime: -1 });
transactionSchema.index({ 'vin.address': 1, blockheight: -1 });
transactionSchema.index({ 'vout.scriptPubKey.addresses': 1, blockheight: -1 });
transactionSchema.index({ involvedAddresses: 1, blockheight: -1, _id: -1 }, { name: ADDRESS_TX_INDEX });
// Coinbase + address lookup for v1 address rewards aggregation
transactionSchema.index({ isCoinbase: 1, 'vout.scriptPubKey.addresses': 1 });

// The special transactions about one masternode, newest first. Only those are in it: a few among all.
transactionSchema.index(
  { 'special.proTxHash': 1, blockheight: -1, _id: -1 },
  { name: 'masternode_changes', partialFilterExpression: { 'special.proTxHash': { $exists: true } } }
);

/**
 * The transactions among which the home page looks for the latest transfers: not a block reward,
 * and a first output with a script. A coinstake's first output, the stake marker, has an empty
 * script; the chain's own transactions without outputs (quorum commitments) have no first output.
 * An output stored without its script is left out too, because nothing then tells it from a stake.
 * The route sorts out the rest (utils/transfers.ts). A fresh object each time, because a query may
 * change the filter it is given.
 */
export function transferCandidateFilter() {
  return { isCoinbase: false, 'vout.0.scriptPubKey.hex': { $gt: '' } };
}

// Holds only those candidates, newest first: almost every entry is a transfer, so the latest ones
// are found without reading the stakes and protocol transactions between them, however old they are.
transactionSchema.index(
  { blockheight: -1, _id: -1 },
  { name: 'transfer_candidates', partialFilterExpression: transferCandidateFilter() }
);

// The same candidates for each address. Most addresses with many transactions have block rewards and
// stakes above all, and what they received or sent besides would be looked for among all of those.
transactionSchema.index(
  { involvedAddresses: 1, blockheight: -1, _id: -1 },
  { name: 'address_transfers', partialFilterExpression: transferCandidateFilter() }
);

// The transactions with an output that holds the burn script itself (services/burn.service.ts). Such an
// output has no address, so no other index finds it. Only those are in it: a few among all.
transactionSchema.index(
  { 'vout.scriptPubKey.hex': 1, blockheight: -1, _id: -1 },
  { name: 'direct_burns', partialFilterExpression: { 'vout.scriptPubKey.hex': BURN.SCRIPT } }
);

export const Transaction = mongoose.model<TransactionDocument>('Transaction', transactionSchema);
