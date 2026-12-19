import { ConfigurationError, loadConfig } from '../src/config';

// A made-up database login, kept apart from the addresses so that none here looks like a real one.
const login = (password: string) => `user:${password}`;

describe('server configuration', () => {
  it('returns typed development defaults from an empty environment', () => {
    const parsed = loadConfig({});

    expect(parsed.nodeEnv).toBe('development');
    expect(parsed.port).toBe(3001);
    expect(parsed.rpc.port).toBe(8193);
    expect(parsed.nodeInventory.requestTimeoutMs).toBe(6000);
    expect(parsed.nodeInventory.failureBackoffMs).toBe(30000);
    // Core v23.1.1 activates the v23.1 rules at block 191 232: a v23.0.0 node stops following the
    // chain there, and a v23.1.0 node already did at the earlier height 187 200.
    expect(parsed.nodeInventory.minimumRecommendedVersion).toBe('23.1.1');
    expect(parsed.migration.extraHotWalletAddresses).toEqual([]);
    expect(parsed.publicSiteUrl).toBe('https://deftrack.xyz');
  });

  it('keeps a minimum node version that the environment sets', () => {
    expect(loadConfig({ NODE_INVENTORY_MIN_VERSION: ' 23.2.0 ' }).nodeInventory.minimumRecommendedVersion).toBe('23.2.0');
  });

  it('leaves the external node feeds disabled unless their URLs are configured', () => {
    const disabled = loadConfig({});
    expect(disabled.nodeInventory.dnsSeederApiUrl).toBe('');
    expect(disabled.nodeInventory.preReleaseNodesApiUrl).toBe('');
    expect(disabled.nodeInventory.preReleaseNodesApiKey).toBe('');

    const blank = loadConfig({ DNS_SEEDER_API_URL: '  ', PRE_RELEASE_NODES_API_URL: '' });
    expect(blank.nodeInventory.dnsSeederApiUrl).toBe('');
    expect(blank.nodeInventory.preReleaseNodesApiUrl).toBe('');

    const configured = loadConfig({
      DNS_SEEDER_API_URL: 'https://seeder.example.com/nodes/',
      PRE_RELEASE_NODES_API_URL: ' https://seeder.example.com/fullnodes ',
      PRE_RELEASE_NODES_API_KEY: ' feed-key ',
    });
    expect(configured.nodeInventory.dnsSeederApiUrl).toBe('https://seeder.example.com/nodes');
    expect(configured.nodeInventory.preReleaseNodesApiUrl).toBe('https://seeder.example.com/fullnodes');
    expect(configured.nodeInventory.preReleaseNodesApiKey).toBe('feed-key');

    expect(() => loadConfig({ PRE_RELEASE_NODES_API_URL: 'ftp://seeder.example.com/fullnodes' })).toThrow(
      /PRE_RELEASE_NODES_API_URL must use one of: http:, https:/
    );
  });

  it("reads the exchange's v2 address for the price history, with the public API as the default", () => {
    expect(loadConfig({}).market.qutradeApiV2BaseUrl).toBe('https://qutrade.io/api/v2');
    expect(loadConfig({ QUTRADE_API_V2_BASE_URL: ' https://exchange.example/api/v2/ ' }).market.qutradeApiV2BaseUrl).toBe(
      'https://exchange.example/api/v2'
    );
    expect(() => loadConfig({ QUTRADE_API_V2_BASE_URL: 'not-a-url' })).toThrow(
      /QUTRADE_API_V2_BASE_URL must be a valid absolute URL/
    );
    expect(() => loadConfig({ QUTRADE_API_V2_BASE_URL: 'ftp://exchange.example/api/v2' })).toThrow(
      /QUTRADE_API_V2_BASE_URL must use one of: http:, https:/
    );
  });

  it('leaves the Telegram host commands disabled unless configured', () => {
    const disabled = loadConfig({});
    expect(disabled.telegram.reindexCommand).toBe('');
    expect(disabled.telegram.daemonStatusCommand).toBe('');

    const configured = loadConfig({
      TELEGRAM_REINDEX_COMMAND: ' /usr/local/bin/reindex-daemon ',
      TELEGRAM_DAEMON_STATUS_COMMAND: '/usr/local/bin/daemon-status',
    });
    expect(configured.telegram.reindexCommand).toBe('/usr/local/bin/reindex-daemon');
    expect(configured.telegram.daemonStatusCommand).toBe('/usr/local/bin/daemon-status');
  });

  it('normalizes lists, booleans, numbers, URLs, and secrets once', () => {
    const token = 'a'.repeat(32);
    const parsed = loadConfig({
      NODE_ENV: 'test',
      PORT: '4100',
      ALLOW_DB_WIPE: 'yes',
      CORS_ORIGINS: 'https://one.example, https://two.example ',
      VITE_PUBLIC_SITE_URL: 'https://example.test/',
      MIGRATION_HOT_WALLET_ADDRESSES: 'D1, D2, D1',
      NETWORK_NOISE_MONITOR_ENABLED: 'true',
      NETWORK_NOISE_INGEST_TOKENS: `node-a=${token}`,
      TELEGRAM_BOT_TOKEN: 'bot-token',
      TELEGRAM_ADMIN_ID: '42',
    });

    expect(parsed.port).toBe(4100);
    expect(parsed.sync.allowDbWipe).toBe(true);
    expect(parsed.cors.origins).toEqual(['https://one.example', 'https://two.example']);
    expect(parsed.publicSiteUrl).toBe('https://example.test');
    expect(parsed.migration.extraHotWalletAddresses).toEqual(['D1', 'D2', 'D1']);
    expect(parsed.networkNoise.ingestTokens).toEqual({ 'node-a': token });
    expect(parsed.telegram.adminId).toBe(42);
  });

  it('rejects malformed values instead of silently using defaults', () => {
    expect(() =>
      loadConfig({
        PORT: 'not-a-number',
        SYNC_INTERVAL_MS: '99',
        IP_API_ENABLED: 'sometimes',
        DNS_SEEDER_API_URL: 'not-a-url',
      })
    ).toThrowError(ConfigurationError);

    try {
      loadConfig({ PORT: 'not-a-number', DNS_SEEDER_API_URL: 'not-a-url' });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as ConfigurationError).issues).toEqual(
        expect.arrayContaining([
          'PORT must be an integer.',
          'DNS_SEEDER_API_URL must be a valid absolute URL.',
        ])
      );
    }
  });

  it('refuses a mongodb+srv:// address, which the installed driver does not resolve safely', () => {
    for (const uri of [`mongodb+srv://${login('secret')}@cluster.example.com/explorer`, 'MongoDB+SRV://cluster.example.com/explorer']) {
      expect(() => loadConfig({ MONGODB_URI: uri })).toThrow(/MONGODB_URI must use mongodb:\/\/\..*mongodb\+srv:\/\/ is refused/);
    }
    expect(() => loadConfig({ MONGODB_URI: 'http://127.0.0.1:27017/explorer' })).toThrow(/MONGODB_URI must use mongodb:\/\/\./);
  });

  it('refuses the timeoutMS option in the MongoDB address, however it is written', () => {
    for (const query of ['timeoutMS=5000', 'authSource=admin&timeoutms=5000', 'TIMEOUTMS=0&authSource=admin', 'timeout%4DS=5000']) {
      expect(() => loadConfig({ MONGODB_URI: `mongodb://127.0.0.1:27017/explorer?${query}` }), query).toThrow(
        /MONGODB_URI must not set timeoutMS/
      );
    }
  });

  it('names the problem with the MongoDB address without repeating its password', () => {
    for (const uri of [`mongodb+srv://${login('secret')}@cluster.example.com/explorer`, `mongodb://${login('secret')}@127.0.0.1/explorer?timeoutMS=1`]) {
      let message = '';
      try {
        loadConfig({ MONGODB_URI: uri });
      } catch (error) {
        message = String(error);
      }
      expect(message).toContain('MONGODB_URI');
      expect(message).not.toContain('secret');
    }
  });

  it('accepts ordinary MongoDB addresses, with a password, several hosts or the other timeouts', () => {
    for (const uri of [
      'mongodb://127.0.0.1:27017/defcon_explorer',
      `mongodb://${login('timeoutMS')}@127.0.0.1:27017/defcon_explorer?authSource=defcon_explorer`,
      'mongodb://one.example:27017,two.example:27017/explorer?replicaSet=rs0&tls=true',
      'mongodb://127.0.0.1/explorer?connectTimeoutMS=1&socketTimeoutMS=2&serverSelectionTimeoutMS=3&waitQueueTimeoutMS=4&wtimeoutMS=5',
    ]) {
      expect(loadConfig({ MONGODB_URI: ` ${uri} ` }).mongodb.uri).toBe(uri);
    }
  });

  it('fails fast when production RPC credentials are missing', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(
      /RPC_PASS is required in production/
    );
    expect(() => loadConfig({ NODE_ENV: 'production', RPC_PASS: 'rpc-secret' })).not.toThrow();
  });

  it('requires the monitored test node API key in production only when its feed is enabled', () => {
    const feedUrl = 'https://seeder.example.com/fullnodes';

    expect(() =>
      loadConfig({ NODE_ENV: 'production', RPC_PASS: 'rpc-secret', PRE_RELEASE_NODES_API_URL: feedUrl })
    ).toThrow(/PRE_RELEASE_NODES_API_KEY is required in production when PRE_RELEASE_NODES_API_URL is set/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        RPC_PASS: 'rpc-secret',
        PRE_RELEASE_NODES_API_URL: feedUrl,
        PRE_RELEASE_NODES_API_KEY: 'monitor-secret',
      })
    ).not.toThrow();
    // Outside production the key stays optional even when the feed is enabled.
    expect(() => loadConfig({ PRE_RELEASE_NODES_API_URL: feedUrl })).not.toThrow();
  });

  it('requires paired integration credentials', () => {
    expect(() => loadConfig({ IP_API_HTTPS: 'true' })).toThrow(
      /IP_API_KEY is required when IP_API_HTTPS is enabled/
    );
    expect(() => loadConfig({ TELEGRAM_BOT_TOKEN: 'token' })).toThrow(
      /TELEGRAM_BOT_TOKEN and TELEGRAM_ADMIN_ID must be configured together/
    );
  });

  it('rejects an enabled noise monitor without valid ingest tokens', () => {
    expect(() =>
      loadConfig({
        NETWORK_NOISE_MONITOR_ENABLED: 'true',
        NETWORK_NOISE_INGEST_TOKENS: 'node-a=short',
      })
    ).toThrow(/NETWORK_NOISE_INGEST_TOKENS/);
  });

  it('rejects weak configured admin credentials', () => {
    expect(() => loadConfig({ ADMIN_API_KEY: 'short' })).toThrow(
      /ADMIN_API_KEY must contain at least 32 characters/
    );
  });

  it('retains structured PoSe observations independently of legacy noise', () => {
    expect(loadConfig({}).networkNoise.poseObservationTtlDays).toBe(365);
    const parsed = loadConfig({ POSE_OBSERVATION_TTL_DAYS: '730', NETWORK_NOISE_OBSERVATION_TTL_DAYS: '7' });
    expect(parsed.networkNoise.poseObservationTtlDays).toBe(730);
    expect(parsed.networkNoise.observationTtlDays).toBe(7);
    expect(() => loadConfig({ POSE_OBSERVATION_TTL_DAYS: '0' })).toThrow(/POSE_OBSERVATION_TTL_DAYS/);
    expect(() => loadConfig({ POSE_OBSERVATION_TTL_DAYS: '1826' })).toThrow(/POSE_OBSERVATION_TTL_DAYS/);
  });

  it('bounds batch receipt retention', () => {
    expect(loadConfig({}).networkNoise.receiptRetentionDays).toBe(30);
    expect(loadConfig({ NETWORK_NOISE_RECEIPT_RETENTION_DAYS: '90' }).networkNoise.receiptRetentionDays).toBe(90);
    expect(() => loadConfig({ NETWORK_NOISE_RECEIPT_RETENTION_DAYS: '0' })).toThrow(/NETWORK_NOISE_RECEIPT_RETENTION_DAYS/);
    expect(() => loadConfig({ NETWORK_NOISE_RECEIPT_RETENTION_DAYS: '1826' })).toThrow(/NETWORK_NOISE_RECEIPT_RETENTION_DAYS/);
  });

  it('leaves canonical collection opt-in and bounds its RPC and reorg budgets', () => {
    expect(loadConfig({}).poseChain).toEqual({ enabled: false, startHeight: 144888, blocksPerRun: 50,
      confirmations: 3, intervalMs: 30000, reorgMaxDepth: 128, membershipRetryBlocks: 5,
      attributionEnabled: false, attributionBlocksPerRun: 5 });
    expect(loadConfig({ POSE_CHAIN_COLLECTOR_ENABLED: 'true', POSE_CHAIN_MEMBERSHIP_RETRY_BLOCKS: '0' }).poseChain)
      .toMatchObject({ enabled: true, membershipRetryBlocks: 0 });
    for (const [key, value] of Object.entries({ POSE_CHAIN_START_HEIGHT: '0', POSE_CHAIN_BLOCKS_PER_RUN: '201',
      POSE_CHAIN_CONFIRMATIONS: '0', POSE_CHAIN_POLL_INTERVAL_MS: '9999', POSE_CHAIN_REORG_MAX_DEPTH: '0',
      POSE_CHAIN_MEMBERSHIP_RETRY_BLOCKS: '21', POSE_CHAIN_ATTRIBUTION_BLOCKS_PER_RUN: '0' })) {
      expect(() => loadConfig({ [key]: value })).toThrow(key);
    }
  });
});
