import mongoose, { Schema, Document } from 'mongoose';

/**
 * One row per block since the explorer keeps them: which masternode the block paid, and the outputs
 * that paid it. A row without a masternode says that the block was looked at and no masternode could
 * be proven (domain/payments/blockPayment.ts).
 */
export interface MasternodePaymentDocument extends Document {
  height: number;
  hash: string;
  time: number;
  proTxHash: string | null;
  txid: string | null;
  outputs: Array<{ n: number; address: string; amountSat: mongoose.Types.Decimal128 }>;
}

const masternodePaymentSchema = new Schema<MasternodePaymentDocument>(
  {
    height: { type: Number, required: true, unique: true },
    hash: { type: String, required: true },
    time: { type: Number, required: true },
    proTxHash: { type: String, default: null },
    txid: { type: String, default: null },
    outputs: [new Schema({ n: Number, address: String, amountSat: Schema.Types.Decimal128 }, { _id: false })],
  },
  { versionKey: false }
);

// The payments of one masternode, newest first, and the blocks without a proven one.
masternodePaymentSchema.index({ proTxHash: 1, height: -1 });

export const MasternodePayment = mongoose.model<MasternodePaymentDocument>('MasternodePayment', masternodePaymentSchema);
