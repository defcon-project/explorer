# API

The server exposes a REST API under `/api`, a versioned namespace under `/api/v1`, a WebSocket endpoint at
`/ws`, and read-only endpoints for AI assistants under `/api/ai`. The full request and response schemas are
in the OpenAPI document:

- UI: `GET /api/docs`
- JSON: `GET /api/docs/openapi.json`

Unknown `/api/*` paths return a JSON error instead of the web client.

## Route groups

### PoSe ban analysis

`GET /api/v1/masternodes/ban-waves` accepts `scope=rolling` (default) or `scope=q60`.
The PoSe Watch page defaults to Q60 history. Q60 selects confirmed bans whose
`poseBanHeight` is at least mainnet activation height **144888**; a later discovery
height does not move an older ban into this period. The activation timestamp is
read from the daemon's block header. If that lookup fails, the endpoint returns an
error or explicitly marked stale cached history. Events without a known ban height
are excluded from Q60 analysis and counted in `analysisScope.unclassifiedEvents`.

The requested `hours` window still applies (maximum 2160 hours / 90 days of retained
history). `analysisScope` describes the effective start and whether it truncates
the activation period. Current registered/active/banned/penalty counts always refer
to the full live daemon snapshot, independently of the historical scope.
When `rpcAvailable=false` or `dataStatus=stale`, these counts must be shown as unknown.

`trackedNodes` includes isolated bans as well as wave members, grouped by stable
masternode identity and ordered by distinct ban count, then latest event. Duplicate
observations of the same node and ban block count once. Current state and penalty
are nullable for unavailable or unregistered nodes. The confirmed-ban timeline
covers the selected period; the explicitly named `freshDrops24h` and
`freshDropEvents24h` fields remain 24-hour measures within the selected scope.
Auto timeline buckets use the effective duration for Q60 views.

Wave grouping remains tunable with `windowMinutes` (5–120), `minNodes` (2–50), and
`bucket`. Geographic/operator concentration is correlation, not proof of a cause.

### The v23.1 era and the archive of earlier bans

`scope=era` is the current consensus era. The v23.1 activation height comes from the
daemon (`getblockchaininfo.softforks.v231.height`), so a release that moves it needs
no code change. Until the daemon shows that block, `scope=era` is the Q60 view. From
it on, the view selects confirmed bans whose ban block is at or above the v23.1
height, starts no earlier than that block's time, and reports `analysisScope.kind`
`v231` with `era: "v231"`. A daemon that does not report the height keeps the Q60
view. With `scope=rolling&fromEra=1` (the page's other periods), a window inside the
v23.1 era starts no earlier than its activation and leaves out bans from earlier
blocks. `currentPoseBannedBeforeEra` counts the currently banned nodes whose ban block
is before v23.1; it is null outside that era or without live data.

Twelve blocks after the activation block, the server copies every stored ban event
whose ban block is before v23.1 (and those without a known ban block detected before
the activation time) into a collection without the 90-day TTL, once. Events already
removed by the retention are not in it. `GET /api/v1/masternodes/ban-archive` reports
the era and whether the archive is `unavailable`, `pending` (with the freeze height)
or `frozen` (cutoff block, row count, SHA-256 of both files and a summary per era).
`GET /api/v1/masternodes/ban-archive/download?format=csv|json` serves the frozen file
as an attachment; it answers 404 until the archive exists. The server rebuilds the
file from the stored rows and refuses to serve it if it no longer matches the stored
hash. Stored events carry no ASN, so the archive has no ASN columns.

| Group | |
|---|---|
| `/api/health` | `GET /api/health` and `/api/health/live` report MongoDB connectivity. `/api/health/ready` also checks daemon RPC and returns `ok`, `degraded` or `down`; the deploy script waits on it |
| `/api/dashboard` | Dashboard overview |
| `/api/blocks`, `/api/block` | Blocks |
| `/api/txs`, `/api/tx` | Transactions |
| `/api/address` | Addresses |
| `/api/burn` | Burned coins |
| `/api/richlist`, `/api/stats`, `/api/search` | Rich list, statistics, search |
| `/api/sync` | Indexer sync state |
| `/api/network` | Network, chain health, seed nodes and node feeds |
| `/api/mempool`, `/api/market`, `/api/coin` | Mempool, market data, coin constants |
| `/api/masternodes` | Masternodes |
| `/api/migration` | Migration transparency |
| `/api/ai` | Read-only endpoints for AI assistants (see below) |
| `/api/admin` | Admin endpoints, protected by `ADMIN_API_KEY` |

Versioned namespace:

- `/api/v1/meta`
- `/api/v1/network/*`
- `/api/v1/rewards/*`
- `/api/v1/blocks/*`, `/api/v1/txs/*`, `/api/v1/address/*`
- `/api/v1/masternodes/*`
- `/api/v1/provider-tags/*`
- `/api/v1/node-inventory` and `/api/v1/node-inventory/versions`
- `/api/v1/network-noise/summary` (public) and `/api/v1/network-noise/ingest` (per-node bearer token)
- `/api/v1/migration/*`

### Amounts

A field whose name ends in `Sat` holds whole satoshis as a string and is exact. The same name without it
holds DFCN as a JSON number, and above 90,071,992.54740991 DFCN (2^53 - 1 satoshis) its last digit can be
off, so calculate with the `Sat` field. `/api/ai/*` names its amounts differently (see below).

### Masternode and stake parts of the block reward

`/api/v1/blocks/latest` (`rewardSplit`), `/api/v1/rewards/current` and the stake reward in
`/api/stats` split what a block minted into the masternode payment and the stake reward. The
masternode payment follows DeFCoN Core's rule for the block's height: 10 000 DFCN before the v23.1
activation and 5 000 DFCN from it; the rest is the stake reward (500 DFCN). As for the PoSe era
above, the activation height comes from the daemon (`getblockchaininfo.softforks.v231.height`,
checked again once a minute), so a release that moves it needs no explorer change. While the daemon
does not report it, the last reported height stays in use, and before the first report the height
built into Core v23.1.1, block 191 232. `INITIAL_REWARD` in `/api/coin` stays the payment before
v23.1. The web pages take the masternode payment from `/api/stats` only: while it has no block
reward to report (`blockReward` is 0), they show no payment and no income estimate.

### When a masternode is paid

DeFCoN Core pays one masternode per block, in a fixed order: of those not banned, the one whose last
payment is the lowest block. A masternode that came back from a PoSe ban counts from its return when that is
later, and one that was never paid from its registration. `GET /api/v1/masternodes/payment-queue` gives
that order for the whole list, rebuilt from the daemon's `protx list` at the explorer's newest block. The
daemon is asked once per block, whatever the number of visitors.

- `height`, `blockTime`: the block the order belongs to, and its time. While the daemon does not answer, the
  last order stands in for up to 30 minutes: `height` then stays behind the explorer's newest block, and the
  pages say so. `reward` is what the next block pays, and `queueLength` how many masternodes are in line.
- Each of `entries` has the `proTxHash`, `lastPaidHeight` (0: never paid; null: not known), `lastPaidAt`
  and `nextHeight`, the block that will pay it. The first in line is paid by block `height + 1`.
- `state` is `queued`, `banned`, `suspended` (its reward is withheld) or `unknown`. Only a queued
  masternode has a `nextHeight`. If one masternode in line cannot be placed, because the daemon left out a
  value or it is of a type with a rule of its own, every one in line is `unknown` and `queueLength` is null.

The block holds until the list changes: a ban ahead of a masternode brings it one block forward, and a new one,
or one back from a PoSe ban, joins at the end. Checked on 2026-12-23 against the last 500 blocks: from one block to a whole
round of 182 ahead, all 3 812 predictions named the masternode that was paid. No masternode was banned or
came back in that time. The clock is less certain. The pages expect a block every 150 seconds and show a
window around the time, from 6 minutes before to 9 after for the next block, up to 20 before and 30 after
for a far one; over the last 6 000 blocks the real time was inside it in 93 to 98 of 100 cases, depending on
the distance. The times on the pages are in the visitor's own zone, which the browser knows; the server
never learns it.

`GET /api/v1/masternodes/:id` takes `queuePosition` and `nextPayoutEta` (seconds from now) from the same
order, counted from the explorer's newest block. Both are null when the place is not known, or not known
within two seconds. Before, they followed the order of registration, which is not how the network pays.

### The last 24 hours in `/api/stats`

`txCount24h`, `blockCount24h` and the two amounts below cover the last 24 hours to the second. `flow24h`
lists the current UTC hour so far and the 23 full hours before it, so its blocks can add up to fewer
than `blockCount24h`.

- `transferValue24h` is what ordinary transactions paid out, in DFCN. Change that goes back to the sender
  is included, because the chain does not mark it. Block rewards and stakes are left out. The field is
  absent when the reward or the stake of one of the blocks is not known.
- `totalValueTransferred24h` adds up every output, with the block rewards and the staked coins that return
  to the staker. Those are most of it, so do not read it as the amount transferred.
- `stakingWallets` counts the wallets that won a block. A stake spends only coins of the wallet that signs
  it, and since v23.1 a wallet gathers coins from its other addresses into a winning stake, so the
  addresses one stake spends count as one wallet, and so do stakes that share an address. A wallet whose
  addresses never stake together in the 24 hours still counts once per address. The field is absent when
  no block of the day has a readable stake.

### How old the home page overview is

`GET /api/dashboard/overview` answers from a snapshot. It is rebuilt when a block arrives at the chain tip,
and otherwise once it is older than 20 seconds (15 to 30, from `CACHE_TTL_SECONDS`). Its `data` says how
old that snapshot is:

- `ageSeconds`: whole seconds since the snapshot's build started, by the server's clock. It is an age and
  not a time of day, because a visitor's clock can be off from the server's; the page counts it back from
  when the answer arrived.
- `stale: true`: the rebuild failed and the server answered with the snapshot it kept, up to two minutes
  old. Without such a snapshot (younger than two minutes, and of the current chain after a rollback) the
  request fails (500). The field is absent from every other answer.

The overview the server puts into the home page HTML carries `ageSeconds` too, but never `stale`: the page
asks for a fresh overview at once, and that request says whether the refresh works. The home page shows
"The latest data could not be refreshed. Showing data from …" for a stale answer and when a refresh fails
after the rows arrived, with the time the rows were built. Servers before 2026-12 sent neither field; the
page then dates the rows from when they arrived.

### Current price

`GET /api/market` returns the current price from the configured source. With Qutrade (the
default) `price.usd` is the last price of the configured USDT market, so it is a price in USDT,
not a dollar average. Four fields say where the price comes from and how old it is:

- `exchange`: the exchange (`Qutrade`); null for an average over many markets (CoinGecko);
- `pair`: what `price.usd` is quoted in, as BASE/QUOTE: the market (`DFCN/USDT`), or
  `DFCN/USD` for an average; null when there is no USD price;
- `lastTradeAt`: the time of the newest trade on that market, read from the same trade list as
  the price history (below) and at most a minute behind it. Null when it is not known: CoinGecko
  gives no trades, the trade list did not answer within five seconds, or nobody traded in the
  last 30 days;
- `fetchedAt`: when the server read this snapshot from the source.

`lastUpdatedAt` (and `freshness`, `ageSeconds` from it) is the source's own update time. On
Qutrade that is the time of its ticker, which moves without a trade: a price can be "fresh" while
the last trade is a day old. The home page shows the market, the exchange and the time of the
last trade next to the price.

### Price history

`GET /api/market/history?days=N` (1 to 365, default 30) returns the price points of the last N
days, oldest first. With Qutrade as the price source (the default) every point is one trade of
the configured USDT market: `timestamp` (Unix seconds), `priceUsd` and `volumeUsd` (the trade's
size in USDT). The web pages do not use this endpoint; it is there for other programs.

`status` says what an answer means:

- `ok`: the source answered and the period has points;
- `empty`: the source answered and the period has none (on an exchange: nobody traded);
- `unavailable`: the source is not configured, did not answer, or sent something that is not
  the documented answer (an error page, for instance). Nothing is known about the period, and
  the server logs the reason.

`available` is true exactly when `points` is not empty. `truncated` is true when the period
holds older trades than the ones returned.

The trades come from the exchange's v2 trade list (`/trading_history`), which gives 1000 trades
a page and allows one request a second. The server keeps the trades it has read in memory: the
first request for a long period after a start takes about a second per 1000 trades (a full year
took 20 pages in December 2026), later ones ask the exchange only for trades newer than the last
one kept, and only once the kept ones are older than `CACHE_TTL_SECONDS` (five seconds at
least). One request reads at most 30 pages and stops asking for more after 45 seconds; a period
that needs more is answered in part with `truncated: true`, and the next request carries on
from there. A failing exchange is asked again after the same pause, not once per request.

### The chain day by day

`GET /api/v1/network/daily?days=30|90|365` (90 without `days`) gives one entry for each finished day in UTC, oldest
first: the "Trends" of the Network page. `&format=csv` gives the same as a file.

| Field | Meaning |
|---|---|
| `blocks` | blocks whose time is in the day |
| `longGaps` | blocks that came more than 20 minutes after the one before them |
| `longestGapSeconds` | the longest time between two blocks, also when it was shorter than that; a gap over midnight belongs to the day it ended on |
| `difficulty` | the average of the day's blocks |
| `transfers` | transactions that are neither a block reward nor a stake, and have an output |
| `transferSat` | what the ordinary transactions paid out, in satoshis, change included; the same rule as `transferValue24h` in `/api/stats` |
| `stakingWallets` | wallets that won a block; the addresses one stake spends count as one wallet |
| `topFourShare` | the part of the staked blocks, in percent, that the four wallets with the most of them won |
| `newAddresses` | addresses seen for the first time |

A figure that is not known is `null`. A day is finished when the chain is two hours into the next one; the day the
chain started on, which was not a whole one, is left out. The server counts the days from its own database after each
start, the newest first, and keeps them in memory: nothing is stored for this. Until it is done, `pending` (in a file
the header `X-Pending-Days`) says how many days of the period are still missing, and the answer is not to be cached.
When blocks are replaced, the days that lost some of theirs are counted again.

### Transfers on the home page

`GET /api/dashboard/overview` carries `transfers`: the ten latest transactions that move coins, newest first,
however old. The home page lists them under "Transfers"; "All" lists `txs`, the ten latest transactions of any
kind. Left out of `transfers`:

- block rewards and stakes, also a stake whose staker is unknown;
- the chain's own transactions without inputs or outputs, such as quorum commitments;
- a transaction whose outputs are all worth nothing;
- a special transaction, such as a masternode's service update, that pays only the addresses it spent from:
  DeFCoN Core's wallet pays its fee from one address and sends the change back there. One that also pays another
  address, as a registration that creates its collateral there does, is listed. `txType` tells which transactions
  are special; for one stored without it, version 3 does;
- a transaction stored without the script of its first output, because nothing then tells it from a stake.

The server alone decides this. Each row of `transfers` and `txs` says it with `transfer` (`true` or `false`), and
under "All" the page shows no amount for a masternode's own transaction that paid nobody.

An ordinary transaction to its sender's own address is listed. Before 2026-12 the list held other transactions
too, and only from the latest 200 that were not block rewards. The server reads it from a partial index of the
transactions (`transfer_candidates`), which MongoDB builds when the server first starts with this version.

The amount the home page shows for a transfer is what was paid; under it the page says what the other outputs
add up to and how many there are ("+110,726.64 in 1 other output"), and the exact figures are in the row's
tooltip. The chain does not mark change, and the change often goes to a new address, so this is a reading, not a
fact of the chain: people send round amounts, and the change is what the fee has left of a coin. An output with at
least two decimals more than every other one is taken for the change, and the largest of the rest is shown; without
such an output, the largest of all. A payment about as odd as its change is told from it by size alone, and one with two decimals more than its change is
taken for the change. The API is
unchanged: `totalValueOut` is still the sum of all outputs, and each output's amount is in `vout`. When an output's
amount is not known, the page falls back to `totalValueOut`. Rewards, stakes and the other lists and pages still show
the sum of all outputs.

### What a masternode was paid

`GET /api/v1/masternodes/:id/payouts?days=7|30|90` (30 without `days`; `:id` is the proTxHash or the collateral
`txid-index`) lists the blocks that paid one masternode in the last days, newest first, with the exact amount and
its outputs: two when the operator has a share. `total` adds them up. `&format=csv` gives the same as a file, one
line per output, with the time in UTC and the amount in DFCN with eight decimals. When payouts of the period are
missing, the last lines of the file say which: those from before the record, those of the newest blocks when the
record has fallen behind, and those of blocks whose masternode is not known (all three are explained below).

The chain shows a payment to an address, and many masternodes can share one. Which masternode a block paid comes
from DeFCoN Core (`masternode payments`, v23.1.1), asked once for each new block. It is kept only when the block's
coinbase has every output Core names, by script and exact amount, and no output counts twice.

- `from` and `to` are the start and the end of the period, in Unix seconds by the server's clock.
- `recorded` names the blocks this is known for. The record starts with the newest block when the server first runs
  with this feature, and grows with the chain. Older blocks are not in it. `blocksBehind` counts the newest blocks
  that are not in it yet.
- Core needs its transaction index (`txindex=1`) to answer for a block with ordinary transactions. While the index is
  missing or still being built, the record waits at the first such block, tries again every five minutes and writes a
  warning to the server's log.
- `unassigned` is what the masternode's present payout address got in the period from blocks whose masternode is not
  known: those before the record, and those where the two sources did not agree. `sharedBy` is how many masternodes
  name that address today. With more than one, the sum is not this masternode's.
- The payments of blocks that were replaced are removed with the blocks.

### What counts as an address

Every endpoint, the search and the pages use one check (`shared/src/address.ts`): Base58Check with the version byte of
the network, not the first letter.

| Network | A key's address (P2PKH) | A script's address (P2SH) |
|---|---|---|
| mainnet | 30, starts with `D` | 22, starts with `A` or `9` |
| devnet | 55 | 10 |

The server takes the mainnet's unless `P2PKH_VERSION` names the devnet. For anything else the address endpoints answer
`400` with one of `Address is too short`, `Address is too long`, `Invalid address characters`, `Invalid address checksum`
and `Invalid address prefix` (a good address of another network); the search finds nothing (`404`), and `/api/ai/lookup`
answers `400` with the kinds of text it takes. An address in order that the chain has not seen answers `404`, and an
empty list of transactions. The Rich List, the address counts of `/api/stats` and `addressPrefix` of `/api/v1/meta` are
about the addresses of keys only.

### Burned coins

`GET /api/burn?page=&limit=` lists what was burned, newest first. The burn script is `6a0c4446434e2d4255524e2d5631`:
`OP_RETURN` and the text `DFCN-BURN-V1`. It fails whatever is brought to spend it. Two outputs burn, and only with an
amount on them; each is known by its whole script, and any other `OP_RETURN` output is not counted:

- one that pays the burn address `AC2zvtqVV5F3SLuCx8hNXmJupiGkXXefW6`, the hash of that script (`toAddressSat`);
- one that holds the script itself (`directSat`).

`total` (`count`, `amountSat` and its two parts) and `burns` are of transactions in blocks. They are read from the stored
transactions, so when blocks are replaced their burns go with them. `chainLocked` of a burn is as elsewhere. `pending`
lists the burns that wait in the node's mempool; they are in no sum, and `pending` is `null` when that is not known: the
node does not answer, or its mempool is long and has not been looked through yet. Amounts are whole satoshis, as text.

`supply.circulating` of `GET /api/stats` is the node's `moneysupply` less everything burned, which `supply.burned` gives
in DFCN; the shares of `GET /api/richlist/distribution` are of the same supply. Core adds up every output ever made less
every input, so that figure holds both kinds of burn. (The sum of the node's unspent outputs, `gettxoutsetinfo`, is
another one: it leaves the second kind out already.) While the node does not answer, the supply is the sum of the
balances less what the burn address got: a direct burn is in no balance.

The second kind has no address to be found by, so MongoDB builds an index of its own for it (`direct_burns`) when the
server first starts with this version.

### Outputs of several addresses

A multisig output can belong to several addresses. The chain held none when this was written (2026-12-15), but
the rules are fixed:

- `GET /api/address/{address}/txs` gives every address of an output, up to 20. The other transaction lists give
  only the first one; `GET /api/tx/{txid}` gives them all.
- The balance and the total received of each address count the whole amount, so the balances of such addresses
  do not add up to the coins in circulation.
- Spending the output lowers the balance of its first address only. The others keep the amount.

### Filtering the transactions of an address

`GET /api/address/{address}/txs` lists the transactions of an address, newest first. Three optional parameters keep
only a part of them, and `pagination.total` then counts what matches:

- `kind`: `received`, `sent`, `stake` or `reward`. Every transaction of an address is of exactly one of them:
  - `reward`: a block reward that pays the address, such as a masternode payment;
  - `stake`: a stake the address put coins into, or that pays it. What a stake earned is inside it, not a `reward`;
  - `received`: any other transaction that the address put nothing into, or got more from than it put in;
  - `sent`: any other transaction that spent coins of the address, also when it sent them to itself.
- `from` and `to`: days such as `2026-12-31`, in UTC, by the time of the block. Both days belong to the period.

These are the filters of the address page, which keeps them in its own URL under the same names. A kind, a day or a
period that makes no sense answers `400`. A filtered list may have to look at every transaction of the address, so
it allows 120 requests a minute for each visitor. What an address received and sent is read from an index of its
own (`address_transfers`), which MongoDB builds when the server first starts with this version.

### The transactions of an address as a file

`GET /api/v1/address/{address}/export.csv` gives the same transactions as a CSV file, with the same `kind`, `from` and
`to`. "Download CSV" on the address page is this file, with the filters of the page.

| Column | Meaning |
|---|---|
| `time_utc` | the time of the block, such as `2026-12-24T12:00:00.000Z` |
| `block`, `txid`, `kind` | the block's height, the transaction, and its kind as in the filter above |
| `received_dfcn` | what the transaction paid the address |
| `sent_dfcn` | what the address put into it |
| `net_dfcn` | the difference: what the balance changed by. For a stake of this address alone, what the stake earned |

- Amounts are exact, with eight decimals. An amount the explorer does not know is an empty cell.
- The lines are newest first, at most 10 000. When more transactions match, the header `X-Truncated` is `true` and the
  last line says so; `X-Total-Count` always has the whole number. Shorter periods give the others.
- Without a filter, and with nothing left out, the `net_dfcn` add up to the balance the explorer gives for the address.
  Only a transaction with an input the explorer could not trace makes a difference: the balance leaves it out.
- The file is built for each request and never cached. A visitor can ask for ten a minute. A download that breaks off
  is not complete: the connection is cut, so programs report an error.

### Blocks that were replaced

The daemon can replace the last blocks of the chain by others (a chain reorganization). The explorer then
removes the old blocks and reads the new ones, also when this happens while it is reading, or after a block that it
had only half stored:

- A block or transaction that is not in the chain any more answers `404` when asked for by its hash. Lists,
  totals and confirmations are those of the new chain. The server does not repeat an answer from before, not
  even when the database cannot be read.
- A transaction of a replaced block that the node has back in its mempool answers as one that waits for a
  block (see "Transactions that wait for a block"). The stake and the coinbase of a replaced block answer `404`.
- A transaction that a later block takes in again answers `200` with that block.
- Address balances and the rich list follow once the address index has been rebuilt, which can take a few
  minutes.
- A CDN or a browser may repeat an earlier answer for as long as the answer's `Cache-Control` headers allow:
  for these endpoints at most 20 seconds, and up to 20 more while it asks for a new one.

### ChainLocks

A ChainLock is the masternode quorum's signature on a block. The node never replaces that block or one below
it, so they are final. The explorer says so in `chainLocked`:

- `true`: a ChainLock covers the block. `false`: the block is above the newest ChainLock. Left out: the server
  cannot say. A missing field does not mean `false`.
- It is on each block of `GET /api/blocks`, `GET /api/blocks/latest`, `GET /api/block/{hashOrHeight}` and of
  `blocks` in `GET /api/dashboard/overview`, and on `GET /api/tx/{txid}`, where it is the state of the block
  that holds the transaction. Transaction lists, `/api/v1` and the AI endpoints do not carry it.
- `GET /api/network` carries `chainLock`: `enabled` (whether the node enforces ChainLocks), the `height` and
  `hash` of the newest locked block (`null` while there is none) and `blocksBehind`, the number of blocks the
  node's chain has above it. `chainLock` is `null` when the server has no current reading.

The server reads the newest lock from the node every 5 seconds (`getblockchaininfo`, DeFCoN Core v23.1.1 or
later); no request asks the node. `chainLocked` is left out when the last reading that worked is older than 15
seconds, when ChainLocks are switched off, when the node has no lock yet, and when the explorer's database does
not hold the locked block: it is still catching up, or it is on blocks the node has replaced.

An answer with a `chainLocked: false` in it is sent with `Cache-Control: no-store`, so that the next request
sees the lock as soon as it is there. The realtime connection announces each new lock (`chainlock:new`).

### Transactions that wait for a block

`GET /api/tx/{txid}` also answers for a transaction that is in no block the explorer holds, when the explorer's
node has it:

- `200` with `pending: true` and `confirmations: 0`, and without `blockhash`, `blockheight`, `blocktime` and
  `chainLocked`. The outputs are there. An input has its amount and address only when the explorer holds the
  transaction it spends; without one of them the total of the inputs is left out. The fee is the node's own
  figure; when the node gives none, it is what the inputs leave over the outputs, or left out when an input
  is not known.
- `live` says what the node last reported:
  - `state`: `mempool` (it waits in the node's mempool), `mined` (the node has it in a block of its chain, at
    `minedHeight`, that the explorer has not read yet) or `left-mempool` (it waited before; now the node
    does not have it waiting and reports no block for it: it was replaced or dropped, or a block holds it
    that the node does not report, as a node without a transaction index does not);
  - `firstSeenAt`: when the node took it into its mempool (Unix seconds), `null` when the explorer did not
    see it there;
  - `instantLock`: `locked` (the node holds an InstantSend lock for it; this stays once seen), `none-seen`
    (it was seen waiting and the node held no lock) or `unknown`;
  - `checkedAt` (Unix seconds) and `stale`: with `stale: true` the node could not be asked for more than 15
    seconds, and the rest is what it said at `checkedAt`.
- `404` when the node does not have it waiting either. `error.node` is `not-known` (the node was asked) or
  `unavailable` (the node could not be asked, so the transaction may exist).
- Once a block holds the transaction the answer is the usual one. If the explorer followed the transaction
  while it waited, `live` stays on it with `firstSeenAt` and `instantLock` only. That is kept in memory: other
  transactions do not have it, and it is gone 10 minutes after the last request for the transaction, and
  when the server restarts.

`GET /api/search` finds such a transaction by its full ID in the same way. These answers, and every `404` of
the two endpoints for a 64-character ID, are sent with `Cache-Control: no-store`.

The node is the explorer's own, so "not known" is not "does not exist": a transaction that was just sent may
not have reached it yet, and a node without a transaction index does not find a transaction that a block
already holds.

How the node is asked: a request for a transaction the database does not hold puts it on a list of at most 500
transactions, each kept for 10 minutes after the last request for it. The server asks the node about the whole
list together (`gettxchainlocks` and `getislocks`, up to 100 IDs a call; checked against DeFCoN Core v23.1.1):
every 5 seconds, and when a request adds a transaction, but never more than once a second. A request waits up
to 2.5 seconds for that answer and never asks the node on its own. A transaction the node finds outside the
blocks of its chain is then fetched (`getrawtransaction`, `getmempoolentry`; at most 20 in one round), and
again every minute while it is followed. A node with a transaction index finds the transactions of blocks it
has replaced in the same way; those come with their old block and are not shown as waiting. A node without
one does not find a transaction once a block holds it: until the explorer has read that block, a transaction
that was followed while it waited is `left-mempool`, and any other is answered with `404`.

### Special transactions

`GET /api/tx/{txid}` says what a special transaction does. `txType` is DeFCoN Core's number for its type (0 is
an ordinary transaction), and `special` has the public fields of these types, told apart by `kind`. (The
`txType` of `GET /api/v1/txs/latest` is another one: a word for the list, such as `normal`.)

| `txType` | `kind` | Fields besides `kind` |
|---|---|---|
| 1 | `register` | `proTxHash`, `service`, `collateral` (`txid`, `vout`), `operatorKey` (left out where it was not kept yet), `ownerAddress`, `votingAddress`, `payoutAddress`, `operatorReward` (percent of each payout) |
| 2 | `update-service` | `proTxHash`, `service`, `operatorPayoutAddress` |
| 3 | `update-registrar` | `proTxHash`, `operatorKey`, `votingAddress`, `payoutAddress`; all are named, also those that stay the same |
| 4 | `revoke` | `proTxHash`, `reason` (`not-given`, `end-of-service`, `compromised-keys`, `change-of-keys`) |
| 5 | `coinbase` | `height`, `chainLockHeight` (the block of the ChainLock it carries) |
| 6 | `quorum-commitment` | `quorumType`, `quorumHash` (the block its members were chosen at), `members`, `validMembers`, `signers` |

`proTxHash` names the masternode. A field is `null` when the transaction does not name it. A quorum commitment
with 0 `validMembers` and 0 `signers` is an empty one: the quorum's key was not ready for that block, and a later
block can still bring it. `special` is left out for an ordinary transaction, for any other type, and when the
daemon's answer cannot be read.

The transactions of a block (`GET /api/block/{id}/txs`), of an address (`GET /api/address/{address}/txs`) and of the
home page carry `txType` too, where it was stored, but not `special`. The home page and the address page call types
1 to 4 by a name of their own ("MN update"); on an address page, for the address that paid.

Both are stored with each new block. A transaction that was indexed before that is read from the daemon when it
is opened: once, then kept in memory, at most four at a time. The request waits up to two seconds for it. Without
an answer both fields are left out, and that transaction is asked for again after a minute at the earliest.

### The history of a masternode

`GET /api/v1/masternodes/:id/history` (`:id` is the proTxHash or the collateral `txid-index`) lists what the
chain's transactions did to one masternode:

- `registration`: the transaction that registered it, with its block, time and settings. `special` is `null` while
  the settings cannot be read, and `height` and `time` when not even the block is known.
- `changes`: its service updates, registration updates and revocations, newest first, at most 200, each with the
  `special` fields above. A registration update names all three settings every time; which of them changed shows
  against the one before it.
- `recordedFromHeight`: every change since this block is in the list. It is the first block the explorer stored with
  the types of its transactions or, with more than 200 changes, the one after the oldest change in the list; `null`
  while there is none. A change between the registration and that block may be missing.

Status changes, bans and recoveries are not transactions about the masternode. They stay in
`GET /api/v1/masternodes/:id/events`; the masternode's page shows both together.

## Realtime WebSocket

- local: `ws://127.0.0.1:3001/ws`
- behind a TLS proxy: `wss://<your-domain>/ws`

Server events: `hello`, `sync:status`, `block:new`, `tx:new`, `chainlock:new`, `tx:status`, `pong`, `error`.
Client event: `ping`.

`chainlock:new` carries the `height` and `hash` of the newest ChainLocked block the explorer holds. A page asks
again for what an earlier answer gave as `chainLocked: false`.

`tx:status` carries the `txid` of a followed transaction (see "Transactions that wait for a block") of which
the node now says something else: it has it in its mempool, an InstantSend lock arrived, it is in a block, or
it left the mempool. Every connection gets it; a page that shows that transaction asks for it again.

When `CORS_ORIGINS` is set, it also decides which `Origin` values may open `/ws`.

## Provider tags

Provider attribution works by CIDR/IP rules.

Public endpoints:

- `GET /api/v1/provider-tags/active`
- `POST /api/v1/provider-tags/submit`
- `POST /api/v1/provider-tags/submit-bulk`

The bulk flow takes one entry per line (`IP`, `IP:port` or CIDR), normalizes entries to CIDR (`IP` becomes
`/32`), removes duplicates, reports invalid lines and queues everything for review (`pending`) instead of
activating it.

Admin endpoints (`x-api-key: <ADMIN_API_KEY>` or `Authorization: Bearer <ADMIN_API_KEY>`):

- `GET /api/admin/provider-tags`, `POST /api/admin/provider-tags`
- `PATCH /api/admin/provider-tags/:id/active`
- `GET /api/admin/provider-tags/submissions`
- `POST /api/admin/provider-tags/submissions/:id/approve`
- `POST /api/admin/provider-tags/submissions/:id/reject`

When the Telegram bot is enabled, single submissions (`POST /api/v1/provider-tags/submit`) are also sent to
the admin with approve and reject buttons. Bulk submissions are reviewed through the admin API only.

## Nodes and node inventory

- `GET /api/network/seed-nodes`: the three hardcoded seed nodes from DeFCoN Core `chainparamsseeds.h`. Each
  seed publishes `http://<seed>/api/seed-status.json`; the server polls it every 60 seconds and reports
  divergence only when two seeds show different hashes at the same height or their tips are more than 3
  blocks apart.
- `GET /api/network/pre-release-nodes`: the Test Nodes panel. Optional external feed at
  `PRE_RELEASE_NODES_API_URL`; `PRE_RELEASE_NODES_API_KEY` is sent as `X-API-Key` from the server only and
  never reaches the browser.
- `GET /api/network/dns-seeder-nodes`: the DNS-Seeder panel. Optional external feed at `DNS_SEEDER_API_URL`.
  The existing `success` / `data[]` envelope now also includes `meta`: DNS feed state (`ok`, `stale`,
  `disabled`), retrieval and last-attempt times, row counts, and the independent daemon peer snapshot's
  state and observation time. The crawler snapshot time and completeness remain explicitly unknown;
  fetching a feed does not establish its measurement age. Invalid feed shapes return 503, or retain a
  still-allowed old feed labelled `stale`. An empty valid feed and a disabled feed are distinct.
  The legacy `uptime2h` field exposes a normalized feed percentage; its producer and meaning have not been
  verified, so it does not establish time-based uptime.
  Requests coalesce and keep the existing short cache, timeout, failure backoff and stale-age bounds.
  Upstream feed downloads are capped at 5 MiB; normalized output at 10,000 unique endpoints.
  Rejected, duplicate and omitted records are counted. The Nodes page manually paginates all returned endpoints.
  `isLivePeer` requires a fresh outbound `getpeerinfo` entry for the exact normalized IP and port;
  inbound connections do not verify a remote listening port. One RPC snapshot supplies height and
  version. Missing heights stay null; connection counts are never substituted for the remote node's
  peer count. Version fields identify their source. Crawler hashes and heights remain discovery metadata
  and are never combined with peer heights to assert a chain hash match. A failed RPC refresh withdraws
  direct-peer claims; the browser also expires them after 180 seconds or a failed API refresh.
  `meta.portFailureEvidence` is `unavailable`: peer absence, feed percentage and last-seen age cannot identify
  PORT_REFUSED / PORT_TIMEOUT, consecutive failed attempts, or agreement between independent failure
  measurements. Unknown reachability has a neutral badge and no operator-action cue. This adapter
  introduces no active port probes, scheduled collector or configuration change.
- `GET /api/network/chain-health`, `GET /api/network/ops-status`
- `GET /api/v1/node-inventory`, `GET /api/v1/node-inventory/versions`

Both external feeds return JSON: an array of node records, or an object with a `data` or `nodes` array. The
feed routes normalize the fields, enrich DNS-seeder rows with local peer metadata and live peer heights from
RPC when available, serve the last good snapshot on upstream failure while it is younger than
`NODE_INVENTORY_STALE_MAX_AGE_MS`, and return an empty list, without an upstream request, when the feed URL is
unset.

`nodeInventory.service` collects all sources every `NODE_INVENTORY_POLL_INTERVAL_MS` and stores the result in
MongoDB. The node-inventory endpoints mark nodes below `NODE_INVENTORY_MIN_VERSION` (default `23.1.1`) as
deprecated: Core v23.1.1 activates the v23.1 rules at block 191 232, where a v23.0.0 node leaves the chain, and a
v23.1.0 node already left it at the first activation height 187 200. In each node row, `lastObservedAt` is when
the scanner last found the node in any source, and `lastSeenAt` is the newest time its sources give for the node
(a feed row without its own time counts the poll time). A masternode the daemon lists without a contact time adds
no time, so a node known only from that list has `lastSeenAt: null`: listed, not seen.

The public Network page uses `GET /api/v1/node-inventory/active-versions`:

- Membership comes from the current daemon snapshot (`ENABLED` + `POSE_PENALTY`),
  deduplicated by masternode identity. Banned, inactive and removed entries cannot
  re-enter through old inventory records. Active status is not proof of reachability;
  a missing crawler observation alone does not mark a masternode offline.
- Versions are joined by the current IP and port. Every known version is counted
  in its version bucket, including older observations. Missing versions are unknown;
  all active nodes stay in the denominator. Freshness is independent: only
  `lastVersionObservedAt` within the last 24 hours qualifies as fresh. Old, undated
  or future-dated observations are stale, but still count toward their last-known
  version. `recommended` and `deprecated` count all identified versions;
  `coveragePct` continues to describe fresh observation coverage.
- The response exposes `statusObservedAt`, the configured `inventoryPollSeconds`
  and `versionMaxAgeSeconds`. The browser polls every 30 seconds while visible;
  inventory collection defaults to 300 seconds. External source delays are additional.
- HTTP caching is disabled for this endpoint; daemon snapshot reuse follows
  `CACHE_TTL_SECONDS`. RPC/inventory errors return 503 rather than historical percentages.
  An empty RPC result also returns 503 because the legacy RPC adapter cannot
  distinguish an empty network from all fallback calls failing.
- The older `/versions` endpoint retains its historical IP-sample semantics.

## Network noise

Agents running next to monitored nodes push observations to `POST /api/v1/network-noise/ingest` with a
per-node bearer token; `GET /api/v1/network-noise/summary` feeds the Network Noise Monitor page. Ingest is
disabled unless `NETWORK_NOISE_MONITOR_ENABLED=true`. The contract and scoring are in
[`network-noise-monitor.md`](network-noise-monitor.md).
Both v1 batches and v2 batches with structured `poseEvents` are accepted. Public
`GET /api/v1/network-noise/pose-events` provides paginated, filterable observation
candidates with separate event/observer counts. Its evidence remains `log_observed`
and `unverified`; this collector does not establish canonical PoSe attribution.

## Canonical quorum commitments

`GET /api/v1/masternodes/pose-chain` is a public, rate-limited, no-store endpoint
for the opt-in v23 mainnet commitment collector. Query parameters: `hours` (1–8760,
default 24), `page` (1–10000, default 1), `limit` (1–50, default 10), optional
`quorumType` (0–255) and `proTxHash` (64 hex characters, normalized to lowercase).

The response separates `coverage`, quorum summaries and paginated commitments.
`ready` means the collected prefix passed canonicality checks; use
`coverage.caughtUp`, `remainingBlocks` and `confirmedThroughHeight` to assess
backfill progress. Disabled, collecting, unavailable or stale collectors return
coverage with empty evidence arrays. A reorg or collection generation change
during a query also suppresses the evidence.

Each commitment reports its block/transaction, quorum type/base/index, version,
`membershipStatus`, participant and invalid-member counts, and observer counts.
`chain_verified_membership` means ordered RPC member identities agree with the
mined payload's validity bitset. It does not by itself establish a ban, reconstruct
old PoSe scores, or explain why a DKG member was invalid. `membership_unavailable`
and `unsupported_payload` remain `unknown`; decoded `memberSlots`/`invalidSlots`
are bitset sizes, not counts of actual masternodes. Null commitments have no
participants. Observer counts use exact block/height/type/base/member matches
from unexpired penalty, ban or DKG observations whose event and report times are
not in the future and passed the receipt check, and deduplicate node IDs. BANNED_BY uses the same time filter.
Those observations retain their separate unverified evidence status.
For BANNED_BY, reports that expire while the attribution is being read are
excluded from the final observer count; a node still counts if another matching
report from that node remains unexpired.
The pose-chain commitment and member observer counts apply the same expiry
recheck after the collector-state validation.

With the separately enabled historical scoring stage, `penaltyCoverage` reports
verified, pending, unavailable, unsupported and inconsistent commitment blocks
within the requested time and height window of the confirmed collected prefix.
Commitment backfill completion does not imply penalty backfill completion.
Each row carries `penaltyAttributionStatus` and a generic gap reason. Per-member
`penaltyEvidence=chain_verified_penalty` requires verified membership and a
complete supported block replay matching historical state. `penalty` then gives
the previous block's score, the score immediately before/after this commitment,
nominal amount, actual signed delta, cap and ban heights. `causedBan=true` belongs
only to the commitment that first reaches the cap for an unbanned node. A valid
member or one absent from the unchanged registry is `not_applicable` with an
explicit `penaltyReason`; an unverified cause remains `unknown` and `penalty=null`.
Quorum summaries distinguish rule applications (including capped zero deltas),
new bans and unknown penalty commitments. The `proTxHash` filter selects whole
commitments containing that member; summary counts still describe those complete
commitments. A DKG punishment does not explain the underlying participation fault.

Configuration, retention and collector constraints are described in
[`network-noise-monitor.md`](network-noise-monitor.md#canonical-commitment-collector).

## AI endpoints and MCP

Read-only endpoints for AI assistants and bots (GET only, `Access-Control-Allow-Origin: *`):

- `GET /api/ai/lookup?q=`: an address, a 64-character transaction or block hash, or a block height
- `GET /api/ai/network`: chain tip and masternode counts
- `GET /api/ai/masternode?q=`: a masternode by IP, `IP:port` or proTxHash

Amounts in `/api/ai/*` responses are integer strings in satoshis (1 DFCN = 100,000,000 satoshis).

Discovery files are served from `client/public`: `/llms.txt`, `/llms-full.txt`, `/.well-known/llms.txt` and
`/.well-known/deftrack-ai.json`.

The `mcp/` workspace is a stdio MCP server with the tools `lookup`, `network`, `masternode` and `pose_bans`.
It sends only `GET` requests to the public API and limits itself to 20 requests per minute. Build, run and
client configuration are in [`mcp/README.md`](../mcp/README.md).
# Operator diagnosis

`GET /api/v1/masternodes/operator-diagnosis` is a no-store, rate-limited read of the
full live registered masternode list and existing retained history/inventory.
It starts no collector or network probe. A validated complete `protx list registered 1`
is required; RPC failure or incomplete state returns 503, with no stale fallback.
Successful snapshots are shared/cached for 30 seconds. The response includes
`generatedAt`, `registeredCount`, `maxPenalty`, `historySince`, `historyLimited`, `dsl`,
and nodes with `proTxHash`, `service`, and server-computed `operatorDiagnosis[]`.
Each diagnosis has `code`, `level`, `evidence`, `message`, `hint`, `since`, `source`,
and `operatorAction` (highlight eligibility).

- `BAN_NEXT_DKG`: unbanned and not DSL-banned, penalty at least
  `max(100, registeredCount) - floor(max(100, registeredCount) * 66 / 100)`.
  Its risk and score-decay estimate assume no new penalties/suspensions or registry
  changes; they do not predict a particular next-block ban.
- `REVIVE_LOOP`: at least three distinct recorded recoveries followed by a ban
  in 1–4 blocks, using stable proTx identity and actual event heights. History is
  limited to the most recent 10,000 retained ban documents in 90 days. Pattern
  evidence does not establish the ban cause or prove a revival script exists.
- `OLD_VERSION`: last observed major version below 23; observations older than
  24 hours are informational. Missing/future observation times are excluded.
- `WRONG_CHAIN`: last-known inventory `behind`/`hash_mismatch`. Behind is lag,
  not proof of a fork. Inventory update time is explicitly distinguished from a
  chain-probe timestamp. Version/chain observations do not qualify for orange cues.
- `DSL_MISSED`: informational, only while `dsl.simulation` exists, the node's
  `lastServiceEpoch` equals `simulation.asOfEpoch` and its `missedServiceEpochs` is
  at least the rule's `suspendEpochs`. The counter is consensus state: consecutive
  committed Sentinel verdicts of MISSED; mass-outage and unobserved epochs neither add
  to it nor reset it. The hint names what the rule would do under enforcement; that
  part is a simulation, not consensus state.

`dsl` comes from `dslstatus`, with `getnetworkinfo` and `getblockchaininfo` read
uncached before and after the registry, and `uptime` read uncached and alone first and
last, so every other answer falls between two answers of one daemon process (one daemon
serves the RPC endpoint at a time). Its `status` is `inactive`, `shadow` (verdicts
recorded, no penalty) or `unknown`, with `reason`, `coreVersion`, `activationHeight`,
`enforcementHeight` (2147483647 means not set), `currentEpoch` (null while inactive:
the daemon does not track epochs before activation) and, in shadow mode,
`latestCommittedEpoch` (the highest `lastServiceEpoch` in the registry, or null while
every counter still has its default 0).

The daemon does not report its DSL constants, so `rule` (`source`, `epochBlocks`,
`suspendEpochs`, `banEpochs`, `massOutagePct`) is pinned to the exact build read from
source and to mainnet: version 230000, `/DeFCoN:23.0.0/`, chain `main`, with 24-block
epochs, suspension at 4 and service ban at 5 missed epochs, and a 15% mass-outage
cut-off. On mainnet that build compiles in DSL activation at height 145464 and no
enforcement height; only devnet and regtest take DSL heights from arguments. `dslstatus`
must report exactly those heights, so `enforcing` must be false.

`dslstatus` and the registry are read in parallel between the two tip reads, so either
may describe any tip in that range. `active` and `enforcing` must hold for the whole
range: a read that crosses the activation height is ambiguous. Once active, the epoch's
24-block range must also contain a tip from that range. The daemon's DSL tick does not
run while it syncs, so a stalled epoch fails this; so does, briefly, a tick that has
not yet processed a just-connected boundary block.

The registry is read at the tip, and a reorg and its reversal between the tip reads
could leave it describing a branch the last tip no longer holds. Its DSL counters are
therefore used only when they equal those at the best ChainLock: `getbestchainlock`
is read after the first `uptime`, both anchors also read `getblockhash` at its height
and `spork active`, and `protx list registered` is also read at that height. While
spork 19 is active the daemon does not connect a block that conflicts with a known
ChainLock, so that block, and the commitments under it, stay in every chain read from
the first anchor on.

These reads support that conclusion only under assumptions they cannot check:

- spork 19 stays active for the whole read (switching it off and on again between the
  two reads would also reset the daemon's best ChainLock);
- the network has no conflicting ChainLocks;
- one daemon process serves the RPC endpoint at a time;
- neither the Explorer's nor the daemon's clock jumps by more than a few seconds
  between the `uptime` reads.

The result is `unknown` with no rule, simulation or `DSL_MISSED` when:

- the version reads fail or differ, or the build is another one;
- the `uptime` reads fail, the daemon has run for under 10 seconds, or the start times
  they imply differ by more than 3 seconds (a restart during the read);
- a tip read fails, or the network is not `main`;
- `dslstatus` fails, reports other heights or does not fit the tip range;
- the tip crossed more than one epoch boundary during the read;
- a committed epoch is ahead of `currentEpoch`;
- the registry holds a commitment whose block (`(E + 1) * 24` for epoch E) is above
  the last tip read;
- once active: no ChainLock is known, the block at its height differs from it in
  either anchor, spork 19 is not active in both reads, or the registry at its height
  cannot be read;
- the registry's nodes or DSL counters differ from those at the ChainLock height (for
  example while the ChainLock trails a block that applied a commitment);
- the registry lacks valid DSL counters.

These failures do not fail the endpoint.

Epoch E is committed in the block that opens E + 1 and a commitment can be skipped.
`simulation` therefore exists only in shadow mode when `latestCommittedEpoch` is at
most one epoch behind the last closed epoch at the last tip read; otherwise `reason`
says that no commitment has been applied or how far the latest one lags. It is bound
to that commitment and has these fields:

- `asOfEpoch`: the commitment's epoch;
- `wouldSuspend` and `wouldBan`: nodes at or above the suspension and ban thresholds;
- `uncounted`: registered nodes whose counter that commitment did not write.

The simulation ignores PoSe bans. Enforced DSL state is not interpreted: no verified
rule has an enforcement height.

Inventory is matched by exact IP/port and compatible registration hash. Only chain
action evidence qualifies for orange highlighting in this phase. The UI expires
action snapshots after three minutes and suppresses them on failed refreshes.
Node links use `/ban-detection?node=<proTx|IP>`; “Operator notice” copies the filtered
diagnoses and evidence times for operator review. It sends no message.
