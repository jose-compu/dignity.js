/**
 * Shared Node WebRTC backend contract (node-datachannel and werift).
 * Run all backends: RUN_NODE_WEBRTC_TESTS=1 npm test -- tests/integration/node-webrtc-peer-contract.test.js
 * CI pins one backend: RUN_NODE_WEBRTC_TESTS=1 NODE_WEBRTC_CONTRACT_BACKEND=werift ...
 */

const {
  createNodeWebRTCPeerFactory,
  NODE_WEBRTC_PEER_LIBRARY_MISSING,
  SCTP_DEFAULT_MAX_MESSAGE_BYTES,
  pollUntil
} = require('../../src/streaming/node-webrtc-peer');
const { createWebRTCDataChannelTransport } = require('../../src/streaming/webrtc-stream-signaling');
const { createSignedMediaChunk, verifyMediaChunk } = require('../../src/streaming/media-chunk');
const {
  createChunkSequenceTracker,
  wrapTransportWithChunkFaults
} = require('../helpers/node-webrtc-chunk-sequence');
const nacl = require('tweetnacl');
const naclUtil = require('tweetnacl-util');

const RUN = process.env.RUN_NODE_WEBRTC_TESTS === '1';
const ALL_BACKENDS = ['node-datachannel', 'werift'];
const pin = process.env.NODE_WEBRTC_CONTRACT_BACKEND;
const BACKENDS = pin ? [pin] : ALL_BACKENDS;

function signingKeys(label) {
  const pair = nacl.sign.keyPair.fromSeed(nacl.hash(naclUtil.decodeUTF8(label)).slice(0, 32));
  return {
    signingSecretKey: pair.secretKey,
    signingPublicKey: naclUtil.encodeBase64(pair.publicKey)
  };
}

async function backendAvailable(name) {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
}

async function waitForChunkCount(getCount, expected, label = 'chunks') {
  await pollUntil(() => getCount() >= expected, {
    timeoutMs: 20000,
    intervalMs: 25,
    label: `${expected} ${label}`
  });
}

function makeChunk(keys, sessionId, broadcasterId, sequence, payloadBytes, keyframe = false) {
  return createSignedMediaChunk({
    sessionId,
    broadcasterId,
    payloadBytes,
    signingSecretKey: keys.signingSecretKey,
    signingPublicKey: keys.signingPublicKey,
    sequence,
    timestampMs: sequence * 10,
    keyframe
  });
}

(RUN ? describe : describe.skip)('Node WebRTC backend contract', () => {
  describe.each(BACKENDS)('backend %s', (backendName) => {
    let libraryInstalled;
    /** @type {import('../../src/streaming/node-webrtc-peer').NodeWebRTCPeerFactory | null} */
    let factory = null;

    beforeAll(async () => {
      libraryInstalled = await backendAvailable(backendName);
      if (!libraryInstalled) {
        return;
      }
      try {
        factory = await createNodeWebRTCPeerFactory({ backend: backendName });
      } catch (err) {
        if (err && err.code === NODE_WEBRTC_PEER_LIBRARY_MISSING) {
          libraryInstalled = false;
          return;
        }
        throw err;
      }
    });

    afterAll(async () => {
      if (factory) {
        await factory.close();
        factory = null;
      }
    }, 60000);

    const orSkip = (title, fn, timeout) => {
      test(title, async () => {
        if (!libraryInstalled) {
          // eslint-disable-next-line no-console
          console.warn(
            `SKIP ${backendName}: optional peer not installed (npm install ${backendName})`
          );
          return;
        }
        expect(factory).toBeTruthy();
        expect(factory.backend.name).toBe(backendName);
        await fn();
      }, timeout);
    };

    orSkip('connects and opens data channels', async () => {
      const a = await factory.createNetworkAdapter(`a-${backendName}`);
      const b = await factory.createNetworkAdapter(`b-${backendName}`);
      await a.connectToPeer(`b-${backendName}`);
      expect(a.listOpenPeerIds()).toContain(`b-${backendName}`);
      expect(b.listOpenPeerIds()).toContain(`a-${backendName}`);
      await a.stop();
      await b.stop();
    }, 30000);

    orSkip('signed chunk round trip with verify', async () => {
      const keys = signingKeys(`contract-${backendName}`);
      const a = await factory.createNetworkAdapter(`origin-${backendName}`);
      const b = await factory.createNetworkAdapter(`viewer-${backendName}`);
      await a.connectToPeer(`viewer-${backendName}`);
      const transportA = createWebRTCDataChannelTransport(a);
      const transportB = createWebRTCDataChannelTransport(b);
      const received = [];
      transportB.onChunk((senderId, chunk) => {
        received.push({ senderId, chunk });
      });
      const chunk = makeChunk(
        keys,
        'contract-sess',
        `origin-${backendName}`,
        1,
        new Uint8Array([9, 9, 9])
      );
      await transportA.sendChunk([`viewer-${backendName}`], chunk);
      await waitForChunkCount(() => received.length, 1);
      expect(received.length).toBeGreaterThanOrEqual(1);
      expect(verifyMediaChunk(received[0].chunk, 'contract-sess')).toBe(true);
      transportA.destroy();
      transportB.destroy();
      await a.stop();
      await b.stop();
    }, 30000);

    orSkip('delivers many chunks in sequence order', async () => {
      const keys = signingKeys(`order-${backendName}`);
      const a = await factory.createNetworkAdapter(`o-${backendName}`);
      const b = await factory.createNetworkAdapter(`v-${backendName}`);
      await a.connectToPeer(`v-${backendName}`);
      const transportA = createWebRTCDataChannelTransport(a);
      const transportB = createWebRTCDataChannelTransport(b);
      const tracker = createChunkSequenceTracker();
      transportB.onChunk((_sender, chunk) => tracker.observe(chunk));
      const count = 24;
      for (let i = 0; i < count; i++) {
        const chunk = makeChunk(
          keys,
          'order-sess',
          `o-${backendName}`,
          i,
          new Uint8Array([i & 0xff])
        );
        await transportA.sendChunk([`v-${backendName}`], chunk);
      }
      await waitForChunkCount(() => tracker.accepted.length, count);
      expect(tracker.gaps).toHaveLength(0);
      expect(tracker.accepted.length).toBe(count);
      transportA.destroy();
      transportB.destroy();
      await a.stop();
      await b.stop();
    }, 45000);

    orSkip('large payload near SCTP max message size', async () => {
      const keys = signingKeys(`large-${backendName}`);
      const a = await factory.createNetworkAdapter(`lo-${backendName}`);
      const b = await factory.createNetworkAdapter(`lv-${backendName}`);
      await a.connectToPeer(`lv-${backendName}`);
      const transportA = createWebRTCDataChannelTransport(a);
      const transportB = createWebRTCDataChannelTransport(b);
      const size =
        backendName === 'werift'
          ? 8 * 1024
          : Math.min(48 * 1024, SCTP_DEFAULT_MAX_MESSAGE_BYTES - 4096);
      const payload = new Uint8Array(size);
      payload[0] = 0xaa;
      payload[payload.length - 1] = 0xbb;
      const received = [];
      transportB.onChunk((_s, chunk) => received.push(chunk));
      const chunk = makeChunk(keys, 'large-sess', `lo-${backendName}`, 0, payload, true);
      await transportA.sendChunk([`lv-${backendName}`], chunk);
      await waitForChunkCount(() => received.length, 1, 'large chunk');
      expect(received).toHaveLength(1);
      expect(verifyMediaChunk(received[0], 'large-sess')).toBe(true);
      transportA.destroy();
      transportB.destroy();
      await a.stop();
      await b.stop();
    }, 45000);

    orSkip('close and cleanup without leaking handles', async () => {
      const a = await factory.createNetworkAdapter(`c1-${backendName}`);
      const b = await factory.createNetworkAdapter(`c2-${backendName}`);
      await a.connectToPeer(`c2-${backendName}`);
      expect(a.listOpenPeerIds().length).toBe(1);
      await a.stop();
      await b.stop();
      expect(a.listOpenPeerIds()).toHaveLength(0);
      expect(b.listOpenPeerIds()).toHaveLength(0);
    }, 30000);

    orSkip('backpressure: burst send stays bounded and drains', async () => {
      const keys = signingKeys(`bp-${backendName}`);
      const a = await factory.createNetworkAdapter(`bo-${backendName}`);
      const b = await factory.createNetworkAdapter(`bv-${backendName}`);
      await a.connectToPeer(`bv-${backendName}`);
      const binding = a._channels.get(`bv-${backendName}`);
      expect(binding).toBeTruthy();
      expect(typeof binding.getBufferedAmount).toBe('function');
      binding.setBufferedAmountLowThreshold(1024);
      const transportA = createWebRTCDataChannelTransport(a);
      const transportB = createWebRTCDataChannelTransport(b);
      let receivedCount = 0;
      transportB.onChunk(() => {
        receivedCount += 1;
      });
      let maxBuffered = 0;
      const burst = 18;
      const payload = new Uint8Array(8 * 1024);
      for (let i = 0; i < burst; i++) {
        const chunk = makeChunk(keys, 'bp-sess', `bo-${backendName}`, i, payload);
        await transportA.sendChunk([`bv-${backendName}`], chunk);
        maxBuffered = Math.max(maxBuffered, binding.getBufferedAmount());
      }
      await waitForChunkCount(() => receivedCount, burst);
      expect(receivedCount).toBe(burst);
      expect(maxBuffered).toBeLessThanOrEqual(factory.sendHighWaterMark + 8 * 1024);
      expect(binding.getBufferedAmount()).toBeLessThanOrEqual(factory.bufferedAmountLowThreshold + 8192);
      transportA.destroy();
      transportB.destroy();
      await a.stop();
      await b.stop();
    }, 60000);

    orSkip('loss layer: tampered signature rejected', async () => {
      const keys = signingKeys(`tamper-${backendName}`);
      const a = await factory.createNetworkAdapter(`to-${backendName}`);
      const b = await factory.createNetworkAdapter(`tv-${backendName}`);
      await a.connectToPeer(`tv-${backendName}`);
      const transportA = createWebRTCDataChannelTransport(a);
      const transportB = createWebRTCDataChannelTransport(b);
      let verifyFailed = false;
      transportB.onChunk((_s, chunk) => {
        const tampered = { ...chunk, signatureBase64: 'AAAA' };
        try {
          verifyMediaChunk(tampered, 'tamper-sess');
        } catch {
          verifyFailed = true;
        }
      });
      const chunk = makeChunk(keys, 'tamper-sess', `to-${backendName}`, 0, new Uint8Array([1]));
      await transportA.sendChunk([`tv-${backendName}`], chunk);
      await pollUntil(() => verifyFailed, { timeoutMs: 5000, label: 'tamper rejection' });
      expect(verifyFailed).toBe(true);
      transportA.destroy();
      transportB.destroy();
      await a.stop();
      await b.stop();
    }, 30000);

    orSkip('loss layer: sequence gap detected and keyframe recovery', async () => {
      const keys = signingKeys(`gap-${backendName}`);
      const a = await factory.createNetworkAdapter(`go-${backendName}`);
      const b = await factory.createNetworkAdapter(`gv-${backendName}`);
      const transportA = createWebRTCDataChannelTransport(a);
      const transportB = createWebRTCDataChannelTransport(b);
      try {
        await a.connectToPeer(`gv-${backendName}`);
        wrapTransportWithChunkFaults(transportA, { seed: backendName.length * 97, dropEvery: 3 });
        const tracker = createChunkSequenceTracker();
        transportB.onChunk((_s, chunk) => tracker.observe(chunk));
        for (let i = 0; i < 12; i++) {
          const chunk = makeChunk(
            keys,
            'gap-sess',
            `go-${backendName}`,
            i,
            new Uint8Array([i]),
            i === 9
          );
          await transportA.sendChunk([`gv-${backendName}`], chunk);
        }
        await transportA.flushFaultQueue();
        await pollUntil(() => tracker.recoveredAfterGap, {
          timeoutMs: 10000,
          label: 'keyframe recovery after gap'
        });
        expect(tracker.gapEventCount).toBeGreaterThan(0);
        expect(tracker.recoveredAfterGap).toBe(true);
      } finally {
        transportA.destroy();
        transportB.destroy();
        await a.stop();
        await b.stop();
      }
    }, 45000);
  });
});