/**
 * Token bucket for optional per-publisher publish rate limits (experimental).
 */

class TokenBucket {
  /**
   * @param {object} options
   * @param {number} options.capacity burst capacity (max tokens)
   * @param {number} options.refillPerSecond steady tokens per second
   * @param {() => number} [options.now] clock in ms
   */
  constructor({ capacity, refillPerSecond, now = () => Date.now() }) {
    if (!(capacity > 0)) {
      throw new Error('TokenBucket requires capacity > 0');
    }
    if (!(refillPerSecond > 0)) {
      throw new Error('TokenBucket requires refillPerSecond > 0');
    }
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.now = now;
    this.tokens = capacity;
    this.lastRefillMs = now();
  }

  refill() {
    const now = this.now();
    const elapsedSec = (now - this.lastRefillMs) / 1000;
    if (elapsedSec <= 0) {
      return;
    }
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSecond);
    this.lastRefillMs = now;
  }

  /**
   * @param {number} [amount]
   * @returns {boolean}
   */
  tryConsume(amount = 1) {
    const normalized = Number(amount);
    if (!(normalized > 0)) {
      return true;
    }
    this.refill();
    if (this.tokens >= normalized) {
      this.tokens -= normalized;
      return true;
    }
    return false;
  }

  snapshot() {
    this.refill();
    return {
      tokens: this.tokens,
      capacity: this.capacity,
      refillPerSecond: this.refillPerSecond
    };
  }
}

class PublisherRateLimitRegistry {
  /**
   * @param {object} options
   * @param {number} options.ratePerSecond
   * @param {number} options.burst
   * @param {() => number} [options.now]
   */
  constructor({ ratePerSecond, burst, now = () => Date.now() }) {
    this.ratePerSecond = ratePerSecond;
    this.burst = burst;
    this.now = now;
    /** @type {Map<string, { bucket: TokenBucket, limitedCount: number }>} */
    this.byPublisherKey = new Map();
  }

  get enabled() {
    return this.ratePerSecond > 0;
  }

  /**
   * @param {string} publisherKey stable signing public key (base64) or fallback id
   * @param {string} [publisherId] peer id for events/metrics
   */
  tryConsume(publisherKey, publisherId = publisherKey) {
    if (!this.enabled || !publisherKey) {
      return { allowed: true, publisherKey, publisherId };
    }

    let entry = this.byPublisherKey.get(publisherKey);
    if (!entry) {
      entry = {
        bucket: new TokenBucket({
          capacity: this.burst,
          refillPerSecond: this.ratePerSecond,
          now: this.now
        }),
        limitedCount: 0
      };
      this.byPublisherKey.set(publisherKey, entry);
    }

    if (entry.bucket.tryConsume(1)) {
      return {
        allowed: true,
        publisherKey,
        publisherId,
        bucket: entry.bucket.snapshot()
      };
    }

    entry.limitedCount += 1;
    return {
      allowed: false,
      publisherKey,
      publisherId,
      limitedCount: entry.limitedCount,
      bucket: entry.bucket.snapshot()
    };
  }

  metricsSnapshot() {
    const byPublisherKey = {};
    const limitedCountByPublisherKey = {};
    for (const [key, entry] of this.byPublisherKey.entries()) {
      byPublisherKey[key] = entry.bucket.snapshot();
      limitedCountByPublisherKey[key] = entry.limitedCount;
    }
    return {
      enabled: this.enabled,
      ratePerSecond: this.ratePerSecond,
      burst: this.burst,
      bucketByPublisherKey: byPublisherKey,
      limitedCountByPublisherKey
    };
  }
}

module.exports = {
  TokenBucket,
  PublisherRateLimitRegistry
};