/**
 * dignity.js public API.
 *
 * The scalable data layer of the decentralized browser application ecosystem.
 *
 * This package exposes:
 * - `DignityP2P`: replicated object collections over peer-to-peer operation sync
 * - signaling providers and pool helpers
 * - in-memory adapter utilities for tests and local prototyping
 */
const DignityP2P = require('./core/dignity-p2p');
const {
  computeContentHash,
  computeRecordDelta,
  applyRecordDelta
} = require('./core/record-delta');
const createDefaultSignalingPool = require('./signaling/create-default-signaling-pool');
const SignalingPool = require('./signaling/signaling-pool');
const WebSocketSignalingProvider = require('./signaling/websocket-signaling-provider');
const PeerJSSignalingProvider = require('./signaling/peerjs-signaling-provider');
const {
  InMemoryNetworkHub,
  InMemoryNetworkAdapter
} = require('./network/in-memory-network');
const {
  PeerJSNetworkAdapter,
  createPeerJSNetworkAdapter
} = require('./network/peerjs-network');
const IndexedDBPersistence = require('./persistence/indexeddb-persistence');
const {
  DEFAULT_CLOUDFLARE_SIGNALING_URLS,
  DEFAULT_SIGNALING_FALLBACK_URLS
} = require('./signaling/default-signaling-config');
const VDF = require('./security/vdf');
const SlothPermutation = require('./security/sloth-vdf');
const {
  MessageSecurityService,
  DEFAULT_SECURITY_OPTIONS,
  DEFAULT_APP_PASSWORD
} = require('./security/message-security-service');
const { deriveKeyPairFromCredentials, keyPairToPublicBundle, deriveColdRecoverySigningKey } = require('./security/derive-key-pair');
const {
  exportIdentityMnemonic,
  importIdentityMnemonic,
  exportIdentityMnemonicEncrypted,
  importIdentityMnemonicEncrypted,
  normalizeMnemonicPhrase
} = require('./security/identity-mnemonic');
const {
  createIdentityRotation,
  verifyIdentityRotation,
  revokeAndRotateIdentity,
  rotateIdentityPassword,
  enrollColdRecoveryPassword,
  verifyColdRecoveryEnrollment,
  shouldApplyIdentityRotation
} = require('./security/identity-rotation');
const parsePeerJsServerUrl = require('./signaling/parse-peerjs-url');
const { isDignityDebugEnabled, setDignityDebugEnabled } = require('./utils/debug');
const {
  PEER_GROUP_SCOPE_PREFIX,
  DEFAULT_PEER_GROUP_OPTIONS,
  peerGroupScope,
  parsePeerGroupScope,
  selectFanoutPeers
} = require('./gossip/peer-group');
const {
  DOMAIN_EVENT_SCHEMA_VERSION,
  operationToDomainEvent,
  signDomainEvent,
  verifyDomainEvent,
  verifyEventChain,
  buildCheckpoint,
  createEmptyView,
  applyDomainEventToView
} = require('./cqrs/domain-events');
const {
  DEFAULT_LIVE_CAP,
  DEFAULT_BULK_INTERVAL_MS,
  assignPeerGroupTier,
  filterPeersByTier
} = require('./cqrs/peer-group-tiers');
const { electBulkRelays, DEFAULT_BULK_RELAY_COUNT } = require('./cqrs/bulk-relay');
const DignityQueryReplica = require('./cqrs/query-replica');
const {
  MANIFEST_SCHEMA_VERSION: DIGNITY_APP_MANIFEST_SCHEMA_VERSION,
  validateDignityAppManifest,
  collectionAllowed,
  getStoredCommand
} = require('./apps/manifest');
const {
  buildAppCsp,
  prepareSandboxedAppHtml,
  injectCspMeta
} = require('./apps/csp');
const {
  executeStoredCommand,
  isPublisherCommandCapable
} = require('./apps/stored-commands');
const {
  createHostRpcHandler,
  RPC_METHODS
} = require('./apps/bridge');
const {
  DignityAppHost,
  DEFAULT_SANDBOX
} = require('./apps/host');
const {
  createDignityAppClient,
  connectDignityAppClient,
  buildClientBootstrapScript,
  HANDSHAKE_TYPE
} = require('./apps/client');
const { attachErrorPanel } = require('./apps/error-panel');
const {
  sanitizeCaptureMessage,
  sanitizeCaptureValue
} = require('./apps/capture-sanitize');
const {
  COMPATIBILITY_POLICIES,
  DEFAULT_COMPATIBILITY_POLICY,
  hashVerificationCode,
  normalizeVerificationCode,
  parseSemver,
  compareSemver,
  buildVerificationEntry,
  evaluateVerificationCompatibility,
  buildVerificationPresenceMetadata,
  buildPublisherVerificationKey,
  buildPublisherVerificationPresenceMetadata
} = require('./security/verification-code');
const {
  hashReflectiveLogic,
  normalizeFunctionSource,
  collectReflectiveFingerprints
} = require('./security/reflective-logic');
const {
  STREAM_ACCESS_MODES,
  STREAMING_API_EXPERIMENTAL,
  STREAM_MESSAGE_TYPES,
  MEDIA_CHUNK_VERSION,
  MEDIA_CHUNK_VERSION_KEYFRAME,
  RENDITION_PROFILE_HD720,
  RENDITION_PROFILE_FHD1080,
  resolveRendition,
  createReceiverReport,
  createBandwidthEstimator,
  createLayerSelector,
  layerRequiredBps,
  DEFAULT_HEADROOM_FACTOR,
  createPlayoutBuffer,
  createRelayLayerPolicy,
  normalizeSimulcastLayers,
  createLayerSequenceTracker,
  runSimulcastLoadTrace,
  runScaleSimulation,
  assignRelayChildBudget,
  assignCapacityScaleRelayChildBudget,
  relayTierMaxDegree,
  selectRelayChildren,
  assignRelayChildren,
  sortPeersForInteriorRelay,
  CAPACITY_HIGH_UPLINK_BPS,
  normalizePrivateRecipients,
  validateStreamAccessConfig,
  StreamSession,
  createStreamSession,
  canJoinStream,
  createSignedMediaChunk,
  verifyMediaChunk,
  decodeMediaChunkPayload,
  sealPrivateMediaChunk,
  openPrivateMediaChunk,
  createPrivateSenderKeyEpoch,
  rotatePrivateSenderKeyEpoch,
  InMemoryStreamSignalingBus,
  createInMemoryStreamSignalingBus,
  WebRTCStreamSignalingBus,
  WebRTCDataChannelTransport,
  createWebRTCStreamSignalingBus,
  createWebRTCDataChannelTransport,
  createPublicStreamBroadcaster,
  createPublicStreamViewer,
  createPublicStreamRelay,
  PublicStreamBroadcaster,
  PublicStreamViewer,
  PublicStreamRelay,
  parseAnnexBAccessUnits,
  parseFmp4Fragments,
  demuxMpegTs,
  detectWebCodecsSupport,
  WebCodecsNotSupportedError,
  selectVideoEncoderConfig,
  selectAudioEncoderConfig,
  mimeTypeToDecoderCodec,
  resolveEncodedChunkLayerId,
  renditionEncoderDimensions,
  AUDIO_LAYER_ID,
  resolveAudioRendition,
  mapSvcLayersToLayerId,
  createBrowserCaptureSource,
  createWebCodecsDecoder,
  createWebCodecsAudioDecoder,
  mimeTypeToAudioDecoderCodec,
  detectMseSupport,
  MseNotSupportedError,
  createMsePlayer,
  encodeRtcpCongestionFeedback,
  decodeRtcpCongestionFeedback,
  rfc8888MetricsToReceiverReports,
  parseRtpHeader,
  depacketizeH264Rtp,
  depacketizeOpusRtp,
  createWhipRtpFrameAssembler
} = require('./streaming');

module.exports = {
  DignityP2P,
  computeContentHash,
  computeRecordDelta,
  applyRecordDelta,
  createDefaultSignalingPool,
  SignalingPool,
  WebSocketSignalingProvider,
  PeerJSSignalingProvider,
  InMemoryNetworkHub,
  InMemoryNetworkAdapter,
  PeerJSNetworkAdapter,
  createPeerJSNetworkAdapter,
  IndexedDBPersistence,
  DEFAULT_CLOUDFLARE_SIGNALING_URLS,
  DEFAULT_SIGNALING_FALLBACK_URLS,
  VDF,
  SlothPermutation,
  MessageSecurityService,
  DEFAULT_SECURITY_OPTIONS,
  DEFAULT_APP_PASSWORD,
  deriveKeyPairFromCredentials,
  deriveColdRecoverySigningKey,
  keyPairToPublicBundle,
  exportIdentityMnemonic,
  importIdentityMnemonic,
  exportIdentityMnemonicEncrypted,
  importIdentityMnemonicEncrypted,
  normalizeMnemonicPhrase,
  createIdentityRotation,
  verifyIdentityRotation,
  revokeAndRotateIdentity,
  rotateIdentityPassword,
  enrollColdRecoveryPassword,
  verifyColdRecoveryEnrollment,
  shouldApplyIdentityRotation,
  parsePeerJsServerUrl,
  isDignityDebugEnabled,
  setDignityDebugEnabled,
  PEER_GROUP_SCOPE_PREFIX,
  DEFAULT_PEER_GROUP_OPTIONS,
  peerGroupScope,
  parsePeerGroupScope,
  selectFanoutPeers,
  DOMAIN_EVENT_SCHEMA_VERSION,
  operationToDomainEvent,
  signDomainEvent,
  verifyDomainEvent,
  verifyEventChain,
  buildCheckpoint,
  createEmptyView,
  applyDomainEventToView,
  DEFAULT_LIVE_CAP,
  DEFAULT_BULK_INTERVAL_MS,
  assignPeerGroupTier,
  filterPeersByTier,
  electBulkRelays,
  DEFAULT_BULK_RELAY_COUNT,
  DignityQueryReplica,
  DIGNITY_APP_MANIFEST_SCHEMA_VERSION,
  validateDignityAppManifest,
  collectionAllowed,
  getStoredCommand,
  buildAppCsp,
  prepareSandboxedAppHtml,
  injectCspMeta,
  executeStoredCommand,
  isPublisherCommandCapable,
  createHostRpcHandler,
  RPC_METHODS,
  DignityAppHost,
  DEFAULT_SANDBOX,
  createDignityAppClient,
  connectDignityAppClient,
  buildClientBootstrapScript,
  HANDSHAKE_TYPE,
  attachErrorPanel,
  sanitizeCaptureMessage,
  sanitizeCaptureValue,
  COMPATIBILITY_POLICIES,
  DEFAULT_COMPATIBILITY_POLICY,
  hashVerificationCode,
  normalizeVerificationCode,
  parseSemver,
  compareSemver,
  buildVerificationEntry,
  buildPublisherVerificationKey,
  evaluateVerificationCompatibility,
  buildVerificationPresenceMetadata,
  buildPublisherVerificationPresenceMetadata,
  hashReflectiveLogic,
  normalizeFunctionSource,
  collectReflectiveFingerprints,
  STREAM_ACCESS_MODES,
  STREAMING_API_EXPERIMENTAL,
  STREAM_MESSAGE_TYPES,
  MEDIA_CHUNK_VERSION,
  MEDIA_CHUNK_VERSION_KEYFRAME,
  RENDITION_PROFILE_HD720,
  RENDITION_PROFILE_FHD1080,
  resolveRendition,
  createReceiverReport,
  createBandwidthEstimator,
  createLayerSelector,
  layerRequiredBps,
  DEFAULT_HEADROOM_FACTOR,
  createPlayoutBuffer,
  createRelayLayerPolicy,
  normalizeSimulcastLayers,
  createLayerSequenceTracker,
  runSimulcastLoadTrace,
  runScaleSimulation,
  assignRelayChildBudget,
  assignCapacityScaleRelayChildBudget,
  relayTierMaxDegree,
  selectRelayChildren,
  assignRelayChildren,
  sortPeersForInteriorRelay,
  CAPACITY_HIGH_UPLINK_BPS,
  normalizePrivateRecipients,
  validateStreamAccessConfig,
  StreamSession,
  createStreamSession,
  canJoinStream,
  createSignedMediaChunk,
  verifyMediaChunk,
  decodeMediaChunkPayload,
  sealPrivateMediaChunk,
  openPrivateMediaChunk,
  createPrivateSenderKeyEpoch,
  rotatePrivateSenderKeyEpoch,
  InMemoryStreamSignalingBus,
  createInMemoryStreamSignalingBus,
  WebRTCStreamSignalingBus,
  WebRTCDataChannelTransport,
  createWebRTCStreamSignalingBus,
  createWebRTCDataChannelTransport,
  createPublicStreamBroadcaster,
  createPublicStreamViewer,
  createPublicStreamRelay,
  PublicStreamBroadcaster,
  PublicStreamViewer,
  PublicStreamRelay,
  parseAnnexBAccessUnits,
  parseFmp4Fragments,
  demuxMpegTs,
  detectWebCodecsSupport,
  WebCodecsNotSupportedError,
  selectVideoEncoderConfig,
  selectAudioEncoderConfig,
  mimeTypeToDecoderCodec,
  resolveEncodedChunkLayerId,
  renditionEncoderDimensions,
  AUDIO_LAYER_ID,
  resolveAudioRendition,
  mapSvcLayersToLayerId,
  createBrowserCaptureSource,
  createWebCodecsDecoder,
  createWebCodecsAudioDecoder,
  mimeTypeToAudioDecoderCodec,
  detectMseSupport,
  MseNotSupportedError,
  createMsePlayer,
  encodeRtcpCongestionFeedback,
  decodeRtcpCongestionFeedback,
  rfc8888MetricsToReceiverReports,
  parseRtpHeader,
  depacketizeH264Rtp,
  depacketizeOpusRtp,
  createWhipRtpFrameAssembler
};
