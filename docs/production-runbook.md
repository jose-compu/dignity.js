# Production deployment runbook (#95)

Practical guide for running dignity.js in production: signaling, NAT traversal, security tuning, monitoring, and scale.

See also: [browser-compatibility.md](./browser-compatibility.md), [api-stability.md](./api-stability.md), [threat-model.md](./threat-model.md), [PeerJS ICE/TURN](./browser-compatibility.md#peerjs-ice-turn).

### Node WebRTC backends (experimental)

Optional `createNodeWebRTCPeerFactory` on `dignity.js/node` (install `node-datachannel` and/or `werift` separately). **v1.21.0** applies SCTP **message fragmentation** on the adapter binding so both stacks expose the same `getMaxLogicalMessageBytes()` (default 384 KiB UTF-8 wire). Underneath, native per-send limits remain roughly **48 KiB** (node-datachannel) and **8 KiB** (werift). Details: [Node WebRTC backends](./live-streaming-design.md#node-webrtc-backends).

**Live streaming (experimental):** v1.4.0 shipped the signaling bus and data-channel transport; v1.5.0 added sealed `private-single` and `private-list` media chunks; v1.6.0 adds `combined` private layers and sender-key epoch rotation when a recipient is removed; **v1.9.0** completes Node origin framing (Annex-B/fMP4 stdout parsing, `timestampMs`/`keyframe` on chunks); **v1.12.0** adds simulcast origin publish and **v1.11.0** adds signed `rendition` ladders (chunk v3), receiver reports, bandwidth estimator, and hysteresis layer selector while file ingest stays fixed slices when ffmpeg is absent; **v1.18.0** adds optional native Node WebRTC peer (`createNodeWebRTCPeerFactory`, `createNodeStreamOrigin({ webrtc })` — install `node-datachannel` or `werift` separately); **v1.20.0** adds a shared backend contract, `getNodeWebRTCBackendStatus`, send backpressure, and CI matrix; **v1.21.0** adds SCTP message fragmentation so both backends share the same logical message size (see [Node WebRTC backends](./live-streaming-design.md#node-webrtc-backends)); **v1.17.0** adds browser WebCodecs capture (`createBrowserCaptureSource`, `createWebCodecsDecoder`); **v1.16.0** adds capacity-aware relay child assignment (`assignRelayChildren`, `runScaleSimulation` `childAssignment: 'capacity'`); **v1.15.0** adds PeerGroup stream chunk signaling stress (`npm run stress:stream-chunks`); **v1.14.0** adds `runScaleSimulation` (seeded topology/repair/stall JSON — not live 10M WebRTC). The full browser media path remains experimental — treat relays and chunk verification like any other untrusted peer input ([#152](https://github.com/jose-compu/dignity.js/issues/152)). Monitor chunk signature failures and relay fan-out depth the same way you watch `securityerror` and peer churn.

## Deployment checklist

| Item | Required | Notes |
|------|----------|-------|
| HTTPS (or localhost) | Yes | Web Crypto and secure contexts for browser apps |
| Signaling reachable | Yes | Default pool or self-hosted `wss://` endpoints |
| TURN relay (production mesh) | Recommended | Corporate VPN / symmetric NAT often block direct UDP |
| Custom `appPassword` | Yes | Never ship `DEFAULT_APP_PASSWORD` in production |
| Broadcast scope passwords | Per room/game | `security.broadcastPasswords` keyed by `broadcastScope` |
| Identity backup | Recommended | `deriveKeyPairFromCredentials` and/or `exportIdentityMnemonic` / encrypted mnemonic (#130); treat phrases as root secrets |
| Persistence strategy | Optional | `IndexedDBPersistence` with `collections` filter for large apps |
| Verification registration | Recommended | `registerVerification` or `registerPublisherVerification` per collection |
| Monitoring hooks | Recommended | Subscribe to `securityerror`, `peerbanned`, `chainbroken`, `policyrejected` |

## Signaling

### Default pool

`createDefaultSignalingPool()` uses public Cloudflare PeerJS relays plus fallback URLs from [src/signaling/default-signaling-config.js](../src/signaling/default-signaling-config.js).

```js
import { createDefaultSignalingPool, createPeerJSNetworkAdapter } from 'dignity.js';

const pool = createDefaultSignalingPool({
  cloudflareUrls: ['wss://your-relay.example/peerjs?key=peerjs'],
  fallbackUrls: ['wss://backup.example/signaling']
});

const networkAdapter = createPeerJSNetworkAdapter({
  urls: pool.providers.map((p) => p.url)
});
```

### Self-hosted signaling

- Run PeerJS or a WebSocket relay compatible with `PeerJSSignalingProvider` / `WebSocketSignalingProvider`
- Use TLS (`wss://`) in production
- Plan failover: multiple URLs in `createPeerJSNetworkAdapter({ urls: [...] })`
- Optional live smoke: `RUN_CLOUDFLARE_LIVE_TESTS=1 npm run test:cloudflare-live` (CI runs this on `main`, `continue-on-error`)

### Reconnect

On signaling drop: `await node.stop()` then `await node.start(nodeId)`. Re-open data channels with `connectToPeer` / `bootstrapPeerIds`. For late joiners, owner calls `pushRecordSnapshot`.

## ICE / TURN

Browser mesh depends on WebRTC ICE. STUN alone is insufficient on many networks.

```js
const networkAdapter = createPeerJSNetworkAdapter({
  urls: ['wss://your-signaling.example/peerjs?key=peerjs'],
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    {
      urls: 'turn:turn.example.com:3478',
      username: 'user',
      credential: 'pass'
    }
  ]
});
```

| Symptom | Likely cause | Mitigation |
|---------|--------------|------------|
| Signaling OK, no P2P messages | No data channel | `connectToPeer`, `bootstrapPeerIds` |
| LAN works, VPN fails | UDP blocked | Deploy TURN, set `iceServers` |
| Safari background tab | WebRTC throttled | Keep tab focused during connect |
| Stale joiner state | Missed initial `create` | `pushRecordSnapshot` + `restoreRecord` |

## Security tuning

Defaults from `DEFAULT_SECURITY_OPTIONS`:

| Option | Default | Production guidance |
|--------|---------|---------------------|
| `powSteps` | 22 | Lower in dev; keep ~1s target via `powTargetMs` on slow devices |
| `powTargetMs` | 1000 | Calibrate with `RUN_POW_CALIBRATE=1 npm run test:pow-calibrate` |
| `kdfIterations` | 100000 | Raise for high-value apps; peers must agree on decrypt |
| `banDurationMs` | 48h | Auto-ban on bad signature/PoW; tune per threat model |
| `signingEnabled` | true | Keep enabled |
| `encryptionEnabled` | true | Keep enabled; scope passwords per game/room |

### Rate-limit tuning

Knobs are set on `new DignityP2P({ security: { ... } })` unless noted. Defaults are wired in [`src/core/dignity-p2p.js`](../src/core/dignity-p2p.js) and [`src/security/message-security-service.js`](../src/security/message-security-service.js). There is no separate config file.

| Knob | Default | What it does |
|------|---------|----------------|
| `gossipPublishMinIntervalMs` | `0` (off) | Per-group minimum interval between `publishToPeerGroup` calls; rejects with `GOSSIP_RATE_LIMIT` when exceeded |
| `publisherPublishRatePerSecond` | `0` (off) | Per-publisher token bucket on gossip publish and signed `operation` broadcasts; keyed by publisher **signing** public key (experimental v1.22.0) |
| `publisherPublishBurst` | `max(rate×2, 10)` when rate enabled | Burst capacity for the publisher token bucket |
| `maxSeenGossipIds` | `100000` | Cap on dedup cache entries; oldest evicted when over limit |
| `gossipIdTtlMs` | `5 * 60 * 1000` | How long a gossip id stays in the dedup set |
| `peerGroupFanout` | `3` | Gossip peers selected per hop (override per `joinPeerGroup`) |
| `peerGroupMaxActivePeers` | `8` | Soft cap on active peers tracked per group |
| `gossipMaxHops` | `64` | TTL for gossip relay hops |
| `globalMaxOpenConnections` | `32` | Node-wide open mesh connections; excess peers trimmed LRU-style |
| `maxAppliedOperations` | `50000` | Cap on applied op id cache (tamper/replay dedup) |
| `banDurationMs` | `48h` | Automatic ban length after invalid signature/PoW |
| `powEnabled` / `powSteps` / `powTargetMs` | on / `22` / `1000` | Sloth VDF proof-of-work on outbound envelopes; calibrate with `RUN_POW_CALIBRATE=1 npm run test:pow-calibrate` |
| `createPeerJSNetworkAdapter({ maxOpenConnections })` | adapter-specific | Caps simultaneous PeerJS data channels (not set on `DignityP2P` itself) |

**Deployment sizing**

| Profile | `gossipPublishMinIntervalMs` | `globalMaxOpenConnections` | `peerGroupFanout` | `maxSeenGossipIds` | PoW |
|---------|------------------------------|----------------------------|-------------------|--------------------|-----|
| Small (demos, &lt;20 peers) | `0` | `16–32` | `3` (default) | default | default (~1s) |
| Medium (tens of rooms, hundreds of peers) | `50–200` on hot groups | `32–64` | `3–5` | `50000–100000` | keep `powTargetMs: 1000`; lower `powSteps` only after calibrate |
| Large (CQRS tiered + bulk relays) | `100–500` on publisher groups | `64+` with tiered roles | `5–8` on publisher join | `100000` | stricter PoW on public join endpoints; monitor `securityerror` |

**Metrics to watch**

- `node.getPeerGroupStats()` — `seenGossipCount`, `openConnectionCount`, `globalMaxOpenConnections`, `fanInBySourceGroup`, `fanInDuplicateDrops`, `publisherRateLimitMetrics`
- Events: `securityerror`, `peerbanned`, `publisherratelimited`, `warning` with gossip/rate subtypes
- Publish failures with `code: 'GOSSIP_RATE_LIMIT'` or `code: 'PUBLISHER_RATE_LIMIT'`

**Symptoms**

| Too strict | Too loose |
|------------|-----------|
| Frequent `GOSSIP_RATE_LIMIT` on legitimate publishers | High `seenGossipCount` churn, CPU spent on duplicate gossip |
| Peers cannot mesh (`globalMaxOpenConnections` trim) | Many open channels, memory and SCTP pressure |
| Users timeout on join (heavy PoW) | `securityerror` / ban storms from spam |

### Identity and cold recovery

- Use `deriveAndAdoptIdentity` or `adoptDerivedIdentityKeyPair` — not ephemeral random keys for long-lived accounts
- Enroll cold recovery: `enrollAndBroadcastColdRecovery` or two-step `enrollColdRecoveryPassword` + `broadcastColdRecoveryEnrollment`
- Rotate on compromise: `revokeAndRotateDerivedIdentity` (requires cold co-sign when enrolled)

### Verification (v0.13+)

```js
node.registerPublisherVerification('alice', 'posts', {
  code: businessRules,
  reflective: true,
  version: '1.0.0',
  dappId: 'my-feed',
  policy: 'strict'
});
```

Policies: `advisory` (warn), `strict` (reject), `patch-only`, `minor-and-patch`, `backward-compatible`.

## Monitoring

### Connection and gossip stats

```js
node.getConnectionStats();   // { openCount, peerIds }
node.getPeerGroupStats();    // joinedGroups, seenGossipCount, openConnectionCount
node.getBanInfo(peerId);     // ban expiry + reason
```

### Events to alert on

| Event | Severity | Action |
|-------|----------|--------|
| `securityerror` | High | Log peerId, message type; consider `banPeer` |
| `peerbanned` | Medium | Audit ban reason |
| `chainbroken` | High | CQRS replica hash chain failure — investigate publisher |
| `policyrejected` | Medium | Verification/policy mismatch or untrusted publisher |
| `verificationmismatch` | Low–Medium | Hash drift; strict policy rejects at ingest |
| `warning` + `orphan-operation` | Low | Late joiner — `pushRecordSnapshot` |
| `warning` + `content-hash-mismatch` | High | Possible tampering |

### Dignity Apps host

Subscribe on `DignityAppHost`: `apperror`, `apprpcerror`, `applog`. Use `attachErrorPanel` for operator visibility.

## Scale guidance

### Direct mesh (small groups)

- Suitable for games, small collaboration (chess, tic-tac-toe demos)
- Use `joinDiscovery` + scoped `broadcastScope`
- Cap open connections via adapter `maxOpenConnections`

### CQRS tiered PeerGroups (large audiences)

- Publisher: `joinPeerGroup(id, { role: 'publisher', tiered: true, domainEvents: true, liveCap: 5000 })`
- Subscribers: `joinPeerGroup(id, { role: 'subscriber', tierMode: 'auto' })`
- Read path: `DignityQueryReplica` materializes from signed domain events
- Bulk tail: `publishPeerGroupBulk`, `electBulkRelays` for audiences above live cap

### Persistence

- `IndexedDBPersistence.attach(node)` — filter `collections` to avoid quota exhaustion
- Safari private mode: storage may be ephemeral
- Large collections: monitor per-origin quota; prune deleted stubs in app logic

## Operational gotchas

1. **Default app password** — emits `warning` with `default-app-password`; set a strong `appPassword` before `start()`
2. **PeerJS without connect** — broadcasting does not auto-open channels to all peers; use `connectToPeers` or `bootstrapPeerIds`
3. **Reflective verification** — minified/bundled function sources may not match across peers; pin `dappVersion` + `logicHash` on manifests
4. **Dignity App CSP** — iframe `connect-src` locked unless `allowedCspOrigins` set on manifest
5. **No central registry** — publisher trust is opt-in per peer via `registerPublisherVerification`

## Smoke tests before go-live

```bash
npm test
RUN_BROWSER_E2E=1 npm run test:e2e:browser
RUN_CLOUDFLARE_LIVE_TESTS=1 npm run test:cloudflare-live   # optional signaling check
```

Manual: [playground](https://dignity.js.org/playground/), chess demo, timeline app on target browsers.
