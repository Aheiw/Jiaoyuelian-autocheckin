const { test } = require('node:test');
const assert = require('node:assert/strict');
const { armTimer, chooseWait, intervals } = require('../scripts/arm-timer');
const { readState, targetTime, isDue, buildState } = require('../scripts/schedule');

test('successive wake-ups follow the changing site time across a month', () => {
  let now = Date.parse('2026-12-14T06:17:31Z');
  for (let day = 0; day < 31; day++) {
    const next = now + (22 * 60 + day * 7 % 60) * 60000;
    const siteNextEligibleAt = new Date(next + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    const state = buildState({ siteNextEligibleAt }, 'success', {}, new Date(now));
    let wakes = 0;
    while (!isDue(state, now)) {
      const minutes = chooseWait(targetTime(state), now, false);
      assert.ok(intervals.includes(minutes));
      assert.ok(++wakes < 10);
      now += minutes * 60000 + 30000;
    }
    assert.ok(now >= next + 5 * 60000 && now < next + 11 * 60000);
  }
});

test('a failed or missing plan delays the next attempt', () => {
  assert.equal(chooseWait(10000000, 0, true), 30);
  assert.equal(chooseWait(undefined, 0, false), 30);
  assert.equal(chooseWait(0, 1000, false), 30);
});

test('a pending wake-up is reused by cron and manual plan runs', () => {
  for (const status of ['waiting', 'pending', 'queued', 'requested']) {
    const result = armTimer((_path, body) => {
      assert.equal(body, undefined);
      return { workflow_runs: [{ status, html_url: 'timer-link' }] };
    });
    assert.match(result, /timer-link/);
  }
});

test('an already-awake runner does not block scheduling its successor', () => {
  const sent = [];
  armTimer((_path, body) => {
    if (body) sent.push(body);
    return { workflow_runs: [{ status: 'in_progress' }, { status: 'completed' }] };
  }, targetTime(readState()) - 22 * 3600000, false);
  assert.deepEqual(sent, [{ ref: 'main', inputs: { minutes: '1320' } }]);
});
