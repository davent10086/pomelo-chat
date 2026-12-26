export async function collectTimings(backend) {
  const batches = await Promise.all(backend.instances.map(({index}) => backend.controlInstance(index, {command:'timings'})));
  const byId = new Map();
  for (const event of batches.flat()) {
    if (!byId.has(event.id)) byId.set(event.id, {});
    Object.assign(byId.get(event.id), event);
  }
  const records = [...byId.values()].filter(r => Number.isFinite(r.commit));
  // Worker and writer can observe commit in either order on a shared host.
  const stats = fn => {
    const values = records.map(record => fn(record)).filter(Number.isFinite).sort((a,b) => a-b);
    const at = q => values[Math.ceil(q * values.length)-1] ?? null;
    return { count: values.length, p50: at(.5), p95: at(.95), p99: at(.99) };
  };
  return {
    claimsByWorker: batches.map(events => events.filter(e => e.claimed).length),
    nonemptyClaims: Math.round(records.reduce((sum, record) => sum + (record.batchSize ? 1 / record.batchSize : 0), 0)),
    writeTxMs: stats(r => r.writeMs), conversationLockQueryMs: stats(r => r.lockMs),
    batchSizePerMessage: stats(r => r.batchSize),
    claimTxMs: stats(r => r.claimMs), commitToClaimMs: stats(r => Math.max(0, r.claimed-r.commit)),
    claimToCompleteMs: stats(r => r.done-r.claimed),
    completeAfterCommitMs: stats(r => r.done-r.commit)
  };
}
