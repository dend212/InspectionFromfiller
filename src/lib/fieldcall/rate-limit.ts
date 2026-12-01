/**
 * In-memory fixed-window limiter. Per server instance, so it is best effort (another instance has
 * its own counts); it exists to stop a stuck button or a script from hammering FieldCall.
 */
const buckets = new Map<string, { start: number; count: number }>();
const PRUNE_ABOVE = 200;

export function __resetRateLimitForTests(): void {
  buckets.clear();
}

export function __rateLimitSizeForTests(): number {
  return buckets.size;
}

export function takeToken(
  key: string,
  opts: { max: number; windowMs: number },
  now: number = Date.now(),
): { ok: true } | { ok: false; retryAfterSeconds: number } {
  if (buckets.size > PRUNE_ABOVE) {
    for (const [k, b] of buckets) if (now - b.start >= opts.windowMs) buckets.delete(k);
  }
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.start >= opts.windowMs) {
    bucket = { start: now, count: 0 };
    buckets.set(key, bucket);
  }
  if (bucket.count >= opts.max) {
    const seconds = Math.ceil((bucket.start + opts.windowMs - now) / 1000);
    return { ok: false, retryAfterSeconds: Math.min(60, Math.max(1, seconds)) };
  }
  bucket.count += 1;
  return { ok: true };
}
