/**
 * SCRIPTORA — Global Single-Concurrency External Provider Scheduler.
 *
 * Guarantees `maxActive === 1` across ALL outbound LLM, chunk, synthesis,
 * fallback-solution, and embedding requests within this backend process.
 * Individual HTTP calls are scheduled at the provider boundary (never holding
 * a lock across multi-step orchestration) to prevent nested-lock deadlocks.
 */

let tail = Promise.resolve();
let activeCount = 0;
let maxActiveObserved = 0;
let totalScheduled = 0;

export function scheduleExternalProviderCall(fn) {
  totalScheduled += 1;
  let release;
  const prev = tail;
  tail = new Promise((resolve) => {
    release = resolve;
  });

  return prev.then(async () => {
    activeCount += 1;
    if (activeCount > maxActiveObserved) {
      maxActiveObserved = activeCount;
    }
    try {
      return await fn();
    } finally {
      activeCount -= 1;
      release();
    }
  });
}

export function getSchedulerMetrics() {
  return {
    activeCount,
    maxActiveObserved,
    totalScheduled,
  };
}

export function __resetSchedulerMetricsForTests() {
  activeCount = 0;
  maxActiveObserved = 0;
  totalScheduled = 0;
}
