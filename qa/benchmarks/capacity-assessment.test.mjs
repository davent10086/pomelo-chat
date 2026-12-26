import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { assessPhase, assessRates } from './capacity-assessment.mjs';

const sampleObservedAt = 1_700_000_000;
const sample = (age = 2) => ({ sampleHealthy: 1, sampleTimestamp: sampleObservedAt - age, sampleObservedAt });
const phase = (rate, changes = {}) => ({ name: `private-${rate}`, attempted: 100, accepted: 100, rejected: 0,
  integrityPassed: true, privateP95Ms: 200, receiptDrainMs: 100, outboxDrainMs: 100, maxSchedulerLagMs: 5,
  samplingErrors: [], samples: Array.from({ length: 3 }, () => sample()), ...changes });
test('capacity requires complete accounting and real latency', () => {
  assert.equal(assessPhase(phase(50)).passed, true);
  assert.equal(assessPhase(phase(50, { accepted: 99 })).passed, false);
  assert.equal(assessPhase(phase(50, { privateP95Ms: null })).passed, false);
  assert.equal(assessPhase(phase(50, { rejected: 2, accepted: 98 })).passed, false);
  assert.equal(assessPhase(phase(50, { samples: [] })).passed, false);
});
test('capacity rejects missing and invalid measurement values', () => {
  for (const field of ['privateP95Ms', 'receiptDrainMs', 'outboxDrainMs', 'maxSchedulerLagMs']) {
    for (const value of [undefined, null, NaN, Infinity, -1, '100']) {
      assert.equal(assessPhase(phase(50, { [field]: value })).passed, false, `${field} = ${value}`);
    }
  }
  assert.equal(assessPhase(phase(50, { attempted: 99.5, accepted: 99.5 })).passed, false);
});
test('pressure sample age is evaluated at observation time', () => {
  assert.equal(assessPhase(phase(50, { samples: [sample(0), sample(5), sample(10)] })).passed, true);
  for (const invalid of [sample(11), sample(-1), { ...sample(), sampleObservedAt: undefined }, null]) {
    assert.equal(assessPhase(phase(50, { samples: [sample(), sample(), invalid] })).passed, false);
  }
});
test('every round must pass and higher isolated success cannot skip a failing tier', () => {
  const runs = [{ phases: [phase(50), phase(100), phase(150)] },
    { phases: [phase(50), phase(100, { integrityPassed: false }), phase(150)] }];
  assert.equal(assessRates([50, 100, 150], runs).highestPassingTestedRate, 50);
  assert.equal(assessRates([50], [{ phases: [] }]).highestPassingTestedRate, null);
});

test('group capacity is assessed independently using all-recipient delivery', () => {
  const group = phase(40, { name: 'group-40', privateP95Ms: null, groupP95Ms: 999 });
  assert.equal(assessPhase(group, 'group').passed, true);
  assert.equal(assessPhase(group).passed, false);
  const slow = { ...group, groupP95Ms: 1001 };
  assert.equal(assessPhase(slow, 'group').passed, false);
  assert.equal(assessRates([40], [{phases:[group]}], 'group').highestPassingTestedRate, 40);
  assert.equal(assessRates([40], [{phases:[group]}, {phases:[slow]}], 'group').highestPassingTestedRate, null);
});

test('timing joins by message ID across instances and ignores fixture claims', async () => {
  const { collectTimings } = await import('./transaction-timing.mjs');
  const batches = [
    [{id:7, writeMs:5, lockMs:2, commit:101}, {id:9, commit:111, writeMs:9}],
    [{id:6, claimed:100}, {id:9, claimed:110, claimMs:1}, {id:7, claimed:125, claimMs:3}, {id:7, done:137}]
  ];
  const result = await collectTimings({
    instances:[{index:0}, {index:1}],
    controlInstance(index, {command}) { assert.equal(command, 'timings'); return batches[index]; }
  });
  assert.deepEqual(result.commitToClaimMs, { count:2, p50:0, p95:24, p99:24 });
  assert.equal(result.claimTxMs.count, 2);
  assert.equal(result.claimToCompleteMs.p95, 12);
  assert.equal(result.completeAfterCommitMs.count, 1);
  assert.equal(result.completeAfterCommitMs.p95, 36);
  assert.equal(result.conversationLockQueryMs.count, 1);
});
