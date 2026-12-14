const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { parseSiteTime, parseSiteStatus, buildState, isDue, validateRenewal, recordSiteSchedule, readState } = require('../scripts/schedule');

test('website China time plus five minutes is converted to UTC', () => {
  const state = buildState({ siteNextEligibleAt: '2026-12-03 18:00:00' }, 'status_only');
  assert.equal(state.scheduledAt, '2026-12-03T10:05:00.000Z');
  assert.equal(isDue(state, Date.parse('2026-12-03T10:04:59Z')), false);
  assert.equal(isDue(state, Date.parse('2026-12-03T10:05:00Z')), true);
});

test('a missed tick stays due, so the next tick can recover', () => {
  const state = { siteNextEligibleAt: '2026-12-03 18:00:00' };
  assert.equal(isDue(state, Date.parse('2026-12-03T12:30:00Z')), true);
});

test('next target uses the website time, not the last execution plus 24 hours', () => {
  const now = new Date('2026-12-02T11:21:40Z');
  const state = buildState({ siteNextEligibleAt: '2026-12-03 18:00:00' }, 'success', {}, now);
  assert.equal(state.scheduledAt, '2026-12-03T10:05:00.000Z');
  assert.notEqual(Date.parse(state.scheduledAt), now.getTime() + 86400000);
});

test('invalid website dates fail rather than guessing a next execution', () => {
  for (const date of ['', '未知', '2026-02-30 18:00:00', '2026-12-03 25:00:00']) {
    assert.throws(() => parseSiteTime(date));
  }
});

test('dates that cross midnight retain the correct day', () => {
  const state = buildState({ siteNextEligibleAt: '2026-12-03 23:58:00' }, 'success');
  assert.equal(state.scheduledAt, '2026-12-03T16:03:00.000Z');
});

test('a status query does not claim a new successful check-in', () => {
  const previous = { lastSuccessfulCheckinAt: '2026-12-02T11:21:40Z' };
  const state = buildState({ siteNextEligibleAt: '2026-12-03 18:00:00' }, 'status_only', previous);
  assert.equal(state.lastSuccessfulCheckinAt, previous.lastSuccessfulCheckinAt);
  assert.equal(state.lastOutcome, 'status_only');
});

test('reads times from visible site text', () => {
  assert.deepEqual(parseSiteStatus('服务到期时间：2026-12-03 20:00:00\n下次可签到时间：2026-12-03 18:00:00'), {
    serviceExpiresAt: '2026-12-03 20:00:00', siteNextEligibleAt: '2026-12-03 18:00:00',
  });
});

test('an expired account without an old expiry must still show two new times', () => {
  const before = { siteNextEligibleAt: '2026-12-14 10:00:00', serviceExpiresAt: '' };
  const after = { siteNextEligibleAt: '2026-12-15 13:00:00', serviceExpiresAt: '2026-12-15 15:00:00' };
  const now = Date.parse('2026-12-14T06:17:31Z');
  validateRenewal(before, after, now);
  for (const changed of [{ serviceExpiresAt: '' }, { serviceExpiresAt: after.siteNextEligibleAt },
    { siteNextEligibleAt: before.siteNextEligibleAt }, { siteNextEligibleAt: '2026-12-14 11:00:00' }]) {
    assert.throws(() => validateRenewal(before, { ...after, ...changed }, now));
  }
});

test('a stale refusal is a retry, not a valid new plan', () => {
  const now = new Date('2026-12-14T06:17:31Z');
  assert.throws(() => buildState({ siteNextEligibleAt: '2026-12-14 10:00:00' }, 'not_due', {}, now));
});

test('a valid site refresh can repair malformed local JSON', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkin-state-'));
  const file = path.join(dir, 'state.json');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  fs.writeFileSync(file, '{');
  recordSiteSchedule({ siteNextEligibleAt: '2026-12-15 13:00:00' }, 'status_only', file);
  assert.equal(readState(file).scheduledAt, '2026-12-15T05:05:00.000Z');
});
