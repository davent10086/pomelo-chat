// All thresholds are fixed before a run and included in its report.
export const criteria = { maxRejectionFraction: 0.01, privateP95Ms: 500, groupP95Ms: 1000, drainMs: 5000,
  maxSchedulerLagMs: 100, minSamples: 3, maxPressureSampleAgeSeconds: 10 };

const inRange = (value, max) => Number.isFinite(value) && value >= 0 && value <= max;
const isCount = value => Number.isSafeInteger(value) && value >= 0;

const healthySample = sample => sample?.sampleHealthy === 1 &&
  Number.isFinite(sample.sampleTimestamp) && sample.sampleTimestamp > 0 &&
  Number.isFinite(sample.sampleObservedAt) &&
  inRange(sample.sampleObservedAt - sample.sampleTimestamp, criteria.maxPressureSampleAgeSeconds);

export function assessPhase(p, kind = 'private') {
  if (!['private', 'group'].includes(kind)) throw Error('Unsupported capacity kind');
  const reasons = [];
  if (!isCount(p?.attempted) || p.attempted === 0 || !isCount(p.accepted) || !isCount(p.rejected) ||
      p.accepted + p.rejected !== p.attempted) reasons.push('incomplete accounting');
  if (p?.integrityPassed !== true) reasons.push('integrity or generator failure');
  if (!inRange(p?.rejected / p?.attempted, criteria.maxRejectionFraction)) reasons.push('rejection rate');
  const field = kind + 'P95Ms';
  if (!inRange(p?.[field], criteria[field])) reasons.push(kind + ' P95');
  if (!inRange(p?.receiptDrainMs, criteria.drainMs) || !inRange(p?.outboxDrainMs, criteria.drainMs)) reasons.push('drain time');
  if (!inRange(p?.maxSchedulerLagMs, criteria.maxSchedulerLagMs)) reasons.push('generator lag');
  if (!Array.isArray(p?.samples) || p.samples.length < criteria.minSamples ||
      !Array.isArray(p.samplingErrors) || p.samplingErrors.length || !Array.from(p.samples).every(healthySample))
    reasons.push('insufficient or unhealthy pressure sampling');
  return { passed: !reasons.length, reasons };
}

export function assessRates(rates, runs, kind = 'private') {
  const rows = rates.map(rate => {
    const phases = runs.map(run => run?.phases?.find(p => p.name === `${kind}-${rate}`));
    const assessments = phases.map(p => assessPhase(p, kind));
    return { rate, passed: runs.length > 0 && assessments.every(a => a.passed), assessments };
  });
  let highest = null;
  for (const row of rows) { if (!row.passed) break; highest = row.rate; }
  return { rows, highestPassingTestedRate: highest };
}
