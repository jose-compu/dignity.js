const nacl = require('tweetnacl');
const naclUtil = require('tweetnacl-util');
const { stableStringify } = require('../security/message-security-service');

function computeContentHash(data) {
  const canonical = stableStringify(data || {});
  const bytes = naclUtil.decodeUTF8(canonical);
  const hash = nacl.hash(bytes);
  const hex = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  return `sha512:${hex}`;
}

/**
 * Top-level field changes between two data objects.
 * @returns {{ patch: Record<string, unknown>, unset: string[] }}
 */
function computeFieldDelta(previousData, nextData) {
  const prev = previousData || {};
  const next = nextData || {};
  const patch = {};
  const unset = [];
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);

  for (const key of keys) {
    if (!(key in next)) {
      unset.push(key);
      continue;
    }
    if (stableStringify(prev[key]) !== stableStringify(next[key])) {
      patch[key] = next[key];
    }
  }

  return { patch, unset };
}

/**
 * Apply top-level patch and unset to a data object (does not mutate input).
 */
function applyFieldDelta(data, patch, unset) {
  const result = { ...(data || {}) };
  for (const key of unset || []) {
    delete result[key];
  }
  for (const [key, value] of Object.entries(patch || {})) {
    result[key] = value;
  }
  return result;
}

/**
 * Compute a compact record delta from previous and next record data.
 * @returns {{ baseHash: string, hash: string, patch: Record<string, unknown>, unset?: string[] }}
 */
function computeRecordDelta(previousData, nextData) {
  const { patch, unset } = computeFieldDelta(previousData, nextData);
  const baseHash = computeContentHash(previousData || {});
  const applied = applyFieldDelta(previousData, patch, unset);
  const hash = computeContentHash(applied);
  const delta = { baseHash, hash, patch };
  if (unset.length > 0) {
    delta.unset = unset;
  }
  return delta;
}

/**
 * Apply a delta-shaped object to record data.
 * @param {Record<string, unknown>} data
 * @param {{ patch?: Record<string, unknown>, unset?: string[] }} delta
 */
function applyRecordDelta(data, delta) {
  return applyFieldDelta(data, delta.patch, delta.unset);
}

module.exports = {
  computeContentHash,
  computeFieldDelta,
  applyFieldDelta,
  computeRecordDelta,
  applyRecordDelta
};