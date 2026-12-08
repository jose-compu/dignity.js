const {
  NODE_WEBRTC_PEER_LIBRARY_MISSING,
  NODE_WEBRTC_BACKENDS_DOCS_URL,
  NODE_WEBRTC_MESSAGE_TOO_LARGE,
  NODE_WEBRTC_REASSEMBLY_OVERFLOW,
  NODE_WEBRTC_FRAGMENT_MALFORMED,
  NODE_WEBRTC_MAX_MESSAGE_BYTES,
  NodeWebRTCPeerLibraryMissingError,
  createNodeWebRTCPeerFactory,
  createFakeNodeWebRTCBackend,
  getNodeWebRTCBackendStatus,
  buildFragmentFrame,
  parseFragmentFrame,
  createFragmentReassembler,
  maxFragmentPayloadBytes
} = require('../../src/streaming/node-webrtc-peer');
const { createWebRTCDataChannelTransport: createTransport } = require('../../src/streaming/webrtc-stream-signaling');
const { createSignedMediaChunk } = require('../../src/streaming/media-chunk');
const nacl = require('tweetnacl');
const naclUtil = require('tweetnacl-util');

// Re-export is only on node bundle; tests use source modules directly.
const { createNodeWebRTCPeerFactory: createFromStreaming } = require('../../src/streaming/node-webrtc-peer');

function signingKeys(label) {
  const pair = nacl.sign.keyPair.fromSeed(nacl.hash(naclUtil.decodeUTF8(label)).slice(0, 32));
  return {
    signingSecretKey: pair.secretKey,
    signingPublicKey: naclUtil.encodeBase64(pair.publicKey)
  };
}

describe('node WebRTC peer factory', () => {
  test('missing optional library throws typed error', async () => {
    await expect(
      createNodeWebRTCPeerFactory({
        backend: 'node-datachannel',
        loadModule: async () => {
          throw new Error('Cannot find package');
        }
      })
    ).rejects.toMatchObject({
      code: NODE_WEBRTC_PEER_LIBRARY_MISSING,
      name: 'NodeWebRTCPeerLibraryMissingError'
    });
    await expect(
      createNodeWebRTCPeerFactory({
        backend: 'auto',
        loadModule: async (id) => {
          throw new Error(`missing ${id}`);
        }
      })
    ).rejects.toMatchObject({
      code: NODE_WEBRTC_PEER_LIBRARY_MISSING
    });
  });

  test('install error message names command per backend', () => {
    const dc = new NodeWebRTCPeerLibraryMissingError(
      ['node-datachannel'],
      'import failed',
      'node-datachannel'
    );
    expect(dc.message).toContain('npm install node-datachannel');
    expect(dc.message).toContain(NODE_WEBRTC_BACKENDS_DOCS_URL);
    const wr = new NodeWebRTCPeerLibraryMissingError(['werift'], 'x', 'werift');
    expect(wr.message).toContain('npm install werift');
    const auto = new NodeWebRTCPeerLibraryMissingError(
      ['node-datachannel', 'werift'],
      'both missing',
      'auto'
    );
    expect(auto.message).toContain('npm install node-datachannel');
    expect(auto.message).toContain('npm install werift');
    expect(auto.message).toContain('optional peer');
  });

  test('getNodeWebRTCBackendStatus without throwing', async () => {
    const none = await getNodeWebRTCBackendStatus(async () => {
      throw new Error('missing');
    });
    expect(none.installed['node-datachannel']).toBe(false);
    expect(none.installed.werift).toBe(false);
    expect(none.autoWouldSelect).toBeNull();
    const ndcOnly = await getNodeWebRTCBackendStatus(async (id) => {
      if (id === 'node-datachannel') {
        return {};
      }
      throw new Error('missing');
    });
    expect(ndcOnly.installed['node-datachannel']).toBe(true);
    expect(ndcOnly.autoWouldSelect).toBe('node-datachannel');
  });

  test('fake backend exposes bufferedAmount contract', async () => {
    const fake = createFakeNodeWebRTCBackend();
    const factory = await createNodeWebRTCPeerFactory({
      testBackend: fake,
      sendHighWaterMark: 4096,
      bufferedAmountLowThreshold: 1024
    });
    const adapterOrigin = await factory.createNetworkAdapter('o-bp');
    const adapterViewer = await factory.createNetworkAdapter('v-bp');
    await adapterOrigin.connectToPeer('v-bp');
    const binding = adapterOrigin._channels.get('v-bp');
    expect(typeof binding.getBufferedAmount).toBe('function');
    binding.setBufferedAmountLowThreshold(512);
    expect(binding.getBufferedAmount()).toBe(0);
    await adapterOrigin.send('v-bp', { ping: 1 });
    expect(binding.getBufferedAmount()).toBeGreaterThanOrEqual(0);
    await factory.close();
  });

  test('fake backend WHIP peerFactory returns answer SDP', async () => {
    const fake = createFakeNodeWebRTCBackend();
    const factory = await createNodeWebRTCPeerFactory({ testBackend: fake });
    const peerFactory = factory.createWhipPeerFactory();
    const peer = await peerFactory('v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\n', { resourceId: 'r1' });
    expect(peer.answerSdp).toContain('fake-answer-sdp');
    expect(typeof peer.onFrame).toBe('function');
    expect(typeof peer.close).toBe('function');
    await factory.close();
  });

  test('signed chunk round trip over fake native data channel', async () => {
    const fake = createFakeNodeWebRTCBackend();
    const factory = await createFromStreaming({ testBackend: fake });
    const adapterOrigin = await factory.createNetworkAdapter('origin');
    const adapterViewer = await factory.createNetworkAdapter('viewer-1');
    await adapterOrigin.connectToPeer('viewer-1');

    const transportOrigin = createTransport(adapterOrigin);
    const transportViewer = createTransport(adapterViewer);
    const keys = signingKeys('webrtc-fake-dc');
    const received = [];
    transportViewer.onChunk((senderId, chunk) => {
      received.push({ senderId, chunk });
    });

    const chunk = createSignedMediaChunk({
      sessionId: 'sess-dc',
      broadcasterId: 'origin',
      payloadBytes: new Uint8Array([1, 2, 3, 4]),
      signingSecretKey: keys.signingSecretKey,
      signingPublicKey: keys.signingPublicKey,
      sequence: 0,
      timestampMs: 10,
      keyframe: true
    });

    await transportOrigin.sendChunk(['viewer-1'], chunk);
    await new Promise((r) => setTimeout(r, 5));

    expect(received).toHaveLength(1);
    expect(received[0].senderId).toBe('origin');
    expect(received[0].chunk.sequence).toBe(0);

    transportOrigin.destroy();
    transportViewer.destroy();
    await factory.close();
  });
});

describe('node WebRTC message fragmentation', () => {
  test('parseFragmentFrame and buildFragmentFrame round trip', () => {
    const payload = Buffer.from('hello-chunk-payload');
    const frame = buildFragmentFrame(42, 1, 3, payload);
    const parsed = parseFragmentFrame(frame);
    expect(parsed).toMatchObject({ messageId: 42, index: 1, count: 3 });
    expect(parsed.payload.toString()).toBe(payload.toString());
    expect(parseFragmentFrame(Buffer.from([0, 1, 2]))).toBeNull();
  });

  test('reassembler rejects malformed and duplicate fragments', () => {
    const completed = [];
    const errors = [];
    const reassembler = createFragmentReassembler({
      reassemblyMaxMessages: 4,
      reassemblyMaxBytes: 1024 * 1024,
      onComplete: (utf8) => completed.push(utf8),
      onError: (err) => errors.push(err)
    });
    reassembler.ingest(buildFragmentFrame(1, 0, 2, Buffer.from('ab')));
    reassembler.ingest(buildFragmentFrame(1, 0, 2, Buffer.from('cd')));
    expect(completed).toHaveLength(0);
    reassembler.ingest(buildFragmentFrame(1, 1, 2, Buffer.from('ef')));
    expect(completed).toEqual(['abef']);
    reassembler.ingest(Buffer.from('not-a-frame'));
    expect(errors.some((e) => e.code === NODE_WEBRTC_FRAGMENT_MALFORMED)).toBe(true);
  });

  test('reassembler enforces buffer limits', () => {
    const errors = [];
    const reassembler = createFragmentReassembler({
      reassemblyMaxMessages: 1,
      reassemblyMaxBytes: 32,
      onComplete: () => {},
      onError: (err) => errors.push(err)
    });
    reassembler.ingest(buildFragmentFrame(9, 0, 2, Buffer.alloc(20)));
    reassembler.ingest(buildFragmentFrame(10, 0, 2, Buffer.alloc(20)));
    expect(errors.some((e) => e.code === NODE_WEBRTC_REASSEMBLY_OVERFLOW)).toBe(true);
  });

  test('fake backend fragments large envelopes and rejects oversize', async () => {
    const fake = createFakeNodeWebRTCBackend();
    const factory = await createNodeWebRTCPeerFactory({
      testBackend: fake,
      perSendMaxBytes: 512
    });
    expect(factory.getMaxLogicalMessageBytes()).toBe(NODE_WEBRTC_MAX_MESSAGE_BYTES);
    const a = await factory.createNetworkAdapter('big-a');
    const b = await factory.createNetworkAdapter('big-b');
    await a.connectToPeer('big-b');
    const received = [];
    b.onMessage((msg) => received.push(msg));
    const huge = 'x'.repeat(600);
    expect(maxFragmentPayloadBytes(512)).toBeLessThan(600);
    await a.send('big-b', { bulk: huge });
    await new Promise((r) => setTimeout(r, 20));
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ bulk: huge });
    const over = Buffer.alloc(NODE_WEBRTC_MAX_MESSAGE_BYTES + 8).fill(97).toString();
    await expect(a.send('big-b', { over })).rejects.toMatchObject({
      code: NODE_WEBRTC_MESSAGE_TOO_LARGE
    });
    await factory.close();
  });
});

describe('node bundle export surface', () => {
  test('dignity.js/node exports createNodeWebRTCPeerFactory', () => {
    const nodeApi = require('../../src/node');
    expect(nodeApi.createNodeWebRTCPeerFactory).toBeDefined();
    expect(nodeApi.NODE_WEBRTC_PEER_LIBRARY_MISSING).toBe(NODE_WEBRTC_PEER_LIBRARY_MISSING);
  });
});