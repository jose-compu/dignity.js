const crypto = require('crypto');
const {
  DignityP2P,
  InMemoryNetworkHub,
  InMemoryNetworkAdapter
} = require('../../src');
const { stableStringify } = require('../../src/security/message-security-service');
const { fastTestSecurity, fastWaitFor, fastSleep } = require('../helpers/fast-security');

function expectedHash(data) {
  const canonical = stableStringify(data || {});
  return `sha512:${crypto.createHash('sha512').update(canonical, 'utf8').digest('hex')}`;
}

function resyncSecurity(overrides = {}) {
  return fastTestSecurity({
    appPassword: 'delta-resync',
    deltaAutoResync: true,
    deltaResyncCooldownMs: 5000,
    deltaResyncMaxInFlight: 8,
    ...overrides
  });
}

describe('record:delta auto-resync (v1.24.0)', () => {
  let hub;
  let security;

  beforeEach(() => {
    hub = new InMemoryNetworkHub();
    security = resyncSecurity();
  });

  test('baseHash mismatch triggers one snapshot request within cooldown and converges', async () => {
    const alice = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const warnings = [];
    bob.on('warning', (w) => warnings.push(w));
    const requestsOnAlice = [];
    alice.on('warning', (w) => {
      if (w.type === 'delta-resync-requested') {
        requestsOnAlice.push(w);
      }
    });

    await alice.start();
    await bob.start();

    const previous = { v: 1 };
    await alice.create('items', previous, { id: 'i1' });
    await alice.pushRecordSnapshot('items', 'i1', { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('items', 'i1') !== null)).toBe(true);

    const before = alice.read('items', 'i1');
    alice.applyOperation({
      opId: 'local-i1',
      kind: 'update',
      collectionName: 'items',
      id: 'i1',
      actorId: 'alice',
      timestamp: alice.now(),
      baseVersion: before.version,
      payload: { v: 2 }
    });

    bob.getCollection('items').set('i1', {
      ...bob.read('items', 'i1'),
      data: { v: 99 },
      hash: expectedHash({ v: 99 })
    });

    await alice.pushRecordDelta('items', 'i1', previous, { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('items', 'i1')?.data?.v === 2)).toBe(true);
    expect(bob.read('items', 'i1').hash).toBe(alice.read('items', 'i1').hash);
    expect(warnings.filter((w) => w.type === 'delta-base-mismatch').length).toBeGreaterThanOrEqual(1);
    expect(warnings.filter((w) => w.type === 'delta-resync-requested').length).toBe(1);
    expect(warnings.filter((w) => w.type === 'delta-resync-completed').length).toBe(1);
    expect(bob.getPeerGroupStats().deltaResyncMetrics.requested).toBe(1);
    expect(bob.getPeerGroupStats().deltaResyncMetrics.completed).toBe(1);
    expect(alice.getPeerGroupStats().deltaResyncMetrics.answered).toBe(1);

    await alice.pushRecordDelta('items', 'i1', { v: 2 }, { connectToPeers: ['bob'] });
    await fastSleep(30);
    expect(warnings.filter((w) => w.type === 'delta-resync-requested').length).toBe(1);

    await alice.stop();
    await bob.stop();
  });

  test('missing local record requests snapshot and recovers', async () => {
    const alice = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const warnings = [];
    bob.on('warning', (w) => warnings.push(w));

    await alice.start();

    const previous = { n: 1 };
    await alice.create('items', previous, { id: 'missing' });
    const before = alice.read('items', 'missing');
    alice.applyOperation({
      opId: 'local-missing',
      kind: 'update',
      collectionName: 'items',
      id: 'missing',
      actorId: 'alice',
      timestamp: alice.now(),
      baseVersion: before.version,
      payload: { n: 2 }
    });

    await bob.start();
    await alice.pushRecordDelta('items', 'missing', previous, { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('items', 'missing') !== null)).toBe(true);
    expect(warnings.some((w) => w.type === 'delta-resync-completed')).toBe(true);

    await alice.stop();
    await bob.stop();
  });

  test('unknown record snapshot request is ignored', async () => {
    const owner = new DignityP2P({ nodeId: 'owner', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const requester = new DignityP2P({ nodeId: 'requester', networkAdapter: new InMemoryNetworkAdapter(hub), security });

    await owner.start();
    await requester.start();

    await requester.sendRecordSnapshotRequest('owner', 'items', 'ghost', null);
    await fastSleep(20);

    expect(owner.getPeerGroupStats().deltaResyncMetrics.answered).toBe(0);
    expect(requester.read('items', 'ghost')).toBeNull();

    await owner.stop();
    await requester.stop();
  });

  test('feature off keeps v1.23.0 behaviour (no auto request)', async () => {
    const offSecurity = fastTestSecurity({ appPassword: 'delta-off', deltaAutoResync: false });
    const alice = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security: offSecurity });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security: offSecurity });
    const warnings = [];
    bob.on('warning', (w) => warnings.push(w));

    await alice.start();
    await bob.start();

    const previous = { v: 1 };
    await alice.create('items', previous, { id: 'i1' });
    await alice.pushRecordSnapshot('items', 'i1', { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('items', 'i1') !== null)).toBe(true);

    const before = alice.read('items', 'i1');
    alice.applyOperation({
      opId: 'local-i1-off',
      kind: 'update',
      collectionName: 'items',
      id: 'i1',
      actorId: 'alice',
      timestamp: alice.now(),
      baseVersion: before.version,
      payload: { v: 2 }
    });

    bob.getCollection('items').set('i1', {
      ...bob.read('items', 'i1'),
      data: { v: 99 },
      hash: expectedHash({ v: 99 })
    });

    await alice.pushRecordDelta('items', 'i1', previous, { connectToPeers: ['bob'] });
    await fastSleep(40);

    expect(bob.read('items', 'i1').data.v).toBe(99);
    expect(warnings.some((w) => w.type === 'delta-resync-requested')).toBe(false);

    await alice.stop();
    await bob.stop();
  });

  test('tampered snapshot answer is rejected by hash checks', async () => {
    const owner = new DignityP2P({ nodeId: 'owner', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const warnings = [];
    bob.on('warning', (w) => warnings.push(w));

    await owner.start();
    await bob.start();

    const previous = { t: 1 };
    await owner.create('items', previous, { id: 'tamper' });
    await owner.pushRecordSnapshot('items', 'tamper', { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('items', 'tamper') !== null)).toBe(true);

    const before = owner.read('items', 'tamper');
    owner.applyOperation({
      opId: 'tamper-op',
      kind: 'update',
      collectionName: 'items',
      id: 'tamper',
      actorId: 'owner',
      timestamp: owner.now(),
      baseVersion: before.version,
      payload: { t: 2 }
    });

    bob.getCollection('items').set('tamper', {
      ...bob.read('items', 'tamper'),
      data: { t: 99 },
      hash: expectedHash({ t: 99 })
    });

    owner.handleIncomingRecordSnapshotRequest = async (payload, requesterId) => {
      const good = owner.read('items', 'tamper');
      const evil = {
        ...good,
        data: { t: 666 },
        hash: good.hash
      };
      await owner.sendDirectMessage(requesterId, 'record:snapshot', {
        collectionName: 'items',
        record: evil
      });
    };

    await owner.pushRecordDelta('items', 'tamper', previous, { connectToPeers: ['bob'] });
    await fastSleep(50);

    expect(bob.read('items', 'tamper').data.t).not.toBe(666);
    expect(warnings.some((w) => w.type === 'content-hash-mismatch')).toBe(true);

    await owner.stop();
    await bob.stop();
  });

  test('PeerGroup gossip mismatch resync targets publisher', async () => {
    const publisher = new DignityP2P({ nodeId: 'publisher', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const relay = new DignityP2P({ nodeId: 'relay', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const subscriber = new DignityP2P({ nodeId: 'subscriber', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    await publisher.start();
    await relay.start();
    await subscriber.start();
    await publisher.joinPeerGroup('feed:resync', { fanout: 2, maxActivePeers: 4 });
    await relay.joinPeerGroup('feed:resync', { bootstrapPeerIds: ['publisher'], fanout: 2, maxActivePeers: 4 });
    await subscriber.joinPeerGroup('feed:resync', { bootstrapPeerIds: ['publisher'], fanout: 2, maxActivePeers: 4 });
    await fastSleep(30);

    const previous = { x: 1 };
    await publisher.create('posts', previous, { id: 'p1' });
    await publisher.publishRecordToPeerGroup('feed:resync', 'posts', 'p1', { fanout: 2 });
    expect(await fastWaitFor(() => subscriber.read('posts', 'p1') !== null)).toBe(true);

    const before = publisher.read('posts', 'p1');
    publisher.applyOperation({
      opId: 'pg-resync',
      kind: 'update',
      collectionName: 'posts',
      id: 'p1',
      actorId: 'publisher',
      timestamp: publisher.now(),
      baseVersion: before.version,
      payload: { x: 2 }
    });

    subscriber.getCollection('posts').set('p1', {
      ...subscriber.read('posts', 'p1'),
      data: { x: 0 },
      hash: expectedHash({ x: 0 })
    });

    await publisher.publishRecordDeltaToPeerGroup('feed:resync', 'posts', 'p1', previous, { fanout: 2 });
    expect(await fastWaitFor(() => subscriber.read('posts', 'p1')?.data?.x === 2)).toBe(true);
    expect(publisher.getPeerGroupStats().deltaResyncMetrics.answered).toBeGreaterThanOrEqual(1);

    await publisher.stop();
    await relay.stop();
    await subscriber.stop();
  });

  test('responder rate limit suppresses excessive snapshot answers', async () => {
    const owner = new DignityP2P({
      nodeId: 'owner',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security: resyncSecurity({ deltaResyncAnswerRatePerSecond: 1, deltaResyncAnswerBurst: 1 })
    });
    const requester = new DignityP2P({ nodeId: 'requester', networkAdapter: new InMemoryNetworkAdapter(hub), security });

    await owner.start();
    await requester.start();
    await owner.create('items', { a: 1 }, { id: 'r1' });

    await requester.sendRecordSnapshotRequest('owner', 'items', 'r1', null);
    await requester.sendRecordSnapshotRequest('owner', 'items', 'r1', null);
    await fastSleep(20);

    expect(owner.getPeerGroupStats().deltaResyncMetrics.answered).toBe(1);
    expect(owner.getPeerGroupStats().deltaResyncMetrics.suppressedAnswerRateLimit).toBeGreaterThanOrEqual(1);

    await owner.stop();
    await requester.stop();
  });

  test('cooldown suppresses duplicate resync requests', async () => {
    const tight = resyncSecurity({ deltaResyncCooldownMs: 60_000 });
    const alice = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security: tight });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security: tight });

    await alice.start();
    await bob.start();

    const previous = { a: 1 };
    await alice.create('items', previous, { id: 'c1' });

    for (let i = 0; i < 3; i += 1) {
      bob.maybeRequestRecordSnapshotAfterDeltaMismatch('items', { id: 'c1', baseHash: 'sha512:00' }, {
        resyncTargetId: 'alice',
        via: 'test'
      });
    }

    expect(bob.getPeerGroupStats().deltaResyncMetrics.requested).toBe(1);
    expect(bob.getPeerGroupStats().deltaResyncMetrics.suppressedCooldown).toBeGreaterThanOrEqual(2);

    await alice.stop();
    await bob.stop();
  });

  test('resync request without target peer is ignored', () => {
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    bob.maybeRequestRecordSnapshotAfterDeltaMismatch('items', { id: 'x' }, {});
    expect(bob.getPeerGroupStats().deltaResyncMetrics.requested).toBe(0);
  });

  test('delta-resync-request-failed warning on send error', async () => {
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const warnings = [];
    bob.on('warning', (w) => warnings.push(w));
    await bob.start();
    bob.sendRecordSnapshotRequest = () => Promise.reject(new Error('offline'));
    bob.maybeRequestRecordSnapshotAfterDeltaMismatch('items', { id: 'x' }, { resyncTargetId: 'alice', via: 'test' });
    await fastSleep(10);
    expect(warnings.some((w) => w.type === 'delta-resync-request-failed')).toBe(true);
    await bob.stop();
  });

  test('duplicate in-flight resync for same record is deduped', async () => {
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    await bob.start();
    let releaseSend;
    bob.sendRecordSnapshotRequest = () => new Promise((resolve) => {
      releaseSend = resolve;
    });

    const delta = { id: 'dup' };
    bob.maybeRequestRecordSnapshotAfterDeltaMismatch('items', delta, { resyncTargetId: 'alice', via: 'test' });
    bob.maybeRequestRecordSnapshotAfterDeltaMismatch('items', delta, { resyncTargetId: 'alice', via: 'test' });

    expect(bob.getPeerGroupStats().deltaResyncMetrics.requested).toBe(1);
    expect(bob.getPeerGroupStats().deltaResyncMetrics.suppressedCooldown).toBeGreaterThanOrEqual(1);
    releaseSend();
    await bob.stop();
  });

  test('max in flight suppresses additional resync requests', async () => {
    const bob = new DignityP2P({
      nodeId: 'bob',
      networkAdapter: new InMemoryNetworkAdapter(hub),
      security: resyncSecurity({ deltaResyncMaxInFlight: 1 })
    });
    await bob.start();
    bob.deltaResyncInFlight.add(bob.deltaResyncTrackingKey('alice', 'items', 'held'));

    bob.maybeRequestRecordSnapshotAfterDeltaMismatch('items', { id: 'new' }, {
      resyncTargetId: 'alice',
      via: 'test'
    });

    expect(bob.getPeerGroupStats().deltaResyncMetrics.suppressedInFlight).toBeGreaterThanOrEqual(1);
    await bob.stop();
  });
});

describe('record:deltas batching (v1.24.0)', () => {
  let hub;
  let security;

  beforeEach(() => {
    hub = new InMemoryNetworkHub();
    security = fastTestSecurity({ appPassword: 'delta-batch' });
  });

  test('pushRecordDeltas applies good entries and rejects bad without blocking others', async () => {
    const alice = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const warnings = [];
    bob.on('warning', (w) => warnings.push(w));

    await alice.start();
    await bob.start();

    await alice.create('items', { a: 1 }, { id: 'good' });
    await alice.create('items', { b: 1 }, { id: 'stale' });
    await alice.pushRecordSnapshot('items', 'good', { connectToPeers: ['bob'] });
    await alice.pushRecordSnapshot('items', 'stale', { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('items', 'good') !== null)).toBe(true);

    const goodBefore = alice.read('items', 'good');
    alice.applyOperation({
      opId: 'u-good',
      kind: 'update',
      collectionName: 'items',
      id: 'good',
      actorId: 'alice',
      timestamp: alice.now(),
      baseVersion: goodBefore.version,
      payload: { a: 2 }
    });

    const staleBefore = alice.read('items', 'stale');
    alice.applyOperation({
      opId: 'u-stale',
      kind: 'update',
      collectionName: 'items',
      id: 'stale',
      actorId: 'alice',
      timestamp: alice.now(),
      baseVersion: staleBefore.version,
      payload: { b: 2 }
    });

    bob.getCollection('items').set('stale', {
      ...bob.read('items', 'stale'),
      data: { b: 99 },
      hash: expectedHash({ b: 99 })
    });

    await alice.pushRecordDeltas('items', [
      { id: 'good', previousDataOrHash: { a: 1 } },
      { id: 'stale', previousDataOrHash: { b: 1 } }
    ], { connectToPeers: ['bob'] });
    await fastSleep(30);

    expect(bob.read('items', 'good').data.a).toBe(2);
    expect(bob.read('items', 'stale').data.b).toBe(99);
    expect(warnings.some((w) => w.type === 'delta-base-mismatch' && w.id === 'stale')).toBe(true);

    await alice.stop();
    await bob.stop();
  });

  test('PeerGroup gossip delivers record:deltas batch', async () => {
    const publisher = new DignityP2P({ nodeId: 'publisher', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const subscriber = new DignityP2P({ nodeId: 'subscriber', networkAdapter: new InMemoryNetworkAdapter(hub), security });

    await publisher.start();
    await subscriber.start();
    await publisher.joinPeerGroup('feed:batch', { fanout: 1, maxActivePeers: 2 });
    await subscriber.joinPeerGroup('feed:batch', { bootstrapPeerIds: ['publisher'], fanout: 1, maxActivePeers: 2 });
    await fastSleep(20);

    const prevA = { n: 1 };
    const prevB = { n: 10 };
    await publisher.create('rows', prevA, { id: 'a' });
    await publisher.create('rows', prevB, { id: 'b' });
    await publisher.publishRecordToPeerGroup('feed:batch', 'rows', 'a', { fanout: 1 });
    await publisher.publishRecordToPeerGroup('feed:batch', 'rows', 'b', { fanout: 1 });
    expect(await fastWaitFor(() => subscriber.read('rows', 'a') !== null)).toBe(true);

    for (const id of ['a', 'b']) {
      const rec = publisher.read('rows', id);
      publisher.applyOperation({
        opId: `u-${id}`,
        kind: 'update',
        collectionName: 'rows',
        id,
        actorId: 'publisher',
        timestamp: publisher.now(),
        baseVersion: rec.version,
        payload: { n: rec.data.n + 1 }
      });
    }

    await publisher.publishRecordDeltasToPeerGroup('feed:batch', 'rows', [
      { id: 'a', previousDataOrHash: prevA },
      { id: 'b', previousDataOrHash: prevB }
    ], { fanout: 1 });
    await fastSleep(40);

    expect(subscriber.read('rows', 'a').data.n).toBe(2);
    expect(subscriber.read('rows', 'b').data.n).toBe(11);

    await publisher.stop();
    await subscriber.stop();
  });

  test('pushRecordDeltas validates entries', async () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    await node.start();
    await expect(node.pushRecordDeltas('items', [])).rejects.toThrow('non-empty');
    await expect(node.pushRecordDeltas('items', [{}])).rejects.toThrow('requires id');
    await node.stop();
  });

  test('pushRecordDeltas shares single publisher rate limit charge', async () => {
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
    for (const row of [{ id: 'i1', payload: { a: 1 } }, { id: 'i2', payload: { b: 1 } }]) {
      node.applyOperation({
        opId: `create-${row.id}`,
        kind: 'create',
        collectionName: 'items',
        id: row.id,
        actorId: 'alice',
        ownerId: 'alice',
        collaboratorIds: [],
        timestamp: node.now(),
        payload: row.payload
      });
    }
    const one = node.read('items', 'i1');
    const two = node.read('items', 'i2');
    node.applyOperation({
      opId: 'u1', kind: 'update', collectionName: 'items', id: 'i1', actorId: 'alice',
      timestamp: node.now(), baseVersion: one.version, payload: { a: 2 }
    });
    node.applyOperation({
      opId: 'u2', kind: 'update', collectionName: 'items', id: 'i2', actorId: 'alice',
      timestamp: node.now(), baseVersion: two.version, payload: { b: 2 }
    });

    await node.pushRecordDeltas('items', [
      { id: 'i1', previousDataOrHash: { a: 1 } },
      { id: 'i2', previousDataOrHash: { b: 1 } }
    ]);
    await expect(node.pushRecordDeltas('items', [
      { id: 'i1', previousDataOrHash: { a: 2 } }
    ])).rejects.toMatchObject({ code: 'PUBLISHER_RATE_LIMIT' });

    await node.stop();
  });
});