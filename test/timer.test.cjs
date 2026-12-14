const { test } = require('node:test');
const assert = require('node:assert/strict');
const { armTimer, chooseWait, timerWakeAt, intervals } = require('../scripts/arm-timer');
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
  assert.equal(chooseWait(0, 1000, false), 5);
  assert.equal(chooseWait(-1000, 0, false), 5);
});

test('a pending wake-up is reused by cron and manual plan runs', () => {
  const now = Date.parse('2026-12-14T07:00:00Z');
  const created = new Date(now - 60000).toISOString();
  const eligible = { workflow_runs: [] };
  for (const status of ['waiting', 'pending', 'queued', 'requested']) {
    eligible.workflow_runs.push({
      status, created_at: created, display_title: 'NatPierce wait 720 min', html_url: 'timer-link',
    });
    const result = armTimer((_path, body) => {
      assert.equal(body, undefined);
      return eligible;
    }, now, false);
    assert.match(result, /timer-link/);
  }
});

test('a stale long timer does not block a new short retry or earlier plan', () => {
  const sent = [];
  const planNow = targetTime(readState()) - 2 * 3600000;
  armTimer((_path, body) => {
    if (body) sent.push(body);
    return { workflow_runs: [{
      status: 'waiting', created_at: new Date(planNow).toISOString(), display_title: 'NatPierce wait 1320 min',
    }] };
  }, planNow, false);
  assert.deepEqual(sent, [{ ref: 'main', inputs: { minutes: '120' } }]);
  sent.length = 0;
  armTimer((_path, body) => {
    if (body) sent.push(body);
    return { workflow_runs: [{
      status: 'waiting', created_at: new Date().toISOString(), display_title: 'NatPierce wait 1320 min',
    }] };
  }, Date.now(), true);
  assert.deepEqual(sent, [{ ref: 'main', inputs: { minutes: '30' } }]);
});

test('pending timer estimates use their configured wait duration', () => {
  const run = { created_at: '2026-12-14T06:00:00Z', display_title: 'NatPierce wait 1320 min' };
  assert.equal(timerWakeAt(run), Date.parse('2026-12-15T04:00:00Z'));
  assert.ok(Number.isNaN(timerWakeAt({ created_at: run.created_at, display_title: 'other' })));
});
