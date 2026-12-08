/**
 * Optional native WebRTC peer for Node.js (milestone 10, #152).
 * Loads node-datachannel or werift at runtime — not bundled.
 * @experimental
 */

const { EventEmitter } = require('events');

const NODE_WEBRTC_PEER_LIBRARY_MISSING = 'NODE_WEBRTC_PEER_LIBRARY_MISSING';
const DEFAULT_ICE_SERVERS = ['stun:stun.l.google.com:19302'];
const DATA_CHANNEL_LABEL = 'dignity-stream';
const WHIP_DATA_CHANNEL_LABEL = 'dignity-ingest';
const NODE_WEBRTC_BACKENDS_DOCS_URL =
  'https://dignity.js.org/live-streaming-design.html#node-webrtc-backends';
const DEFAULT_SEND_HIGH_WATER_MARK = 256 * 1024;
const DEFAULT_BUFFERED_AMOUNT_LOW_THRESHOLD = 64 * 1024;
const SCTP_DEFAULT_MAX_MESSAGE_BYTES = 65536;
// Logical UTF-8 wire cap per message (fits ~256 KiB raw payload after base64 in signed chunks).
const NODE_WEBRTC_MAX_MESSAGE_BYTES = 384 * 1024;
const NODE_WEBRTC_MESSAGE_TOO_LARGE = 'NODE_WEBRTC_MESSAGE_TOO_LARGE';
const NODE_WEBRTC_REASSEMBLY_OVERFLOW = 'NODE_WEBRTC_REASSEMBLY_OVERFLOW';
const NODE_WEBRTC_FRAGMENT_MALFORMED = 'NODE_WEBRTC_FRAGMENT_MALFORMED';
const FRAGMENT_MAGIC_0 = 0x44;
const FRAGMENT_MAGIC_1 = 0x46;
const FRAGMENT_HEADER_VERSION = 1;
const FRAGMENT_HEADER_SIZE = 11;
const DEFAULT_REASSEMBLY_MAX_MESSAGES = 32;
const DEFAULT_REASSEMBLY_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_REASSEMBLY_TIMEOUT_MS = 30000;
const BACKEND_PER_SEND_MAX_BYTES = {
  'node-datachannel': 48 * 1024,
  werift: 8 * 1024,
  fake: 48 * 1024
};

/**
 * @param {'auto' | 'node-datachannel' | 'werift'} [requestedBackend]
 * @param {string[]} tried
 * @param {string} [detail]
 */
function formatNodeWebRTCPeerMissingMessage(requestedBackend, tried, detail) {
  const reason = detail ? ` (${detail})` : '';
  const docs = `See ${NODE_WEBRTC_BACKENDS_DOCS_URL} for the backend contract and reference.`;
  const optional =
    'Both `node-datachannel` (native libdatachannel) and `werift` (pure JavaScript) are optional peer dependencies.';
  if (requestedBackend === 'node-datachannel') {
    return (
      `Node WebRTC backend node-datachannel is not installed${reason}. ` +
      `${optional} Install it with: npm install node-datachannel. ${docs}`
    );
  }
  if (requestedBackend === 'werift') {
    return (
      `Node WebRTC backend werift is not installed${reason}. ` +
      `${optional} Install it with: npm install werift. ${docs}`
    );
  }
  return (
    `No optional Node WebRTC peer library is installed${reason}. ` +
    `${optional} Install one or both:\n` +
    `  npm install node-datachannel\n` +
    `  npm install werift\n` +
    `auto mode tries node-datachannel first, then werift. ${docs}`
  );
}

class NodeWebRTCPeerLibraryMissingError extends Error {
  /**
   * @param {string[]} tried
   * @param {string} [detail]
   * @param {'auto' | 'node-datachannel' | 'werift'} [requestedBackend]
   */
  constructor(tried, detail, requestedBackend = 'auto') {
    const msg = formatNodeWebRTCPeerMissingMessage(requestedBackend, tried, detail);
    super(msg);
    this.name = 'NodeWebRTCPeerLibraryMissingError';
    this.code = NODE_WEBRTC_PEER_LIBRARY_MISSING;
    this.triedPackages = tried;
    this.requestedBackend = requestedBackend;
  }
}

/**
 * @param {(id: string) => Promise<unknown>} [loadModule]
 * @returns {Promise<{ installed: Record<string, boolean>, autoWouldSelect: string | null }>}
 */
async function getNodeWebRTCBackendStatus(loadModule = defaultLoadPeerModule) {
  /** @type {Record<string, boolean>} */
  const installed = { 'node-datachannel': false, werift: false };
  for (const name of ['node-datachannel', 'werift']) {
    try {
      await loadModule(name);
      installed[name] = true;
    } catch {
      installed[name] = false;
    }
  }
  const autoWouldSelect = installed['node-datachannel']
    ? 'node-datachannel'
    : installed.werift
      ? 'werift'
      : null;
  return { installed, autoWouldSelect };
}

/**
 * @param {string} backendName
 * @param {number} [overridePerSendMax]
 */
function resolvePerSendMaxBytes(backendName, overridePerSendMax) {
  if (typeof overridePerSendMax === 'number' && overridePerSendMax > FRAGMENT_HEADER_SIZE) {
    return overridePerSendMax;
  }
  return BACKEND_PER_SEND_MAX_BYTES[backendName] || 8 * 1024;
}

function maxFragmentPayloadBytes(perSendMax) {
  return Math.max(1, perSendMax - FRAGMENT_HEADER_SIZE);
}

let _nextFragmentMessageId = 1;

/**
 * @param {number} messageId
 * @param {number} index
 * @param {number} count
 * @param {Buffer} payload
 */
function buildFragmentFrame(messageId, index, count, payload) {
  const frame = Buffer.allocUnsafe(FRAGMENT_HEADER_SIZE + payload.length);
  frame[0] = FRAGMENT_MAGIC_0;
  frame[1] = FRAGMENT_MAGIC_1;
  frame[2] = FRAGMENT_HEADER_VERSION;
  frame.writeUInt32BE(messageId >>> 0, 3);
  frame.writeUInt16BE(index & 0xffff, 7);
  frame.writeUInt16BE(count & 0xffff, 9);
  payload.copy(frame, FRAGMENT_HEADER_SIZE);
  return frame;
}

/**
 * @param {Buffer} buf
 */
function parseFragmentFrame(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < FRAGMENT_HEADER_SIZE) {
    return null;
  }
  if (buf[0] !== FRAGMENT_MAGIC_0 || buf[1] !== FRAGMENT_MAGIC_1 || buf[2] !== FRAGMENT_HEADER_VERSION) {
    return null;
  }
  const messageId = buf.readUInt32BE(3);
  const index = buf.readUInt16BE(7);
  const count = buf.readUInt16BE(9);
  if (count < 1 || index >= count) {
    return null;
  }
  const payload = buf.subarray(FRAGMENT_HEADER_SIZE);
  return { messageId, index, count, payload };
}

/**
 * @param {object} opts
 * @param {(utf8: string) => void} opts.onComplete
 * @param {(err: Error) => void} opts.onError
 * @param {() => number} [opts.now]
 */
function createFragmentReassembler(opts) {
  const maxMessages =
    typeof opts.reassemblyMaxMessages === 'number'
      ? opts.reassemblyMaxMessages
      : DEFAULT_REASSEMBLY_MAX_MESSAGES;
  const maxBytes =
    typeof opts.reassemblyMaxBytes === 'number' ? opts.reassemblyMaxBytes : DEFAULT_REASSEMBLY_MAX_BYTES;
  const timeoutMs =
    typeof opts.reassemblyTimeoutMs === 'number'
      ? opts.reassemblyTimeoutMs
      : DEFAULT_REASSEMBLY_TIMEOUT_MS;
  const now = opts.now || (() => Date.now());
  /** @type {Map<number, { count: number, parts: Map<number, Buffer>, bytes: number, startedAt: number }>} */
  const inflight = new Map();
  let totalBytes = 0;

  const dropMessage = (messageId, code, detail) => {
    const entry = inflight.get(messageId);
    if (entry) {
      totalBytes -= entry.bytes;
      inflight.delete(messageId);
    }
    const error = new Error(detail || code);
    error.code = code;
    opts.onError(error);
  };

  const pruneExpired = () => {
    const t = now();
    for (const [messageId, entry] of inflight.entries()) {
      if (t - entry.startedAt > timeoutMs) {
        dropMessage(messageId, NODE_WEBRTC_REASSEMBLY_OVERFLOW, 'Fragment reassembly timed out');
      }
    }
  };

  const ensureCapacity = (incomingBytes) => {
    pruneExpired();
    if (inflight.size >= maxMessages || totalBytes + incomingBytes > maxBytes) {
      const error = new Error('Fragment reassembly buffer overflow');
      error.code = NODE_WEBRTC_REASSEMBLY_OVERFLOW;
      opts.onError(error);
      return false;
    }
    return true;
  };

  return {
    ingest(raw) {
      if (typeof raw === 'string') {
        opts.onComplete(raw);
        return;
      }
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      const parsed = parseFragmentFrame(buf);
      if (!parsed) {
        const error = new Error('Malformed fragment frame');
        error.code = NODE_WEBRTC_FRAGMENT_MALFORMED;
        opts.onError(error);
        return;
      }
      const { messageId, index, count, payload } = parsed;
      let entry = inflight.get(messageId);
      if (!entry) {
        if (!ensureCapacity(payload.length)) {
          return;
        }
        entry = { count, parts: new Map(), bytes: 0, startedAt: now() };
        inflight.set(messageId, entry);
      } else if (entry.count !== count) {
        dropMessage(messageId, NODE_WEBRTC_FRAGMENT_MALFORMED, 'Fragment count mismatch');
        return;
      }
      if (entry.parts.has(index)) {
        return;
      }
      if (!ensureCapacity(payload.length)) {
        dropMessage(messageId, NODE_WEBRTC_REASSEMBLY_OVERFLOW);
        return;
      }
      entry.parts.set(index, payload);
      entry.bytes += payload.length;
      totalBytes += payload.length;
      if (entry.parts.size < count) {
        return;
      }
      const parts = [];
      for (let i = 0; i < count; i++) {
        const part = entry.parts.get(i);
        if (!part) {
          dropMessage(messageId, NODE_WEBRTC_FRAGMENT_MALFORMED, 'Missing fragment index');
          return;
        }
        parts.push(part);
      }
      inflight.delete(messageId);
      totalBytes -= entry.bytes;
      opts.onComplete(Buffer.concat(parts).toString('utf8'));
    },
    reset() {
      inflight.clear();
      totalBytes = 0;
    },
    _inflightSizeForTests: () => inflight.size
  };
}

/**
 * @param {string} backendName
 * @param {ReturnType<typeof attachBufferedAmountApi>} binding
 * @param {object} [fragmentOptions]
 */
function wrapBindingWithFragmentation(backendName, binding, fragmentOptions = {}) {
  const perSendMax = resolvePerSendMaxBytes(backendName, fragmentOptions.perSendMaxBytes);
  const maxPayload = maxFragmentPayloadBytes(perSendMax);
  const maxLogical =
    typeof fragmentOptions.maxMessageBytes === 'number'
      ? fragmentOptions.maxMessageBytes
      : NODE_WEBRTC_MAX_MESSAGE_BYTES;

  /** @type {Set<(utf8: string) => void>} */
  const messageHandlers = new Set();
  const reassembler = createFragmentReassembler({
    reassemblyMaxMessages: fragmentOptions.reassemblyMaxMessages,
    reassemblyMaxBytes: fragmentOptions.reassemblyMaxBytes,
    reassemblyTimeoutMs: fragmentOptions.reassemblyTimeoutMs,
    onComplete: (utf8) => {
      for (const handler of messageHandlers) {
        handler(utf8);
      }
    },
    onError: (err) => {
      if (typeof fragmentOptions.onReassemblyError === 'function') {
        fragmentOptions.onReassemblyError(err);
      }
    }
  });

  const originalOnMessage = binding.onMessage.bind(binding);
  let wireHookInstalled = false;
  binding.onMessage = (handler) => {
    if (typeof handler !== 'function') {
      return;
    }
    messageHandlers.add(handler);
    if (!wireHookInstalled) {
      wireHookInstalled = true;
      originalOnMessage((raw) => {
        reassembler.ingest(raw);
      });
    }
  };

  binding.sendLogicalUtf8 = (utf8) => {
    const byteLen = Buffer.byteLength(utf8, 'utf8');
    if (byteLen > maxLogical) {
      const error = new Error(
        `Message exceeds maximum logical size (${maxLogical} bytes, got ${byteLen})`
      );
      error.code = NODE_WEBRTC_MESSAGE_TOO_LARGE;
      throw error;
    }
    const body = Buffer.from(utf8, 'utf8');
    if (body.length <= perSendMax) {
      binding.sendString(utf8);
      return;
    }
    const messageId = _nextFragmentMessageId++ % 0xffffffff;
    const count = Math.ceil(body.length / maxPayload);
    for (let index = 0; index < count; index++) {
      const start = index * maxPayload;
      const slice = body.subarray(start, Math.min(start + maxPayload, body.length));
      binding.sendBinary(buildFragmentFrame(messageId, index, count, slice));
    }
  };

  binding.getMaxLogicalMessageBytes = () => maxLogical;
  binding.getPerSendMaxBytes = () => perSendMax;
  binding._resetFragmentReassemblyForTests = () => reassembler.reset();

  return binding;
}

/**
 * @param {object} dc raw backend data channel
 * @param {object} base binding from backend-specific bind
 */
function attachBufferedAmountApi(dc, base) {
  let lowThreshold = 0;
  /** @type {Set<() => void>} */
  const lowHandlers = new Set();

  const readBufferedAmount = () => {
    if (dc && typeof dc.bufferedAmount === 'function') {
      return dc.bufferedAmount();
    }
    if (dc && typeof dc.bufferedAmount === 'number') {
      return dc.bufferedAmount;
    }
    return 0;
  };

  const notifyLowIfNeeded = () => {
    const amount = readBufferedAmount();
    if (amount <= lowThreshold) {
      for (const handler of lowHandlers) {
        try {
          handler();
        } catch {
          /* ignore */
        }
      }
    }
  };

  const wireNativeLow = () => {
    if (dc && typeof dc.onBufferedAmountLow === 'function') {
      dc.onBufferedAmountLow(() => notifyLowIfNeeded());
      return;
    }
    if (dc && dc.bufferedAmountLow && typeof dc.bufferedAmountLow.subscribe === 'function') {
      dc.bufferedAmountLow.subscribe(() => notifyLowIfNeeded());
      return;
    }
    if (dc && 'onbufferedamountlow' in dc) {
      const prev = dc.onbufferedamountlow;
      dc.onbufferedamountlow = (ev) => {
        if (typeof prev === 'function') {
          prev(ev);
        }
        notifyLowIfNeeded();
      };
    }
  };

  wireNativeLow();

  return Object.assign(base, {
    getBufferedAmount() {
      return readBufferedAmount();
    },
    getBufferedAmountLowThreshold() {
      return lowThreshold;
    },
    setBufferedAmountLowThreshold(value) {
      const n = Math.max(0, Number(value) || 0);
      lowThreshold = n;
      if (dc && typeof dc.setBufferedAmountLowThreshold === 'function') {
        dc.setBufferedAmountLowThreshold(n);
      } else if (dc && 'bufferedAmountLowThreshold' in dc) {
        dc.bufferedAmountLowThreshold = n;
      }
    },
    onBufferedAmountLow(handler) {
      if (typeof handler === 'function') {
        lowHandlers.add(handler);
      }
    },
    _notifyBufferedAmountLowForTests: notifyLowIfNeeded
  });
}

/**
 * @param {ReturnType<typeof attachBufferedAmountApi>} binding
 * @param {number} highWaterMark
 * @param {number} lowThreshold
 */
/**
 * @param {object} dc
 * @returns {boolean}
 */
function isDataChannelOpen(dc) {
  if (!dc) {
    return false;
  }
  if (typeof dc.isOpen === 'function') {
    return dc.isOpen();
  }
  return dc.readyState === 'open';
}

/**
 * @param {object} dcBinding
 * @param {number} [timeoutMs]
 */
function waitForDataChannelBindingOpen(dcBinding, timeoutMs = 15000) {
  if (typeof dcBinding.isOpen === 'function' && dcBinding.isOpen()) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for data channel open'));
    }, timeoutMs);
    dcBinding.onOpen(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Poll until predicate or timeout (for contract tests and adapters).
 * @param {() => boolean | Promise<boolean>} predicate
 * @param {{ timeoutMs?: number, intervalMs?: number, label?: string }} [opts]
 */
async function pollUntil(predicate, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const intervalMs = opts.intervalMs ?? 25;
  const label = opts.label ?? 'condition';
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    // eslint-disable-next-line no-await-in-loop
    const ok = await predicate();
    if (ok) {
      return;
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForSendBackpressure(binding, highWaterMark, lowThreshold) {
  binding.setBufferedAmountLowThreshold(lowThreshold);
  if (binding.getBufferedAmount() <= highWaterMark) {
    return;
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for data channel bufferedAmountLow'));
    }, 30000);
    const onLow = () => {
      if (binding.getBufferedAmount() <= highWaterMark) {
        clearTimeout(timer);
        resolve();
      }
    };
    binding.onBufferedAmountLow(onLow);
    onLow();
  });
}

/**
 * @param {string} name
 * @param {(id: string) => import('module')} [loadModule]
 */
async function defaultLoadPeerModule(id) {
  try {
    return require(id);
  } catch {
    return import(id);
  }
}

async function loadBackendByName(name, loadModule = defaultLoadPeerModule) {
  if (name === 'node-datachannel') {
    const mod = await loadModule('node-datachannel');
    return createNodeDatachannelBackend(mod.default || mod);
  }
  if (name === 'werift') {
    const mod = await loadModule('werift');
    return createWeriftBackend(mod);
  }
  throw new Error(`Unknown Node WebRTC backend: ${name}`);
}

/**
 * @param {object} options
 * @param {'auto' | 'node-datachannel' | 'werift'} [options.backend]
 * @param {string[]} [options.iceServers]
 * @param {(id: string) => Promise<unknown>} [options.loadModule]
 * @param {ReturnType<typeof createFakeNodeWebRTCBackend>} [options.testBackend]
 */
async function resolveNodeWebRTCBackend(options = {}) {
  if (options.testBackend) {
    return options.testBackend;
  }
  const loadModule = options.loadModule || defaultLoadPeerModule;
  const preference =
    options.backend && options.backend !== 'auto'
      ? [options.backend]
      : ['node-datachannel', 'werift'];
  const errors = [];
  for (const name of preference) {
    try {
      return await loadBackendByName(name, loadModule);
    } catch (err) {
      errors.push(`${name}: ${err && err.message ? err.message : String(err)}`);
    }
  }
  const requested =
    options.backend && options.backend !== 'auto' ? options.backend : 'auto';
  throw new NodeWebRTCPeerLibraryMissingError(preference, errors.join('; '), requested);
}

/**
 * @param {object} ndc
 */
function createNodeDatachannelBackend(ndc) {
  if (!ndc || typeof ndc.PeerConnection !== 'function') {
    throw new Error('node-datachannel PeerConnection export missing');
  }
  return {
    name: 'node-datachannel',
    createPeerConnection(peerId, iceServers) {
      const pc = new ndc.PeerConnection(String(peerId), {
        iceServers: iceServers && iceServers.length ? iceServers : DEFAULT_ICE_SERVERS
      });
      return {
        raw: pc,
        onLocalDescription(handler) {
          pc.onLocalDescription(handler);
        },
        onLocalCandidate(handler) {
          pc.onLocalCandidate(handler);
        },
        onDataChannel(handler) {
          pc.onDataChannel(handler);
        },
        setRemoteDescription(sdp, type) {
          pc.setRemoteDescription(sdp, type);
        },
        addRemoteCandidate(candidate, mid) {
          pc.addRemoteCandidate(candidate, mid);
        },
        createDataChannel(label) {
          return pc.createDataChannel(label);
        },
        close() {
          pc.close();
        }
      };
    },
    wireSignaling(peerA, peerB) {
      peerA.raw.onLocalDescription((sdp, type) => {
        peerB.setRemoteDescription(sdp, type);
      });
      peerA.raw.onLocalCandidate((candidate, mid) => {
        peerB.addRemoteCandidate(candidate, mid);
      });
      peerB.raw.onLocalDescription((sdp, type) => {
        peerA.setRemoteDescription(sdp, type);
      });
      peerB.raw.onLocalCandidate((candidate, mid) => {
        peerA.addRemoteCandidate(candidate, mid);
      });
    },
    bindDataChannel(dc) {
      return attachBufferedAmountApi(dc, {
        isOpen() {
          return isDataChannelOpen(dc);
        },
        onOpen(handler) {
          if (isDataChannelOpen(dc)) {
            queueMicrotask(() => handler());
            return;
          }
          dc.onOpen(handler);
        },
        onMessage(handler) {
          dc.onMessage(handler);
        },
        onClose(handler) {
          if (typeof dc.onClosed === 'function') {
            dc.onClosed(handler);
          }
        },
        sendString(text) {
          dc.sendMessage(text);
        },
        sendBinary(buffer) {
          dc.sendMessageBinary(buffer);
        },
        close() {
          if (typeof dc.close === 'function') {
            dc.close();
          }
        }
      });
    },
    waitForLocalDescription(peer, expectedType, timeoutMs = 15000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for local ${expectedType}`));
        }, timeoutMs);
        peer.onLocalDescription((sdp, type) => {
          if (type === expectedType) {
            clearTimeout(timer);
            resolve(sdp);
          }
        });
      });
    },
    waitForRemoteDataChannel(peer, timeoutMs = 15000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('Timed out waiting for remote data channel'));
        }, timeoutMs);
        peer.onDataChannel((dc) => {
          clearTimeout(timer);
          resolve(dc);
        });
      });
    },
    waitForOpen(dcBinding, timeoutMs = 15000) {
      return waitForDataChannelBindingOpen(dcBinding, timeoutMs);
    }
  };
}

/**
 * Minimal werift backend — data-channel SCTP only (no bundled encode path).
 * @param {object} werift
 */
function createWeriftBackend(werift) {
  const { RTCPeerConnection, RTCSessionDescription, RTCIceCandidate } = werift;
  if (typeof RTCPeerConnection !== 'function') {
    throw new Error('werift RTCPeerConnection export missing');
  }

  return {
    name: 'werift',
    createPeerConnection(peerId, iceServers) {
      const ice = (iceServers && iceServers.length ? iceServers : DEFAULT_ICE_SERVERS).map((url) => ({
        urls: url
      }));
      const pc = new RTCPeerConnection({ iceServers: ice });
      const channelWaiters = [];
      /** @type {object[]} */
      const pendingRemoteChannels = [];
      const deliverIncomingChannel = (ev) => {
        const ch = ev && ev.channel ? ev.channel : ev;
        if (channelWaiters.length > 0) {
          for (const w of channelWaiters) {
            w(ch);
          }
          channelWaiters.length = 0;
          return;
        }
        pendingRemoteChannels.push(ch);
      };
      pc.ondatachannel = deliverIncomingChannel;
      return {
        raw: pc,
        onLocalDescription(handler) {
          pc.onnegotiationneeded = async () => {
            try {
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              handler(offer.sdp, offer.type);
            } catch (err) {
              handler(null, 'error');
            }
          };
        },
        onLocalCandidate(handler) {
          pc.onicecandidate = (ev) => {
            if (ev.candidate) {
              handler(ev.candidate.candidate, ev.candidate.sdpMid || '0');
            }
          };
        },
        onDataChannel(handler) {
          if (pendingRemoteChannels.length > 0) {
            handler(pendingRemoteChannels.shift());
            return;
          }
          channelWaiters.push(handler);
        },
        setRemoteDescription(sdp, type) {
          return pc.setRemoteDescription(new RTCSessionDescription({ sdp, type }));
        },
        addRemoteCandidate(candidate, mid) {
          return pc.addIceCandidate(
            new RTCIceCandidate({ candidate, sdpMid: mid, sdpMLineIndex: 0 })
          );
        },
        createDataChannel(label) {
          return pc.createDataChannel(label);
        },
        close() {
          pc.close();
        }
      };
    },
    wireSignaling(peerA, peerB) {
      const forwardCandidate = (source, target) => (ev) => {
        if (ev && ev.candidate) {
          target.addRemoteCandidate(ev.candidate.candidate, ev.candidate.sdpMid || '0');
        }
      };
      peerA.raw.onicecandidate = forwardCandidate(peerA, peerB);
      peerB.raw.onicecandidate = forwardCandidate(peerB, peerA);
      peerA.raw.ontrack = () => {};
      peerB.raw.ontrack = () => {};
    },
    bindDataChannel(dc) {
      return attachBufferedAmountApi(dc, {
        isOpen() {
          return isDataChannelOpen(dc);
        },
        onOpen(handler) {
          if (isDataChannelOpen(dc)) {
            queueMicrotask(() => handler());
            return;
          }
          const prev = dc.onopen;
          dc.onopen = (ev) => {
            if (typeof prev === 'function') {
              prev(ev);
            }
            handler();
          };
        },
        onMessage(handler) {
          dc.onmessage = (ev) => {
            if (typeof ev.data === 'string') {
              handler(ev.data);
            } else if (ev.data instanceof Uint8Array) {
              handler(Buffer.from(ev.data));
            } else if (Buffer.isBuffer(ev.data)) {
              handler(ev.data);
            } else if (ev.data && typeof ev.data.arrayBuffer === 'function') {
              ev.data.arrayBuffer().then((ab) => {
                handler(Buffer.from(ab));
              });
            }
          };
        },
        onClose(handler) {
          dc.onclose = () => handler();
        },
        sendString(text) {
          dc.send(text);
        },
        sendBinary(buffer) {
          dc.send(buffer);
        },
        close() {
          dc.close();
        }
      });
    },
    waitForLocalDescription(peer, expectedType, timeoutMs = 15000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for local ${expectedType}`));
        }, timeoutMs);
        const poll = async () => {
          const desc = peer.raw.localDescription;
          if (desc && desc.type === expectedType) {
            clearTimeout(timer);
            resolve(desc.sdp);
            return;
          }
          setTimeout(poll, 20);
        };
        poll();
      });
    },
    waitForRemoteDataChannel(peer, timeoutMs = 15000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('Timed out waiting for remote data channel'));
        }, timeoutMs);
        peer.onDataChannel((dc) => {
          clearTimeout(timer);
          resolve(dc);
        });
      });
    },
    waitForOpen(dcBinding, timeoutMs = 15000) {
      return waitForDataChannelBindingOpen(dcBinding, timeoutMs);
    }
  };
}

function encodeWireEnvelope(message) {
  return JSON.stringify({ type: 'dignity-envelope', payload: message });
}

function decodeWireEnvelope(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && parsed.type === 'dignity-envelope' && parsed.payload) {
      return parsed.payload;
    }
    return parsed;
  } catch {
    return null;
  }
}

function decodeIngestFrameMessage(raw) {
  const payload = decodeWireEnvelope(raw);
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  if (payload.ingestFrame && payload.ingestFrame.payloadBytes) {
    const bytes = payload.ingestFrame.payloadBytes;
    const payloadBytes =
      bytes instanceof Uint8Array
        ? bytes
        : typeof bytes === 'string'
          ? Uint8Array.from(Buffer.from(bytes, 'base64'))
          : null;
    if (!payloadBytes) {
      return null;
    }
    return { ...payload.ingestFrame, payloadBytes };
  }
  if (payload.payloadBytes) {
    const bytes = payload.payloadBytes;
    const payloadBytes =
      bytes instanceof Uint8Array
        ? bytes
        : typeof bytes === 'string'
          ? Uint8Array.from(Buffer.from(bytes, 'base64'))
          : null;
    if (!payloadBytes) {
      return null;
    }
    return { ...payload, payloadBytes };
  }
  return null;
}

class NodeWebRTCNetworkAdapter extends EventEmitter {
  /**
   * @param {string} nodeId
   * @param {NodeWebRTCPeerFactory} factory
   */
  constructor(nodeId, factory) {
    super();
    this.nodeId = nodeId;
    this._factory = factory;
    /** @type {Map<string, ReturnType<typeof createNodeDatachannelBackend>['bindDataChannel']>} */
    this._channels = new Map();
    /** @type {Set<(message: object) => void>} */
    this._messageHandlers = new Set();
    this._started = false;
  }

  async start(nodeId = this.nodeId) {
    this.nodeId = nodeId;
    this._started = true;
    this._factory._registerAdapter(this);
  }

  async stop() {
    this._factory._unregisterAdapter(this);
    for (const binding of this._channels.values()) {
      binding.close();
    }
    this._channels.clear();
    this._started = false;
  }

  async connectToPeer(remotePeerId) {
    if (!this._started) {
      throw new Error('Network adapter has not been started');
    }
    if (this._channels.has(remotePeerId)) {
      return;
    }
    await this._factory._ensurePeerLink(this.nodeId, remotePeerId);
  }

  listOpenPeerIds() {
    return [...this._channels.keys()];
  }

  /**
   * @param {string} remotePeerId
   * @param {ReturnType<typeof createNodeDatachannelBackend>['bindDataChannel']} binding
   */
  _attachRemoteChannel(remotePeerId, binding) {
    this._channels.set(remotePeerId, binding);
    binding.onMessage((raw) => {
      const message = decodeWireEnvelope(raw);
      if (message) {
        this._deliver(message);
      }
    });
    binding.onClose(() => {
      this._channels.delete(remotePeerId);
    });
    this.emit('peer-connected', remotePeerId);
  }

  _deliver(message) {
    this.emit('message', message);
    for (const handler of this._messageHandlers) {
      handler(message);
    }
  }

  onMessage(handler) {
    this._messageHandlers.add(handler);
  }

  offMessage(handler) {
    this._messageHandlers.delete(handler);
  }

  async send(peerId, message) {
    const binding = this._channels.get(peerId);
    if (!binding) {
      throw new Error(`Not connected to peer ${peerId}`);
    }
    if (typeof binding.getBufferedAmount === 'function') {
      await waitForSendBackpressure(
        binding,
        this._factory.sendHighWaterMark,
        this._factory.bufferedAmountLowThreshold
      );
    }
    const wire = encodeWireEnvelope(message);
    if (typeof binding.sendLogicalUtf8 === 'function') {
      binding.sendLogicalUtf8(wire);
    } else {
      binding.sendString(wire);
    }
  }

  async sendToPeers(message, peerIds = []) {
    for (const peerId of peerIds) {
      if (peerId && peerId !== this.nodeId) {
        await this.send(peerId, message);
      }
    }
  }

  async broadcast(message) {
    const ids = [...this._channels.keys()];
    await this.sendToPeers(message, ids);
  }
}

class NodeWebRTCPeerFactory {
  /**
   * @param {Awaited<ReturnType<typeof resolveNodeWebRTCBackend>>} backend
   * @param {object} options
   */
  constructor(backend, options = {}) {
    this.backend = backend;
    this.iceServers = options.iceServers || DEFAULT_ICE_SERVERS;
    this.sendHighWaterMark = options.sendHighWaterMark ?? DEFAULT_SEND_HIGH_WATER_MARK;
    this.bufferedAmountLowThreshold =
      options.bufferedAmountLowThreshold ?? DEFAULT_BUFFERED_AMOUNT_LOW_THRESHOLD;
    this.maxLogicalMessageBytes = options.maxMessageBytes ?? NODE_WEBRTC_MAX_MESSAGE_BYTES;
    this._fragmentOptions = {
      maxMessageBytes: this.maxLogicalMessageBytes,
      perSendMaxBytes: options.perSendMaxBytes,
      reassemblyMaxMessages: options.reassemblyMaxMessages,
      reassemblyMaxBytes: options.reassemblyMaxBytes,
      reassemblyTimeoutMs: options.reassemblyTimeoutMs,
      onReassemblyError: options.onReassemblyError
    };
    /** @type {Map<string, NodeWebRTCNetworkAdapter>} */
    this._adapters = new Map();
    /** @type {Map<string, Promise<void>>} */
    this._linkPromises = new Map();
    /** @type {Set<string>} */
    this._openPeers = new Set();
    /** @type {Array<{ close?: () => void }>} */
    this._peerConnections = [];
  }

  /**
   * Factory function matching WHIP `createWhipIngest({ peerFactory })`.
   */
  createWhipPeerFactory() {
    const backend = this.backend;
    const iceServers = this.iceServers;
    return async (offerSdp, ctx) => {
      const peer = backend.createPeerConnection(`whip-${ctx.resourceId}`, iceServers);
      const answerPromise = backend.waitForLocalDescription(peer, 'answer');
      let whipChannelBinding = null;
      let frameCb = null;

      peer.setRemoteDescription(offerSdp, 'offer');
      peer.onDataChannel((dc) => {
        const binding = wrapBindingWithFragmentation(
          backend.name,
          backend.bindDataChannel(dc),
          this._fragmentOptions
        );
        whipChannelBinding = binding;
        binding.onMessage((raw) => {
          const frame = decodeIngestFrameMessage(raw);
          if (frame && typeof frameCb === 'function') {
            frameCb(frame);
          }
        });
      });

      const answerSdp = await answerPromise;
      return {
        answerSdp,
        onFrame(cb) {
          frameCb = cb;
        },
        close() {
          if (whipChannelBinding) {
            whipChannelBinding.close();
          }
          peer.close();
        }
      };
    };
  }

  getMaxLogicalMessageBytes() {
    return this.maxLogicalMessageBytes;
  }

  async createNetworkAdapter(nodeId) {
    const adapter = new NodeWebRTCNetworkAdapter(nodeId, this);
    await adapter.start(nodeId);
    return adapter;
  }

  _registerAdapter(adapter) {
    this._adapters.set(adapter.nodeId, adapter);
  }

  _unregisterAdapter(adapter) {
    this._adapters.delete(adapter.nodeId);
  }

  /**
   * @param {string} localId
   * @param {string} remoteId
   */
  async _ensurePeerLink(localId, remoteId) {
    const key = [localId, remoteId].sort().join('::');
    if (this._linkPromises.has(key)) {
      await this._linkPromises.get(key);
      return;
    }
    const work = this._linkPair(localId, remoteId);
    this._linkPromises.set(key, work);
    try {
      await work;
    } finally {
      this._linkPromises.delete(key);
    }
  }

  async _linkPair(localId, remoteId) {
    const local = this._adapters.get(localId);
    const remote = this._adapters.get(remoteId);
    if (!local || !remote) {
      throw new Error(`Both peers must register adapters before linking (${localId}, ${remoteId})`);
    }
    if (local._channels.has(remoteId)) {
      return;
    }

    const offererId = localId < remoteId ? localId : remoteId;
    const answererId = localId < remoteId ? remoteId : localId;
    const offerer = this._adapters.get(offererId);
    const answerer = this._adapters.get(answererId);

    if (this.backend.name === 'fake' && typeof this.backend.linkAdapterPair === 'function') {
      this.backend.linkAdapterPair(offererId, answererId, offerer, answerer, this._fragmentOptions);
      this._openPeers.add(offererId);
      this._openPeers.add(answererId);
      return;
    }

    const peerOffer = this.backend.createPeerConnection(offererId, this.iceServers);
    const peerAnswer = this.backend.createPeerConnection(answererId, this.iceServers);
    this._peerConnections.push(peerOffer, peerAnswer);
    this.backend.wireSignaling(peerOffer, peerAnswer);

    const offerDcRaw = peerOffer.createDataChannel(DATA_CHANNEL_LABEL);
    const offerBinding = wrapBindingWithFragmentation(
      this.backend.name,
      this.backend.bindDataChannel(offerDcRaw),
      this._fragmentOptions
    );
    const remoteDcPromise = this.backend.waitForRemoteDataChannel(peerAnswer);

    if (this.backend.name === 'werift') {
      const offer = await peerOffer.raw.createOffer();
      await peerOffer.raw.setLocalDescription(offer);
      await peerAnswer.setRemoteDescription(offer.sdp, offer.type);
      const answer = await peerAnswer.raw.createAnswer();
      await peerAnswer.raw.setLocalDescription(answer);
      await peerOffer.setRemoteDescription(answer.sdp, answer.type);
      await pollUntil(
        () =>
          typeof offerDcRaw.readyState === 'string' ? offerDcRaw.readyState === 'open' : false,
        { timeoutMs: 15000, label: 'werift offer data channel open' }
      ).catch(() => undefined);
    }

    const remoteDcRaw = await remoteDcPromise;
    const answerBinding = wrapBindingWithFragmentation(
      this.backend.name,
      this.backend.bindDataChannel(remoteDcRaw),
      this._fragmentOptions
    );

    await Promise.all([
      this.backend.waitForOpen(offerBinding),
      this.backend.waitForOpen(answerBinding)
    ]);

    offerer._attachRemoteChannel(answererId, offerBinding);
    answerer._attachRemoteChannel(offererId, answerBinding);

    this._openPeers.add(offererId);
    this._openPeers.add(answererId);
  }

  async close() {
    for (const adapter of this._adapters.values()) {
      await adapter.stop();
    }
    for (const peer of this._peerConnections) {
      if (peer && typeof peer.close === 'function') {
        peer.close();
      }
      const raw = peer && peer.raw;
      if (raw) {
        try {
          if ('onicecandidate' in raw) {
            raw.onicecandidate = null;
          }
          if ('ondatachannel' in raw) {
            raw.ondatachannel = null;
          }
          if ('onnegotiationneeded' in raw) {
            raw.onnegotiationneeded = null;
          }
          if (typeof raw.close === 'function' && raw !== peer) {
            raw.close();
          }
        } catch {
          /* ignore shutdown errors */
        }
      }
    }
    this._adapters.clear();
    this._linkPromises.clear();
    this._openPeers.clear();
    this._peerConnections.length = 0;
  }
}

/**
 * @param {object} [options]
 */
async function createNodeWebRTCPeerFactory(options = {}) {
  const backend = await resolveNodeWebRTCBackend(options);
  return new NodeWebRTCPeerFactory(backend, options);
}

/**
 * In-memory fake backend for unit tests (no native library).
 */
function createFakeNodeWebRTCBackend() {
  /** @type {Map<string, { peers: Set<string>, bindings: Map<string, object> }>} */
  const nodes = new Map();

  function pairKey(a, b) {
    return [a, b].sort().join('::');
  }

  function ensureNode(id) {
    if (!nodes.has(id)) {
      nodes.set(id, { peers: new Set(), bindings: new Map() });
    }
    return nodes.get(id);
  }

  function deliver(from, to, raw) {
    const n = ensureNode(to);
    const binding = n.bindings.get(from);
    if (binding && typeof binding._onMessage === 'function') {
      binding._onMessage(raw);
    }
  }

  return {
    name: 'fake',
    createPeerConnection(peerId) {
      ensureNode(peerId);
      return {
        raw: { peerId },
        onLocalDescription() {},
        onLocalCandidate() {},
        onDataChannel() {},
        setRemoteDescription() {},
        addRemoteCandidate() {},
        createDataChannel() {
          return { label: DATA_CHANNEL_LABEL };
        },
        close() {}
      };
    },
    wireSignaling() {},
    bindDataChannel(dc) {
      let fakeBuffered = 0;
      /** @type {Set<() => void>} */
      const lowHandlers = new Set();
      let lowThreshold = 0;
      const binding = {
        _onMessage: null,
        onOpen(handler) {
          handler();
        },
        onMessage(handler) {
          binding._onMessage = handler;
        },
        onClose() {},
        getBufferedAmount() {
          return fakeBuffered;
        },
        getBufferedAmountLowThreshold() {
          return lowThreshold;
        },
        setBufferedAmountLowThreshold(value) {
          lowThreshold = Math.max(0, Number(value) || 0);
        },
        onBufferedAmountLow(handler) {
          if (typeof handler === 'function') {
            lowHandlers.add(handler);
          }
        },
        sendString(text) {
          const peerId = dc._peerId;
          const remoteId = dc._remoteId;
          const bytes = Buffer.byteLength(text, 'utf8');
          fakeBuffered += bytes;
          const flush = () => {
            if (peerId && remoteId) {
              deliver(peerId, remoteId, text);
            }
            fakeBuffered = Math.max(0, fakeBuffered - bytes);
            if (fakeBuffered <= lowThreshold) {
              for (const h of lowHandlers) {
                h();
              }
            }
          };
          if (dc._slowSend) {
            setTimeout(flush, dc._slowSend);
          } else {
            setImmediate(flush);
          }
        },
        sendBinary(buffer) {
          const peerId = dc._peerId;
          const remoteId = dc._remoteId;
          const bytes = Buffer.isBuffer(buffer) ? buffer.length : buffer.byteLength;
          fakeBuffered += bytes;
          const flush = () => {
            if (peerId && remoteId) {
              deliver(peerId, remoteId, buffer);
            }
            fakeBuffered = Math.max(0, fakeBuffered - bytes);
            if (fakeBuffered <= lowThreshold) {
              for (const h of lowHandlers) {
                h();
              }
            }
          };
          if (dc._slowSend) {
            setTimeout(flush, dc._slowSend);
          } else {
            setImmediate(flush);
          }
        },
        close() {}
      };
      return binding;
    },
    waitForLocalDescription(_peer, expectedType) {
      return Promise.resolve(`fake-${expectedType}-sdp`);
    },
    waitForRemoteDataChannel() {
      return Promise.resolve({ label: DATA_CHANNEL_LABEL, _paired: true });
    },
    waitForOpen() {
      return Promise.resolve();
    },
    linkAdapterPair(offererId, answererId, offererAdapter, answererAdapter, fragmentOptions = {}) {
      const oDc = { label: DATA_CHANNEL_LABEL, _peerId: offererId, _remoteId: answererId };
      const aDc = { label: DATA_CHANNEL_LABEL, _peerId: answererId, _remoteId: offererId };
      const ob = this.bindDataChannel(oDc);
      const ab = this.bindDataChannel(aDc);
      const forward = (from, text) => {
        if (from._onMessage) {
          from._onMessage(text);
        }
      };
      ob.sendString = (text) => forward(ab, text);
      ab.sendString = (text) => forward(ob, text);
      ob.sendBinary = (buf) => forward(ab, buf);
      ab.sendBinary = (buf) => forward(ob, buf);
      const obWrapped = wrapBindingWithFragmentation('fake', ob, fragmentOptions);
      const abWrapped = wrapBindingWithFragmentation('fake', ab, fragmentOptions);
      offererAdapter._attachRemoteChannel(answererId, obWrapped);
      answererAdapter._attachRemoteChannel(offererId, abWrapped);
      ensureNode(offererId).peers.add(answererId);
      ensureNode(answererId).peers.add(offererId);
    }
  };
}

module.exports = {
  NODE_WEBRTC_PEER_LIBRARY_MISSING,
  NODE_WEBRTC_BACKENDS_DOCS_URL,
  NODE_WEBRTC_MAX_MESSAGE_BYTES,
  NODE_WEBRTC_MESSAGE_TOO_LARGE,
  NODE_WEBRTC_REASSEMBLY_OVERFLOW,
  NODE_WEBRTC_FRAGMENT_MALFORMED,
  DEFAULT_SEND_HIGH_WATER_MARK,
  DEFAULT_BUFFERED_AMOUNT_LOW_THRESHOLD,
  SCTP_DEFAULT_MAX_MESSAGE_BYTES,
  buildFragmentFrame,
  parseFragmentFrame,
  createFragmentReassembler,
  resolvePerSendMaxBytes,
  maxFragmentPayloadBytes,
  wrapBindingWithFragmentation,
  NodeWebRTCPeerLibraryMissingError,
  NodeWebRTCPeerFactory,
  NodeWebRTCNetworkAdapter,
  createNodeWebRTCPeerFactory,
  resolveNodeWebRTCBackend,
  getNodeWebRTCBackendStatus,
  createFakeNodeWebRTCBackend,
  createNodeDatachannelBackend,
  decodeWireEnvelope,
  decodeIngestFrameMessage,
  WHIP_DATA_CHANNEL_LABEL,
  DATA_CHANNEL_LABEL,
  waitForSendBackpressure,
  pollUntil,
  waitForDataChannelBindingOpen
};