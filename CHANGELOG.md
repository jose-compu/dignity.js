# Changelog

## dignity.js 1.25.0

Qualified 10M scale claim retune (#152): capacity `runScaleSimulation` uses peak-layer (L2) forward planning on marginal uplink, mid-layer (L1) planning on uplink at or above 25 Mbps, tier fan-out caps, and a weak-uplink leaf threshold. New helpers `assignCapacityScaleRelayChildBudget`, `relayTierMaxDegree`, and `sortPeersForInteriorRelay`; optional experimental `interiorMargin` and `tierMaxDegree` on `assignRelayChildBudget` / `assignRelayChildren`. Uniform benchmark JSON unchanged. Seeded capacity benchmark (profile `ci`, seed `1520714`): sampled relay stall share about **0.205** (v1.16.0) to **0.072** (v1.25.0); effective hops at 10M viewers remain **8** (`repairMs` at depth 8 still **1640 ms**). Claim stays **qualified** (hops and stall), not topology. Benchmark [`docs/benchmarks/scale-simulation-capacity-v1.25.0.json`](./docs/benchmarks/scale-simulation-capacity-v1.25.0.json). Playground `stream-capacity-relays` logs the v1.25.0 capacity sim row.

## dignity.js 1.24.0

Experimental delta feed auto-resync: when `deltaAutoResync` is enabled in security options (default off), receivers that cannot apply a `record:delta` send a direct `record:snapshot-request` to the delta sender (or PeerGroup origin publisher when gossiping). Owners answer with a normal signed `record:snapshot` to the requester only. Options include `deltaResyncCooldownMs`, `deltaResyncMaxInFlight`, and responder rate limits via `deltaResyncAnswerRatePerSecond` / `deltaResyncAnswerBurst`. Warning subtypes `delta-resync-requested`, `delta-resync-completed`, and `delta-resync-request-failed`; `getPeerGroupStats().deltaResyncMetrics` counters. Existing `delta-base-mismatch` warnings unchanged.

Experimental delta batching: `pushRecordDeltas` / `publishRecordDeltasToPeerGroup` and `record:deltas` wire messages apply each entry independently (bad entries do not block siblings). Publisher rate limits charge once per batched message. Playground `record-delta-resync` and `record-delta-batch`.

## dignity.js 1.23.0

Experimental partial snapshot / delta feeds: `record:delta` messages with `baseHash` and result `hash` checks, `pushRecordDelta`, `publishRecordDeltaToPeerGroup`, pure helpers `computeRecordDelta` / `applyRecordDelta`, and `delta-base-mismatch` warnings when peers should fall back to `pushRecordSnapshot`. Direct mesh and PeerGroup gossip ingest share verification rules with `record:snapshot`. `record:delta` broadcasts participate in optional publisher rate limits. Playground `record-delta-feed`. `record:snapshot` remains full-record only (partial snapshots not mixed into snapshot hash verification).

## dignity.js 1.22.1

CI speed and contributor guardrails: affected-only Jest on pull requests, merge queue, and main pushes (full suite when global files change or on empty `before` SHA); daily scheduled and manual full runs with coverage thresholds; scheduled quiet skip when `main` had no commits in 24 hours unless a release tag landed on `main` in that window. `publish.yml` runs affected tests since the previous release tag (full only without a prior tag or after global changes). Git hooks via `.githooks/` and `prepare` (no-op in CI). Build/docs once per workflow; Pillow and Playwright caching; Actions pinned to commit SHAs. `ci-ok` aggregate gate. No runtime library changes.

## dignity.js 1.22.0

Per-publisher publish rate limits (experimental): optional token bucket on `publishToPeerGroup`, bulk gossip publish, and signed `operation` broadcasts, keyed by the publisher signing public key (`publisherPublishRatePerSecond`, `publisherPublishBurst`; default off). Emits `publisherratelimited` and `PUBLISHER_RATE_LIMIT` errors; `getPeerGroupStats().publisherRateLimitMetrics` tracks buckets and limited counts. Cross-group fan-in counters on `getPeerGroupStats()` (`fanInBySourceGroup`, `fanInDuplicateDrops`). Examples index (#132) documented in `examples/README.md`. Playground `publisher-rate-limit` demo. Production runbook and api-stability updates.

## dignity.js 1.21.0

Node WebRTC message fragmentation (#152): large logical messages are split on the adapter binding so **node-datachannel** and **werift** share the same effective cap (`getMaxLogicalMessageBytes`, default 384 KiB UTF-8 wire — targets ~256 KiB raw signed chunk payloads); bounded reassembly with overflow errors. Production runbook: **Rate-limit tuning** section (#95). Site roadmap refreshed for v1.21.0.

## dignity.js 1.20.0

Node WebRTC backend parity (#152): shared contract suite for **node-datachannel** and **werift** (`describe.each`, forced `backend`); backpressure via normalized `bufferedAmount` / low-threshold events and send high-water mark; chunk-layer loss/reorder fault tests; `getNodeWebRTCBackendStatus()` and clearer `NODE_WEBRTC_PEER_LIBRARY_MISSING` install text; CI matrix on Node 20 with `--forceExit` on the contract job; **node-datachannel** documented as reference backend.

## dignity.js 1.19.0

Live browser AV pipeline (#159, #152): `AudioEncoder` Opus in `createBrowserCaptureSource` (`A0` track), `createWebCodecsAudioDecoder`, `createMsePlayer` (fMP4 append with `QuotaExceededError` trim), transport-backed playground capture over `WebRTCDataChannelTransport` + in-page peers. **RFC 8888** RTCP congestion feedback encode/decode and `rfc8888MetricsToReceiverReports`; **AV1 SVC** when `VideoEncoder.isConfigSupported` accepts `av01` with `scalabilityMode` (else simulcast); **WHIP RTP** H.264/Opus depacketization via `createWhipRtpFrameAssembler` wired into `createWhipIngest`.

## dignity.js 1.18.0

Optional native WebRTC peer for Node.js (milestone 10, #152): `createNodeWebRTCPeerFactory` on `dignity.js/node` with runtime `import()` of **node-datachannel** (MPL-2.0, preferred) or **werift** (MIT); optional `peerDependencies` only — `npm install dignity.js` does not install a WebRTC stack. `NodeWebRTCNetworkAdapter` matches `WebRTCDataChannelTransport` / WHIP `peerFactory` shapes; `createNodeStreamOrigin({ webrtc: 'auto' | { factory, peerIds } })` mirrors signed (and sealed) chunks over SCTP data channels. Example `npm run example:node-webrtc`; integration test gated by `RUN_NODE_WEBRTC_TESTS=1`. **Still deferred:** RFC 8888 TWCC on the wire, AV1 SVC, Opus/AudioEncoder and MSE from #159, WHIP RTP depacketization to frames without an app-side bridge.

## dignity.js 1.17.0

Browser capture and decode via WebCodecs (milestone 9, #152, #159): `detectWebCodecsSupport`, `selectVideoEncoderConfig`, `createBrowserCaptureSource` (`MediaStream` → `VideoEncoder` → signed media chunk v3), and `createWebCodecsDecoder` (verified chunks → `VideoDecoder`, keyframe gate on layer switch). Playground `stream-webcodecs-capture`; browser e2e includes `stream-capacity-relays` and WebCodecs capture (Chromium fake media; skips when WebCodecs is missing). H.264 preferred, VP8 fallback; optional simulcast encoders per ladder layer. **Deferred:** `AudioEncoder` / Opus path, MSE playout, native Node WebRTC peer.

## dignity.js 1.16.0

Capacity-aware relay child assignment (milestone 8, #152): `assignRelayChildBudget`, `selectRelayChildren`, `assignRelayChildren`; optional `childAssignment: 'capacity'` on `createPublicStreamRelay` and `runScaleSimulation`; benchmark [`docs/benchmarks/scale-simulation-capacity.json`](./docs/benchmarks/scale-simulation-capacity.json); playground `stream-capacity-relays`. Uniform `runScaleSimulation` output matches v1.14.0 JSON. Capacity profile (seed `1520714`) stall share ~0.205 (still `qualified`); effective hops at 10M viewers ~8 with ~8 mean child degree. Still deferred: WebCodecs/getUserMedia (#159), native Node WebRTC, RFC 8888 wire format, AV1 SVC.

## dignity.js 1.15.0

Stream signaling stress harness (milestone 7, #152): `--mediaChunks` on `scripts/stress-peer-group.js` (session id, sequence, payload hash over `InMemoryNetworkAdapter`); `npm run stress:stream-chunks`; benchmark [`docs/benchmarks/stream-signaling-stress.json`](./docs/benchmarks/stream-signaling-stress.json); stress tier D (~50 subscribers, full delivery ratio); streaming roadmap milestone 7 complete. The v1.14.0 `runScaleSimulation` `qualified` stall claim is unchanged. Still deferred: WebCodecs/getUserMedia (#159), native Node WebRTC, RFC 8888 wire format, AV1 SVC.

## dignity.js 1.14.0

Seeded scale simulation (milestone 7 partial, #152): `runScaleSimulation` with `ci` and `offline` profiles, benchmark JSON under `docs/benchmarks/`, playground `stream-scale-sim`, `npm run example:scale-sim` and `scale:offline`. PeerGroup signaling stress harness remains planned for 1.15.0.

## dignity.js 1.13.0

Standard ingest adapters (milestone 6, #152): pure-JS `demuxMpegTs`, Node `createMpegTsIngest`, `createHlsIngest`, `createRtmpIngest`, `createSrtIngest`, `createWhipIngest`, `ingest` option on `createNodeStreamOrigin`; playground `stream-ingest-mpegts`; `npm run example:ingest-mpegts` and `example:ingest-whip`.

## dignity.js 1.12.0

Origin simulcast publish (milestone 5, #152): `publishSimulcastTick` on the public broadcaster, per-layer sequence numbers, multi-layer Node ingest frames, `normalizeSimulcastLayers`, `runSimulcastLoadTrace`, playground `stream-simulcast-load`, and `npm run example:simulcast-load`.

## dignity.js 1.11.0

Relay degradation (milestone 5 partial, #152): per-downstream relay layer policy from child receiver reports, playout buffer target guard before layer step-down, and filtered one-hop relay forwarding (signed and sealed chunks unchanged on the wire).

## dignity.js 1.10.0

Adaptive streaming control plane (milestone 5 partial, #152): HD/FHD rendition ladders, media chunk envelope version 3 with signed `rendition`, receiver reports, sender bandwidth estimator, and viewer layer selector with hysteresis. Playground `stream-adaptive-layers` and `npm run example:adaptive-layer`.