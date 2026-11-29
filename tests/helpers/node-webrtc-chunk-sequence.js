/**
 * Receiver-side sequence tracking for Node WebRTC contract tests.
 * SCTP data channels are reliable/ordered; loss and reorder are injected
 * at the chunk envelope layer in tests only.
 */

/**
 * @param {object} chunk
 * @returns {boolean}
 */
function isKeyframeChunk(chunk) {
  return Boolean(chunk && chunk.keyframe);
}

/**
 * Tracks strict in-order delivery and reports gaps.
 */
function createChunkSequenceTracker() {
  /** @type {number | null} */
  let expected = null;
  /** @type {Array<{ expected: number, got: number }>} */
  const gaps = [];
  /** @type {object[]} */
  const accepted = [];
  let recoveredAfterGap = false;
  let gapEventCount = 0;

  return {
    /**
     * @param {object} chunk
     * @returns {'accepted' | 'gap' | 'ignored_after_gap'}
     */
    observe(chunk) {
      const seq = chunk.sequence;
      if (expected === null) {
        expected = seq;
      }
      if (gaps.length > 0 && !isKeyframeChunk(chunk)) {
        return 'ignored_after_gap';
      }
      if (gaps.length > 0 && isKeyframeChunk(chunk)) {
        expected = seq;
        gaps.length = 0;
        recoveredAfterGap = true;
      }
      if (seq !== expected) {
        gaps.push({ expected, got: seq });
        gapEventCount += 1;
        return 'gap';
      }
      accepted.push(chunk);
      expected = seq + 1;
      return 'accepted';
    },
    get gaps() {
      return gaps.slice();
    },
    get accepted() {
      return accepted.slice();
    },
    get recoveredAfterGap() {
      return recoveredAfterGap;
    },
    get gapEventCount() {
      return gapEventCount;
    }
  };
}

/**
 * Deterministic LCG for fault injection seeds.
 * @param {number} seed
 */
function createSeededRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/**
 * Wrap WebRTCDataChannelTransport.sendChunk to drop/reorder before send.
 * @param {import('../../src/streaming/webrtc-stream-signaling').WebRTCDataChannelTransport} transport
 * @param {{ seed?: number, dropEvery?: number, reorderPairs?: boolean }} opts
 */
function wrapTransportWithChunkFaults(transport, opts = {}) {
  const rng = createSeededRng(opts.seed ?? 42);
  const original = transport.sendChunk.bind(transport);
  /** @type {Array<{ peerIds: string[], chunk: object }>} */
  const pending = [];
  let sendCount = 0;

  transport.sendChunk = async (toPeerIds, chunk) => {
    sendCount += 1;
    const dropEvery = opts.dropEvery ?? 0;
    if (dropEvery > 0 && sendCount % dropEvery === 0) {
      return;
    }
    if (opts.reorderPairs && sendCount % 2 === 0) {
      pending.push({ peerIds: toPeerIds, chunk });
      return;
    }
    if (opts.reorderPairs && pending.length > 0) {
      const prev = pending.shift();
      await original(prev.peerIds, prev.chunk);
    }
    if (rng() < (opts.randomDropRate ?? 0)) {
      return;
    }
    await original(toPeerIds, chunk);
  };

  transport.flushFaultQueue = async () => {
    while (pending.length > 0) {
      const item = pending.shift();
      await original(item.peerIds, item.chunk);
    }
  };

  return transport;
}

module.exports = {
  createChunkSequenceTracker,
  createSeededRng,
  wrapTransportWithChunkFaults,
  isKeyframeChunk
};