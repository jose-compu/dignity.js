const crypto = require('crypto');
const {
  DignityP2P,
  InMemoryNetworkHub,
  InMemoryNetworkAdapter,
  computeRecordDelta,
  applyRecordDelta
} = require('../../src');
const { stableStringify } = require('../../src/security/message-security-service');
const { fastTestSecurity, fastWaitFor, fastSleep } = require('../helpers/fast-security');

function expectedHash(data) {
  const canonical = stableStringify(data || {});
  return `sha512:${crypto.createHash('sha512').update(canonical, 'utf8').digest('hex')}`;
}

describe('record delta helpers', () => {
  test('computeRecordDelta and applyRecordDelta round-trip', () => {
    const previous = { a: 1, b: 2, drop: true };
    const next = { a: 1, b: 3, added: 'x' };
    const delta = computeRecordDelta(previous, next);
    expect(delta.baseHash).toBe(expectedHash(previous));
    expect(delta.hash).toBe(expectedHash(next));
    expect(delta.patch).toEqual({ b: 3, added: 'x' });
    expect(delta.unset).toEqual(['drop']);
    expect(applyRecordDelta(previous, delta)).toEqual(next);
  });

  test('computeRecordDelta captures unset top-level fields', () => {
    const delta = computeRecordDelta({ keep: 1, drop: 2 }, { keep: 1 });
    expect(delta.unset).toEqual(['drop']);
    expect(applyRecordDelta({ keep: 1, drop: 2 }, delta)).toEqual({ keep: 1 });
  });

  test('no-op delta keeps hashes equal', () => {
    const data = { x: 1 };
    const delta = computeRecordDelta(data, { ...data });
    expect(delta.patch).toEqual({});
    expect(delta.unset).toBeUndefined();
    expect(delta.baseHash).toBe(delta.hash);
  });
});

describe('record:delta feeds (v1.23.0)', () => {
  let hub;
  let security;

  beforeEach(() => {
    hub = new InMemoryNetworkHub();
    security = fastTestSecurity({ appPassword: 'record-delta' });
  });

  test('direct broadcast applies delta when baseHash matches', async () => {
    const alice = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const changes = [];
    bob.on('change', (event) => changes.push(event));

    await alice.start();
    await bob.start();

    const previousData = { score: 0, name: 'game' };
    await alice.create('games', previousData, { id: 'g1' });
    await alice.pushRecordSnapshot('games', 'g1', { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('games', 'g1') !== null)).toBe(true);

    const before = alice.read('games', 'g1');
    alice.applyOperation({
      opId: 'local-update-1',
      kind: 'update',
      collectionName: 'games',
      id: 'g1',
      actorId: 'alice',
      timestamp: alice.now(),
      baseVersion: before.version,
      payload: { score: 1 }
    });

    await alice.pushRecordDelta('games', 'g1', previousData, { connectToPeers: ['bob'] });

    expect(await fastWaitFor(() => bob.read('games', 'g1')?.data?.score === 1)).toBe(true);
    expect(bob.read('games', 'g1').hash).toBe(alice.read('games', 'g1').hash);
    expect(changes.some((e) => e.kind === 'delta')).toBe(true);

    await alice.stop();
    await bob.stop();
  });

  test('PeerGroup gossip delivers record:delta', async () => {
    const publisher = new DignityP2P({ nodeId: 'publisher', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const subscriber = new DignityP2P({ nodeId: 'subscriber', networkAdapter: new InMemoryNetworkAdapter(hub), security });

    await publisher.start();
    await subscriber.start();
    await publisher.joinPeerGroup('feed:delta', { fanout: 1, maxActivePeers: 2 });
    await subscriber.joinPeerGroup('feed:delta', { bootstrapPeerIds: ['publisher'], fanout: 1, maxActivePeers: 2 });
    await fastSleep(20);

    const previousData = { text: 'hello' };
    await publisher.create('posts', previousData, { id: 'p1' });
    await publisher.publishRecordToPeerGroup('feed:delta', 'posts', 'p1', { fanout: 1 });
    expect(await fastWaitFor(() => subscriber.read('posts', 'p1') !== null)).toBe(true);

    const before = publisher.read('posts', 'p1');
    publisher.applyOperation({
      opId: 'local-update-p1',
      kind: 'update',
      collectionName: 'posts',
      id: 'p1',
      actorId: 'publisher',
      timestamp: publisher.now(),
      baseVersion: before.version,
      payload: { text: 'world' }
    });
    await publisher.publishRecordDeltaToPeerGroup('feed:delta', 'posts', 'p1', previousData, { fanout: 1 });
    await fastSleep(40);

    expect(subscriber.read('posts', 'p1').data.text).toBe('world');
    expect(subscriber.read('posts', 'p1').hash).toBe(publisher.read('posts', 'p1').hash);

    await publisher.stop();
    await subscriber.stop();
  });

  test('baseHash mismatch rejects without mutating local state', async () => {
    const alice = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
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
    const bobBefore = { ...bob.read('items', 'i1').data };

    await alice.pushRecordDelta('items', 'i1', previous, { connectToPeers: ['bob'] });
    await fastSleep(30);

    expect(bob.read('items', 'i1').data).toEqual(bobBefore);
    expect(warnings.some((e) => e.type === 'delta-base-mismatch')).toBe(true);

    await alice.stop();
    await bob.stop();
  });

  test('missing local record emits delta-base-mismatch', async () => {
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
    await fastSleep(30);

    expect(bob.read('items', 'missing')).toBeNull();
    expect(warnings.some((e) => e.type === 'delta-base-mismatch')).toBe(true);

    await alice.stop();
    await bob.stop();
  });

  test('tampered delta hash rejects with content-hash-mismatch', async () => {
    const publisher = new DignityP2P({ nodeId: 'publisher', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const subscriber = new DignityP2P({ nodeId: 'subscriber', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const warnings = [];
    subscriber.on('warning', (w) => warnings.push(w));

    await publisher.start();
    await subscriber.start();
    await publisher.joinPeerGroup('feed:tamper', { fanout: 1, maxActivePeers: 2 });
    await subscriber.joinPeerGroup('feed:tamper', { bootstrapPeerIds: ['publisher'], fanout: 1, maxActivePeers: 2 });
    await fastSleep(20);

    const previous = { text: 'ok' };
    await publisher.create('posts', previous, { id: 'p1' });
    await publisher.publishRecordToPeerGroup('feed:tamper', 'posts', 'p1', { fanout: 1 });
    expect(await fastWaitFor(() => subscriber.read('posts', 'p1') !== null)).toBe(true);

    const current = publisher.read('posts', 'p1');
    publisher.applyOperation({
      opId: 'local-p1-tamper',
      kind: 'update',
      collectionName: 'posts',
      id: 'p1',
      actorId: 'publisher',
      timestamp: publisher.now(),
      baseVersion: current.version,
      payload: { text: 'updated' }
    });
    const goodDelta = publisher.buildRecordDeltaPayload(
      publisher.getCollection('posts').get('p1'),
      previous,
      { collectionName: 'posts' }
    );
    const tampered = {
      ...goodDelta,
      patch: { text: 'evil' },
      hash: goodDelta.hash
    };

    await publisher.publishToPeerGroup('feed:tamper', 'record:delta', {
      collectionName: 'posts',
      delta: tampered
    }, { fanout: 1 });
    await fastSleep(30);

    expect(subscriber.read('posts', 'p1').data.text).toBe('ok');
    expect(warnings.some((e) => e.type === 'content-hash-mismatch')).toBe(true);

    await publisher.stop();
    await subscriber.stop();
  });

  test('applyIncomingRecordDelta ignores invalid payloads', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    expect(node.applyIncomingRecordDelta('items', null)).toBe(false);
    expect(node.applyIncomingRecordDelta('items', { patch: {} })).toBe(false);
  });

  test('publishRecordDeltaToPeerGroup throws for missing records', async () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    await node.start();
    await node.joinPeerGroup('feed:delta-miss');
    await expect(
      node.publishRecordDeltaToPeerGroup('feed:delta-miss', 'items', 'missing', {})
    ).rejects.toThrow('does not exist');
    await node.stop();
  });

  test('pushRecordDelta throws for missing records', async () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    await node.start();
    await expect(node.pushRecordDelta('items', 'missing', {})).rejects.toThrow('does not exist');
    await node.stop();
  });

  test('stale delta version does not apply', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const data = { n: 2 };
    node.applyOperation({
      opId: 'c-stale',
      kind: 'create',
      collectionName: 'items',
      id: 's1',
      actorId: 'alice',
      ownerId: 'alice',
      collaboratorIds: [],
      timestamp: 1,
      payload: data
    });
    const current = node.read('items', 's1');
    const applied = node.applyIncomingRecordDelta('items', {
      id: 's1',
      baseHash: current.hash,
      hash: current.hash,
      patch: {},
      ownerId: 'alice',
      version: current.version,
      createdAt: 1,
      updatedAt: 1
    }, { rejectOnHashMismatch: true });
    expect(applied).toBe(false);
  });

  test('buildRecordDeltaPayload rejects deleted records', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    expect(() => node.buildRecordDeltaPayload({ id: 'z', deletedAt: 1 }, {}))
      .toThrow('missing or deleted');
  });

  test('buildRecordDeltaPayload rejects invalid previousDataOrHash types', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    node.applyOperation({
      opId: 'c-type',
      kind: 'create',
      collectionName: 'items',
      id: 't1',
      actorId: 'alice',
      ownerId: 'alice',
      collaboratorIds: [],
      timestamp: 1,
      payload: { a: 1 }
    });
    const raw = node.getCollection('items').get('t1');
    expect(() => node.buildRecordDeltaPayload(raw, 99)).toThrow('previous record data or a baseHash');
  });

  test('buildRecordDeltaPayload rejects object previous when stored hash is stale', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const previous = { a: 1 };
    node.applyOperation({
      opId: 'c-stale-hash',
      kind: 'create',
      collectionName: 'items',
      id: 'sh1',
      actorId: 'alice',
      ownerId: 'alice',
      collaboratorIds: [],
      timestamp: 1,
      payload: previous
    });
    const raw = node.getCollection('items').get('sh1');
    raw.hash = 'sha512:00';
    expect(() => node.buildRecordDeltaPayload(raw, previous, { collectionName: 'items' }))
      .toThrow('Computed delta hash does not match current record');
  });

  test('buildRecordDeltaPayload validates patch against current record', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const previous = { a: 1 };
    node.applyOperation({
      opId: 'c-patch',
      kind: 'create',
      collectionName: 'items',
      id: 'p2',
      actorId: 'alice',
      ownerId: 'alice',
      collaboratorIds: [],
      timestamp: 1,
      payload: previous
    });
    const raw = node.getCollection('items').get('p2');
    expect(() => node.buildRecordDeltaPayload(raw, expectedHash(previous), {
      collectionName: 'items',
      previousData: previous,
      patch: { a: 999 }
    })).toThrow('patch/unset do not match current record hash');
  });

  test('buildRecordDeltaPayload validates string baseHash against previousData', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    node.applyOperation({
      opId: 'c-bad',
      kind: 'create',
      collectionName: 'items',
      id: 'b1',
      actorId: 'alice',
      ownerId: 'alice',
      collaboratorIds: [],
      timestamp: 1,
      payload: { a: 1 }
    });
    const raw = node.getCollection('items').get('b1');
    expect(() => node.buildRecordDeltaPayload(raw, 'sha512:deadbeef', {
      collectionName: 'items',
      previousData: { a: 1 },
      patch: { a: 2 }
    })).toThrow('previousData does not match baseHash');
  });

  test('delta payload embeds verification metadata', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    node.registerVerification('items', { code: 'return true', version: '2.0.0' });
    node.applyOperation({
      opId: 'c-ver',
      kind: 'create',
      collectionName: 'items',
      id: 'v1',
      actorId: 'alice',
      ownerId: 'alice',
      collaboratorIds: [],
      timestamp: 1,
      payload: { a: 1 }
    });
    const raw = node.getCollection('items').get('v1');
    const delta = node.buildRecordDeltaPayload(raw, { a: 1 }, { collectionName: 'items' });
    expect(delta.verificationHash).toMatch(/^sha512:[0-9a-f]{128}$/);
    expect(delta.verificationVersion).toBe('2.0.0');
  });

  test('direct broadcast applies unset fields', async () => {
    const alice = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const bob = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    await alice.start();
    await bob.start();

    const previousData = { score: 1, note: 'old' };
    await alice.create('games', previousData, { id: 'g2' });
    await alice.pushRecordSnapshot('games', 'g2', { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('games', 'g2') !== null)).toBe(true);

    const before = alice.read('games', 'g2');
    alice.applyOperation({
      opId: 'unset-op',
      kind: 'update',
      collectionName: 'games',
      id: 'g2',
      actorId: 'alice',
      timestamp: alice.now(),
      baseVersion: before.version,
      payload: { score: 2, note: undefined }
    });
  // applyOperation may not delete keys — set data directly then fix hash
    const collection = alice.getCollection('games');
    const raw = collection.get('g2');
    const nextData = { score: 2 };
    collection.set('g2', {
      ...raw,
      data: nextData,
      hash: expectedHash(nextData),
      version: raw.version + 1,
      updatedAt: alice.now()
    });

    await alice.pushRecordDelta('games', 'g2', previousData, { connectToPeers: ['bob'] });
    expect(await fastWaitFor(() => bob.read('games', 'g2')?.data?.note === undefined)).toBe(true);
    expect(bob.read('games', 'g2').data).toEqual({ score: 2 });

    await alice.stop();
    await bob.stop();
  });

  test('rejects delta when local record is deleted', () => {
    const node = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const warnings = [];
    node.on('warning', (w) => warnings.push(w));
    node.applyOperation({
      opId: 'cdel',
      kind: 'create',
      collectionName: 'items',
      id: 'd1',
      actorId: 'bob',
      ownerId: 'bob',
      collaboratorIds: [],
      timestamp: 1,
      payload: { x: 1 }
    });
    const current = node.read('items', 'd1');
    node.getCollection('items').set('d1', {
      ...current,
      deletedAt: node.now(),
      data: {}
    });
    const applied = node.applyIncomingRecordDelta('items', {
      id: 'd1',
      baseHash: current.hash,
      hash: expectedHash({ x: 2 }),
      patch: { x: 2 },
      ownerId: 'bob',
      version: 99,
      createdAt: 1,
      updatedAt: 2
    }, { rejectOnHashMismatch: true });
    expect(applied).toBe(false);
    expect(warnings.some((e) => e.type === 'delta-base-mismatch')).toBe(true);
  });

  test('buildRecordDeltaPayload accepts explicit baseHash string', () => {
    const node = new DignityP2P({ nodeId: 'alice', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const previous = { a: 1 };
    node.applyOperation({
      opId: 'c2',
      kind: 'create',
      collectionName: 'items',
      id: 'x1',
      actorId: 'alice',
      ownerId: 'alice',
      collaboratorIds: [],
      timestamp: 1,
      payload: previous
    });
    const before = node.read('items', 'x1');
    node.applyOperation({
      opId: 'u2',
      kind: 'update',
      collectionName: 'items',
      id: 'x1',
      actorId: 'alice',
      timestamp: 2,
      baseVersion: before.version,
      payload: { a: 2, b: 3 }
    });
    const raw = node.getCollection('items').get('x1');
    const baseHash = expectedHash(previous);
    const delta = node.buildRecordDeltaPayload(raw, baseHash, {
      collectionName: 'items',
      previousData: previous,
      patch: { a: 2, b: 3 }
    });
    expect(delta.hash).toBe(node.read('items', 'x1').hash);
  });

  test('applyIncomingRecordDelta rejects ownership mismatch on peer-group path', () => {
    const node = new DignityP2P({ nodeId: 'bob', networkAdapter: new InMemoryNetworkAdapter(hub), security });
    const warnings = [];
    node.on('warning', (w) => warnings.push(w));
    const data = { v: 1 };
    node.applyOperation({
      opId: 'c3',
      kind: 'create',
      collectionName: 'items',
      id: 'own',
      actorId: 'bob',
      ownerId: 'bob',
      collaboratorIds: [],
      timestamp: 1,
      payload: data
    });
    const raw = node.getCollection('items').get('own');
    const delta = {
      id: 'own',
      baseHash: raw.hash,
      hash: expectedHash({ v: 2 }),
      patch: { v: 2 },
      ownerId: 'attacker',
      version: 2,
      createdAt: 1,
      updatedAt: 2
    };
    const applied = node.applyIncomingRecordDelta('items', delta, {
      rejectOnOwnershipMismatch: true,
      via: 'peer-group',
      senderId: 'attacker'
    });
    expect(applied).toBe(false);
    expect(warnings.some((e) => e.type === 'ownership-mismatch')).toBe(true);
  });

  test('pushRecordDelta shares publisher rate limit bucket', async () => {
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
    const previous = { a: 1 };
    node.applyOperation({
      opId: 'c1',
      kind: 'create',
      collectionName: 'items',
      id: 'i1',
      actorId: 'alice',
      ownerId: 'alice',
      collaboratorIds: [],
      timestamp: node.now(),
      payload: previous
    });
    const before = node.read('items', 'i1');
    node.applyOperation({
      opId: 'local-i1-rate',
      kind: 'update',
      collectionName: 'items',
      id: 'i1',
      actorId: 'alice',
      timestamp: node.now(),
      baseVersion: before.version,
      payload: { a: 2 }
    });

    await node.pushRecordDelta('items', 'i1', previous);
    await expect(node.pushRecordDelta('items', 'i1', { a: 2 }))
      .rejects.toMatchObject({ code: 'PUBLISHER_RATE_LIMIT' });

    await node.stop();
  });
});