import type { SpecialTxContract } from '@defcon/shared';
import { truncateHash } from '../../utils/formatters';
import { addressPath, blockPath, masternodePath, txPath } from '../../utils/routes';

/** One line of the explanation: a name, and what the transaction says of it. */
export interface SpecialTxFact {
  label: string;
  text: string;
  /** The page of the masternode, address, block or transaction that `text` names. */
  href?: string;
  /** The whole hash, key or address behind a shortened `text`. */
  full?: string;
  /** True for a `full` that has no page of its own: a button copies it. */
  copy?: boolean;
}

export interface SpecialTxView {
  /** The transaction's own name, for the heading; null when its ordinary label already says it. */
  badge: string | null;
  summary: string;
  facts: SpecialTxFact[];
}

const HASH_CHARS = 10;

const REASONS: Record<Extract<SpecialTxContract, { kind: 'revoke' }>['reason'], string> = {
  'not-given': 'Not given',
  'end-of-service': 'End of service',
  'compromised-keys': 'Compromised keys',
  'change-of-keys': 'Change of keys',
};

const masternode = (proTxHash: string): SpecialTxFact => ({
  label: 'Masternode', text: truncateHash(proTxHash, HASH_CHARS), href: masternodePath(proTxHash), full: proTxHash,
});
const payTo = (label: string, value: string | null): SpecialTxFact => (
  value ? { label, text: truncateHash(value, HASH_CHARS), href: addressPath(value), full: value } : { label, text: 'None' }
);
/** The owner's and the voter's address stand for a key. No coins go there, so there is no page to link: it shows whole. */
const keyAddress = (label: string, value: string): SpecialTxFact => ({ label, text: value });
const service = (value: string | null): SpecialTxFact => ({ label: 'Network address', text: value ?? 'None' });

/** The names the PoSe pages use for DeFCoN's quorums. */
function quorumName(type: number): string {
  if (type === 7) return 'Q60/41';
  if (type === 2) return 'Q400_60';
  return `Type ${type}`;
}

/** "57 of 60", or only the count for a kind of quorum whose size is not known. */
function share(count: number, members: number | null, format: (value: number) => string): string {
  return members == null ? format(count) : `${format(count)} of ${format(members)}`;
}

/**
 * What a special transaction does, in plain words. Null for a transaction without that information,
 * and for a kind this page does not know: the page then shows it as before.
 */
export function specialTxView(special: SpecialTxContract | null | undefined, format: (value: number) => string): SpecialTxView | null {
  switch (special?.kind) {
    case 'register':
      return {
        badge: 'Masternode registration',
        summary: special.service
          ? 'It adds a masternode to the network\'s list.'
          : 'It adds a masternode to the network\'s list, without a network address: the masternode is out of service until its operator sets one.',
        facts: [
          masternode(special.proTxHash),
          service(special.service),
          special.collateral.txid === special.proTxHash
            ? { label: 'Collateral', text: `Output #${special.collateral.vout} of this transaction` }
            : {
                label: 'Collateral',
                text: `Output #${special.collateral.vout} of ${truncateHash(special.collateral.txid, HASH_CHARS)}`,
                href: txPath(special.collateral.txid),
                full: special.collateral.txid,
              },
          payTo('Payout address', special.payoutAddress),
          { label: 'Operator\'s share', text: special.operatorReward > 0 ? `${special.operatorReward}% of each payout` : 'None' },
          keyAddress('Owner address', special.ownerAddress),
          keyAddress('Voting address', special.votingAddress),
        ],
      };
    case 'update-service':
      return {
        badge: 'Masternode service update',
        summary: 'The operator sets the network address of the masternode. A banned masternode whose keys are set is back in service with it.',
        facts: [
          masternode(special.proTxHash),
          service(special.service),
          payTo('Operator\'s payout address', special.operatorPayoutAddress),
        ],
      };
    case 'update-registrar':
      return {
        badge: 'Masternode registration update',
        summary: 'The owner sets the keys and the payout address below; the ones that stay the same are named too. A new operator key takes the masternode out of service until its operator sends a service update.',
        facts: [
          masternode(special.proTxHash),
          payTo('Payout address', special.payoutAddress),
          keyAddress('Voting address', special.votingAddress),
          { label: 'Operator key', text: truncateHash(special.operatorKey, HASH_CHARS), full: special.operatorKey, copy: true },
        ],
      };
    case 'revoke':
      return {
        badge: 'Masternode revocation',
        summary: 'The operator gives the masternode up. It is out of service until its owner names a new operator key and that operator sends a service update.',
        facts: [masternode(special.proTxHash), { label: 'Reason', text: REASONS[special.reason] }],
      };
    case 'quorum-commitment': {
      const formed = special.validMembers > 0 || special.signers > 0;
      const chosenAt: SpecialTxFact = {
        label: 'Members chosen at block', text: truncateHash(special.quorumHash, HASH_CHARS), href: blockPath(special.quorumHash), full: special.quorumHash,
      };
      return {
        badge: 'Quorum commitment',
        summary: formed
          ? 'It records the shared key that a group of masternodes, a quorum, has set up. Quorums sign the ChainLocks and the InstantSend locks.'
          : 'A group of masternodes, a quorum, was due to record its shared key, but the key was not ready for this block. A later block can still bring it.',
        facts: [
          { label: 'Quorum', text: quorumName(special.quorumType) },
          chosenAt,
          ...(formed ? [
            { label: 'Members that took part', text: share(special.validMembers, special.members, format) },
            { label: 'Signed by', text: share(special.signers, special.members, format) },
          ] : []),
        ],
      };
    }
    case 'coinbase':
      return {
        badge: null,
        summary: 'Besides the reward, it records the newest ChainLock that the maker of the block knew.',
        facts: [
          special.chainLockHeight == null
            ? { label: 'ChainLock it carries', text: 'None' }
            : { label: 'ChainLock it carries', text: `Block #${format(special.chainLockHeight)}`, href: blockPath(special.chainLockHeight) },
        ],
      };
    default:
      return null;
  }
}
