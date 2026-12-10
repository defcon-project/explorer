import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  HiOutlineArrowTopRightOnSquare,
  HiOutlineCircleStack,
  HiOutlineCube,
  HiOutlineInformationCircle,
  HiOutlineMagnifyingGlass,
} from 'react-icons/hi2';
import { fetchBlock, fetchCoin } from '../services/api';
import { useMarketSnapshot } from '../hooks/useMarketSnapshot';
import { formatAge, formatNumber, formatUtcDate, formatUtcDateTime, parseDate } from '../utils/formatters';
import { blockPath } from '../utils/routes';
import './AboutPage.css';

// The project's own addresses. The wallet link always opens the newest DeFCoN Core release.
const WHITEPAPER_URL = 'https://www.dfcn.io/whitepaper/';
const WALLET_URL = 'https://github.com/defcon-project/defcon/releases/latest';
const GITHUB_URL = 'https://github.com/defcon-project/defcon';
const WEBSITE_URL = 'https://www.dfcn.io/';
const DISCORD_URL = 'https://discord.gg/WzN5jawYZk';
const X_URL = 'https://x.com/dfcn_io';
const TELEGRAM_URL = 'https://t.me/+-qQf_V3HhM4yZWJi';
const TELEGRAM_NEWS_URL = 'https://t.me/+mqXYED0itwg5OGY0';
const BITCOINTALK_URL = 'https://bitcointalk.org/index.php?topic=5578821.0';

const LOADING = '…';
const UNAVAILABLE = 'Unavailable';

/** "2 min 30 s" for 150 seconds; whole minutes and seconds only where they are not zero. */
function formatBlockTime(seconds: number): string {
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes === 0) return `${rest} s`;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

function ExternalLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  );
}

function Resource({ title, description, href, to }: { title: string; description: string; href?: string; to?: string }) {
  const label = (
    <>
      {title}
      {href && <HiOutlineArrowTopRightOnSquare aria-hidden="true" />}
    </>
  );
  return (
    <li className="about-resource">
      {to ? (
        <Link to={to} className="about-resource-link">{label}</Link>
      ) : (
        <ExternalLink href={href!} className="about-resource-link">{label}</ExternalLink>
      )}
      <span className="about-resource-note">{description}</span>
    </li>
  );
}

export default function AboutPage() {
  const coinQuery = useQuery({ queryKey: ['coin'], queryFn: fetchCoin });
  const genesisQuery = useQuery({ queryKey: ['block', '0'], queryFn: () => fetchBlock('0') });
  const marketQuery = useMarketSnapshot();

  // A value that is still loading shows "…", one that did not arrive "Unavailable": neither is a fact.
  const coin = coinQuery.data;
  const coinFact = (render: (loaded: NonNullable<typeof coin>) => string | null): string => {
    if (coin) return render(coin) ?? UNAVAILABLE;
    return coinQuery.isPending ? LOADING : UNAVAILABLE;
  };
  const ticker = coinFact((loaded) => (loaded.TICKER ? loaded.TICKER : null));
  const unit = coin?.TICKER || 'DFCN';
  const blockTime = coinFact((loaded) => (positive(loaded.BLOCK_TIME_SECONDS) ? formatBlockTime(loaded.BLOCK_TIME_SECONDS) : null));
  const collateral = coinFact((loaded) =>
    positive(loaded.MASTERNODE_COLLATERAL) ? `${formatNumber(loaded.MASTERNODE_COLLATERAL)} ${unit}` : null
  );
  // Only an answer that says "no maximum" (null) is one: a missing answer is not.
  const maxSupply = coinFact((loaded) => {
    if (loaded.MAX_SUPPLY === null) return 'No fixed maximum';
    return positive(loaded.MAX_SUPPLY) ? `${formatNumber(loaded.MAX_SUPPLY)} ${unit}` : null;
  });

  const genesisTime = genesisQuery.data?.time;
  const genesisDate = positive(genesisTime) ? parseDate(genesisTime * 1000) : null;

  const market = marketQuery.data;
  const lastTrade = parseDate(market?.lastTradeAt);
  let priceSource: string;
  if (!market) priceSource = marketQuery.isPending ? LOADING : UNAVAILABLE;
  else if (!market.available) priceSource = 'No price source is available right now';
  else if (market.exchange) priceSource = market.pair ? `${market.exchange} · ${market.pair}` : market.exchange;
  else priceSource = 'An average across several markets';

  return (
    <div className="about-page fade-in">
      <section className="about-intro" aria-labelledby="about-title">
        <div className="page-header about-intro-text">
          <h1 id="about-title" className="page-title"><HiOutlineInformationCircle /> About DeFCoN</h1>
          <p className="about-lead">
            DeFCoN (DFCN) is a proof-of-stake blockchain with a masternode network. DefTrack lets you look up
            transactions, inspect block rewards, and follow masternode activity.
          </p>
        </div>
        <div className="cluster about-intro-actions">
          <Link to="/blocks" className="btn btn-primary"><HiOutlineCube /> Explore blocks</Link>
          <ExternalLink href={WHITEPAPER_URL} className="btn btn-secondary">
            Read the whitepaper <HiOutlineArrowTopRightOnSquare aria-hidden="true" />
          </ExternalLink>
        </div>
      </section>

      <section aria-labelledby="about-facts-title">
        <h2 id="about-facts-title" className="about-section-title">Network facts</h2>
        <dl className="about-facts">
          <div className="about-fact">
            <dt>Ticker</dt>
            <dd>{ticker}</dd>
          </div>
          <div className="about-fact">
            <dt>Target block time</dt>
            <dd>{blockTime}</dd>
          </div>
          <div className="about-fact">
            <dt>Masternode collateral</dt>
            <dd>{collateral}</dd>
          </div>
          <div className="about-fact">
            <dt>Genesis block</dt>
            <dd>
              {genesisDate ? (
                <Link to={blockPath(0)} className="about-fact-link" title={formatUtcDateTime(genesisDate)}>
                  {formatUtcDate(genesisDate)}
                </Link>
              ) : genesisQuery.isPending ? LOADING : UNAVAILABLE}
            </dd>
          </div>
        </dl>
        <p className="about-supply">Maximum supply: <strong>{maxSupply}</strong></p>
      </section>

      <div className="about-columns">
        <section className="card" aria-labelledby="about-using-title">
          <div className="card-header">
            <h2 id="about-using-title" className="card-title"><HiOutlineMagnifyingGlass /> Using DefTrack</h2>
          </div>
          <ul className="about-tasks">
            <li>
              <Link to="/txs" className="about-task-link">Find a transaction</Link>
              <p>Paste a transaction ID into the search at the top of any page, or pick one from the latest transactions.</p>
            </li>
            <li>
              <Link to="/mining" className="about-task-link">Understand block rewards</Link>
              <p>See what a block pays to a masternode and to its staker, and what one masternode earns over time.</p>
            </li>
            <li>
              <Link to="/masternodes" className="about-task-link">Check a masternode</Link>
              <p>Find a node in the masternode list to see its status, its version and where it is hosted.</p>
            </li>
          </ul>
        </section>

        <section className="card" aria-labelledby="about-data-title">
          <div className="card-header">
            <h2 id="about-data-title" className="card-title"><HiOutlineCircleStack /> Where the data comes from</h2>
          </div>
          <dl className="about-sources">
            <div className="about-source">
              <dt>Chain data</dt>
              <dd>Blocks, transactions, addresses and masternodes are read from a DeFCoN node that DefTrack runs itself.</dd>
            </div>
            <div className="about-source">
              <dt>Price</dt>
              <dd>
                <span className="about-price-source">{priceSource}</span>
                {market?.available && lastTrade && (
                  <span className="about-source-note">
                    {'Last trade: '}
                    <time dateTime={lastTrade.toISOString()}>{formatUtcDateTime(lastTrade)}</time>
                    {` (${formatAge(Math.floor(lastTrade.getTime() / 1000))})`}
                  </span>
                )}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <section aria-labelledby="about-resources-title">
        <h2 id="about-resources-title" className="about-section-title">Official resources</h2>
        <div className="about-resources">
          <div className="card">
            <h3 className="about-group-title">Software and documents</h3>
            <ul className="about-resource-list">
              <Resource title="Wallet" description="Download the latest DeFCoN Core release." href={WALLET_URL} />
              <Resource title="Whitepaper" description="What the project sets out to build." href={WHITEPAPER_URL} />
              <Resource title="GitHub" description="The source code of DeFCoN Core." href={GITHUB_URL} />
              <Resource title="API documentation" description="Read chain data from DefTrack's public API." to="/api" />
            </ul>
          </div>
          <div className="card">
            <h3 className="about-group-title">Community</h3>
            <ul className="about-resource-list">
              <Resource title="Website" description="dfcn.io" href={WEBSITE_URL} />
              <Resource title="Discord" description="The community chat." href={DISCORD_URL} />
              <Resource title="X" description="@dfcn_io" href={X_URL} />
              <Resource title="Telegram" description="DeFCoN Network, the official group." href={TELEGRAM_URL} />
              <Resource title="Telegram news" description="DeFCoN Network News." href={TELEGRAM_NEWS_URL} />
              <Resource title="Bitcointalk" description="The announcement thread." href={BITCOINTALK_URL} />
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
