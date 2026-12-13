export function isIdleExpired(lastActivity, now, idleMs, futureSkewMs = 30_000) {
  if (!Number.isFinite(lastActivity) || !Number.isFinite(now) || !Number.isFinite(idleMs) || idleMs <= 0 || lastActivity <= 0) return true;
  return now - lastActivity >= idleMs || lastActivity - now > futureSkewMs;
}

export function idleTimeoutMs(lastActivity, now, idleMs, futureSkewMs = 30_000) {
  if (isIdleExpired(lastActivity, now, idleMs, futureSkewMs)) return 0;
  return Math.max(0, idleMs - (now - lastActivity));
}
