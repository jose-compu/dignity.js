/**
 * Capacity-aware relay child budgets (#152 milestone 8).
 * @experimental
 */

/**
 * Tier fan-out caps used by capacity scale simulation (Mbps buckets from upload-cap assumptions).
 * @param {number} uplinkBps
 * @param {number} [maxDegree]
 */
/** Mbps bucket where capacity scale sim switches to mid-layer (L1) forward planning. */
const CAPACITY_HIGH_UPLINK_BPS = 25_000_000;

function relayTierMaxDegree(uplinkBps, maxDegree = 16) {
  const max = Math.max(0, Math.floor(maxDegree));
  if (max === 0) {
    return 0;
  }
  const mbps = uplinkBps / 1_000_000;
  if (mbps >= 50) {
    return max;
  }
  if (mbps >= 20) {
    return Math.min(max, 12);
  }
  if (mbps >= 10) {
    return Math.min(max, 8);
  }
  if (mbps >= 5) {
    return Math.min(max, 4);
  }
  return Math.min(max, 2);
}

/**
 * Child slots a relay can serve from uplink ÷ forwarded layer bitrate, capped and floored.
 * @param {Object} options
 * @param {number} options.uplinkBps advertised or estimated uplink capacity
 * @param {number} options.forwardLayerBps bitrate (incl. headroom) of the peak layer this relay may forward (per child)
 * @param {number} [options.maxDegree] configured max fan-out (default 16)
 * @param {number} [options.interiorMargin] when > 1, relays below `forwardLayerBps * interiorMargin` uplink are leaf-only (default 1)
 * @param {boolean} [options.tierMaxDegree] when true, also cap by {@link relayTierMaxDegree} (default false)
 * @returns {number} integer child budget in [0, maxDegree]; 0 means leaf-only
 */
function assignRelayChildBudget({
  uplinkBps,
  forwardLayerBps,
  maxDegree = 16,
  interiorMargin = 1,
  tierMaxDegree = false
}) {
  if (!Number.isFinite(uplinkBps) || uplinkBps <= 0) {
    return 0;
  }
  if (!Number.isFinite(forwardLayerBps) || forwardLayerBps <= 0) {
    return 0;
  }
  const margin = Number.isFinite(interiorMargin) && interiorMargin > 0 ? interiorMargin : 1;
  if (margin > 1 && uplinkBps < forwardLayerBps * margin) {
    return 0;
  }
  const max = Math.max(0, Math.floor(maxDegree));
  if (max === 0) {
    return 0;
  }
  let raw = Math.floor(uplinkBps / forwardLayerBps);
  if (tierMaxDegree) {
    const tierCap = relayTierMaxDegree(uplinkBps, max);
    raw = Math.min(raw, tierCap);
  }
  return Math.min(max, Math.max(0, raw));
}

/**
 * Attach the first `budget` candidate children (deterministic slice).
 * @param {string[]} childIds ordered attach candidates
 * @param {number} budget from {@link assignRelayChildBudget}
 * @returns {string[]}
 */
function selectRelayChildren(childIds, budget) {
  if (!Array.isArray(childIds)) {
    throw new TypeError('childIds must be an array');
  }
  if (!Number.isFinite(budget) || budget <= 0) {
    return [];
  }
  const n = Math.min(childIds.length, Math.floor(budget));
  return childIds.slice(0, n);
}

/**
 * Per-relay child budgets for a peer list (stable peer order).
 * @param {Object} options
 * @param {Array<{ id: string, uplinkBps: number }>} options.peers
 * @param {number} options.forwardLayerBps
 * @param {number} [options.maxDegree]
 * @returns {Array<{ peerId: string, uplinkBps: number, childBudget: number }>}
 */
function assignRelayChildren({ peers, forwardLayerBps, maxDegree = 16, interiorMargin = 1 }) {
  if (!Array.isArray(peers)) {
    throw new TypeError('peers must be an array');
  }
  return peers.map((peer) => {
    if (!peer || typeof peer.id !== 'string') {
      throw new TypeError('each peer needs a string id');
    }
    const uplinkBps = Number(peer.uplinkBps);
    return {
      peerId: peer.id,
      uplinkBps,
      childBudget: assignRelayChildBudget({
        uplinkBps,
        forwardLayerBps,
        maxDegree,
        interiorMargin
      })
    };
  });
}

/**
 * Stable sort: highest uplink first (ties keep input order).
 * @param {Array<{ id: string, uplinkBps: number }>} peers
 * @returns {Array<{ id: string, uplinkBps: number }>}
 */
/**
 * Capacity scale-sim child budget: peak layer (L2) planning on marginal uplink, L1 on strong uplink.
 * @param {Object} options
 * @param {number} options.uplinkBps
 * @param {number} options.midForwardLayerBps typical forwarded layer (L1 with headroom)
 * @param {number} options.peakForwardLayerBps worst-case forwarded layer (L2 with headroom)
 * @param {number} [options.maxDegree]
 * @param {number} [options.weakInteriorMargin] leaf-only threshold on marginal tier (default 1.35)
 */
function assignCapacityScaleRelayChildBudget({
  uplinkBps,
  midForwardLayerBps,
  peakForwardLayerBps,
  maxDegree = 16,
  weakInteriorMargin = 1.35
}) {
  const highUplink = uplinkBps >= CAPACITY_HIGH_UPLINK_BPS;
  return assignRelayChildBudget({
    uplinkBps,
    forwardLayerBps: highUplink ? midForwardLayerBps : peakForwardLayerBps,
    maxDegree,
    interiorMargin: highUplink ? 1 : weakInteriorMargin,
    tierMaxDegree: true
  });
}

function sortPeersForInteriorRelay(peers) {
  if (!Array.isArray(peers)) {
    throw new TypeError('peers must be an array');
  }
  return peers
    .map((peer, index) => ({ peer, index }))
    .sort((a, b) => {
      const ua = Number(a.peer.uplinkBps);
      const ub = Number(b.peer.uplinkBps);
      if (ub !== ua) {
        return ub - ua;
      }
      return a.index - b.index;
    })
    .map(({ peer }) => peer);
}

module.exports = {
  CAPACITY_HIGH_UPLINK_BPS,
  relayTierMaxDegree,
  assignRelayChildBudget,
  assignCapacityScaleRelayChildBudget,
  selectRelayChildren,
  assignRelayChildren,
  sortPeersForInteriorRelay
};