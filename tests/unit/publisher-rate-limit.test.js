const {
  DignityP2P,
  InMemoryNetworkHub,
  InMemoryNetworkAdapter
} = require('../../src');
const { TokenBucket, PublisherRateLimitRegistry } = require('../../src/gossip/publisher-token-bucket');
const { fastTestSecurity } = require('../helpers/fast-security');

describe('publisher publish rate limits (v1.22.0)', () => {
  let hub;
  const security = fastTestSecurity({ appPassword: 'publisher-rate-limit' });

  beforeEach(() => {
    hub = new InMemoryNetworkHub();
  });

  test('TokenBucket refills and allows burst', () => {
    let nowMs = 1000;
    const bucket = new TokenBucket({
      capacity: 5,
      refillPerSecond: 10,
      now: () => nowMs
    });

    expect(bucket.tryConsume(5)).toBe(true);
    expect(bucket.tryConsume(1)).toBe(false);

    nowMs += 500;
    expect(bucket.tryConsume(1)).toBe(true);
    expect(bucket.snapshot().tokens).toBeCloseTo(4, 5);
    expect(bucket.tryConsume(0)).toBe(true);
  });

  test('registry disabled allows all publishers', () => {
    const registry = new PublisherRateLimitRegistry({
      ratePerSecond: 0,
      burst: 10
    });
    const result = registry.tryConsume('any-key', 'peer');
    expect(result.allowed).toBe(true);
    expect(registry.enabled).toBe(false);
  });

  test('publishers with different signing keys are isolated', () => {
    const node = new DignityP2P({
      nodeId: 'relay',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security: { ...security, publisherPublishRatePerSecond: 1, publisherPublishBurst: 1 }
    });

    node.registerPeerPublicKey('alice', {
      signingPublicKey: 'YWxpY2Utc2lnbmluZy1rZXk=',
      encryptionPublicKey: 'YWxpY2UtZW5jcnlwdGlvbg=='
    });
    node.registerPeerPublicKey('bob', {
      signingPublicKey: 'Ym9iLXNpZ25pbmcta2V5',
      encryptionPublicKey: 'Ym9iLWVuY3J5cHRpb24='
    });

    node.enforcePublisherPublishRateLimit('alice');

    expect(() => node.enforcePublisherPublishRateLimit('alice')).toThrow(
      expect.objectContaining({ code: 'PUBLISHER_RATE_LIMIT' })
    );
    expect(() => node.enforcePublisherPublishRateLimit('bob')).not.toThrow();
  });

  test('same signing key on two peer ids shares one bucket', () => {
    const node = new DignityP2P({
      nodeId: 'relay',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security: { ...security, publisherPublishRatePerSecond: 2, publisherPublishBurst: 1 }
    });

    const sharedKey = {
      signingPublicKey: 'dGVzdC1zaWduaW5nLXB1YmxpYy1rZXk=',
      encryptionPublicKey: 'dGVzdC1lbmNyeXB0aW9uLXB1YmxpYy1rZXk='
    };
    node.registerPeerPublicKey('alice-a', sharedKey);
    node.registerPeerPublicKey('alice-b', sharedKey);

    node.enforcePublisherPublishRateLimit('alice-a');
    expect(() => node.enforcePublisherPublishRateLimit('alice-b')).toThrow(
      expect.objectContaining({ code: 'PUBLISHER_RATE_LIMIT' })
    );
  });

  test('signed operation broadcasts share the publisher bucket', async () => {
    const node = new DignityP2P({
      nodeId: 'alice',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security: {
        ...security,
        publisherPublishRatePerSecond: 1,
        publisherPublishBurst: 1
      }
    });

    await node.start();
    await node.create('posts', { body: 'one' }, { id: 'p1' });
    await expect(node.create('posts', { body: 'two' }, { id: 'p2' }))
      .rejects.toMatchObject({ code: 'PUBLISHER_RATE_LIMIT' });
    await node.stop();
  });

  test('default-off behavior unchanged for publishToPeerGroup', async () => {
    const node = new DignityP2P({
      nodeId: 'alice',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security
    });

    await node.start();
    await node.joinPeerGroup('feed:default-off');
    await node.publishToPeerGroup('feed:default-off', 'timeline:test', { seq: 1 });
    await node.publishToPeerGroup('feed:default-off', 'timeline:test', { seq: 2 });
    const metrics = node.getPeerGroupStats().publisherRateLimitMetrics;
    expect(metrics.enabled).toBe(false);
    await node.stop();
  });

  test('publishToPeerGroup emits publisherratelimited and throws shaped error', async () => {
    const node = new DignityP2P({
      nodeId: 'alice',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security: {
        ...security,
        publisherPublishRatePerSecond: 1,
        publisherPublishBurst: 1
      }
    });
    const limited = [];
    node.on('publisherratelimited', (event) => limited.push(event));

    await node.start();
    await node.joinPeerGroup('feed:limited');

    await node.publishToPeerGroup('feed:limited', 'timeline:test', { seq: 1 });
    await expect(node.publishToPeerGroup('feed:limited', 'timeline:test', { seq: 2 }))
      .rejects.toMatchObject({
        code: 'PUBLISHER_RATE_LIMIT',
        publisherId: 'alice',
        publisherKey: node.getPublicKey().signingPublicKey
      });

    expect(limited).toHaveLength(1);
    expect(limited[0]).toMatchObject({
      code: 'PUBLISHER_RATE_LIMIT',
      publisherId: 'alice',
      limitedCount: 1
    });

    const metrics = node.getPeerGroupStats().publisherRateLimitMetrics;
    const key = node.getPublicKey().signingPublicKey;
    expect(metrics.limitedCountByPublisherKey[key]).toBe(1);
    expect(metrics.bucketByPublisherKey[key].capacity).toBe(1);
    await node.stop();
  });

  test('PublisherRateLimitRegistry tracks bucket snapshots', () => {
    let nowMs = 0;
    const registry = new PublisherRateLimitRegistry({
      ratePerSecond: 10,
      burst: 2,
      now: () => nowMs
    });

    const first = registry.tryConsume('pub-key', 'alice');
    expect(first.allowed).toBe(true);
    registry.tryConsume('pub-key', 'alice');
    const denied = registry.tryConsume('pub-key', 'alice');
    expect(denied.allowed).toBe(false);
    expect(denied.limitedCount).toBe(1);

    const metrics = registry.metricsSnapshot();
    expect(metrics.bucketByPublisherKey['pub-key'].tokens).toBe(0);
    expect(metrics.limitedCountByPublisherKey['pub-key']).toBe(1);
  });
});

describe('cross-group fan-in metrics (v1.22.0)', () => {
  const security = fastTestSecurity({ appPassword: 'fan-in-metrics' });

  test('counts first-seen gossip per source group and duplicate drops', async () => {
    const hub = new InMemoryNetworkHub();
    const publisher = new DignityP2P({
      nodeId: 'publisher',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security
    });
    const relay = new DignityP2P({
      nodeId: 'relay',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security
    });

    await publisher.start();
    await relay.start();
    publisher.registerPeerPublicKey('relay', relay.getPublicKey());
    relay.registerPeerPublicKey('publisher', publisher.getPublicKey());

    await publisher.joinPeerGroup('feed:a');
    await relay.joinPeerGroup('feed:a');

    const gossipId = 'gossip-shared-1';
    await publisher.publishToPeerGroup('feed:a', 'custom:test', { n: 1 }, { gossipId });
    await publisher.publishToPeerGroup('feed:a', 'custom:test', { n: 1 }, { gossipId });

    const stats = relay.getPeerGroupStats();
    expect(stats.fanInBySourceGroup['feed:a']).toBe(1);
    expect(stats.fanInDuplicateDrops).toBe(1);

    await publisher.stop();
    await relay.stop();
  });
});