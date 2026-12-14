const fs = require('node:fs');
const path = require('node:path');

const statePath = process.env.CHECKIN_STATE_FILE || path.join(__dirname, '..', 'checkin-state.json');
const FIVE_MINUTES = 5 * 60 * 1000;

function parseSiteTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    throw new Error('网站的下次可签到时间格式无效');
  }
  const timestamp = Date.parse(value.replace(' ', 'T') + '+08:00');
  if (!Number.isFinite(timestamp) || new Date(timestamp + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ') !== value) {
    throw new Error('网站的下次可签到时间无效');
  }
  return timestamp;
}

function parseSiteStatus(text) {
  const match = label => text.match(new RegExp(label + '[：:]\\s*(\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}:\\d{2})'))?.[1].replace(/\s+/, ' ') || '';
  return { siteNextEligibleAt: match('下次可签到时间'), serviceExpiresAt: match('服务到期时间') };
}

function targetTime(state) {
  return parseSiteTime(state.siteNextEligibleAt) + FIVE_MINUTES;
}

function validateRenewal(before, after, now = Date.now()) {
  const next = parseSiteTime(after.siteNextEligibleAt);
  const expires = parseSiteTime(after.serviceExpiresAt);
  if (next <= now || expires <= next ||
      (before.siteNextEligibleAt && next <= parseSiteTime(before.siteNextEligibleAt)) ||
      (before.serviceExpiresAt && expires <= parseSiteTime(before.serviceExpiresAt))) {
    throw new Error('网站时间未更新，不能确认签到已生效');
  }
}

function buildState(siteStatus, outcome, previous = {}, now = new Date()) {
  const scheduledAt = new Date(targetTime(siteStatus)).toISOString();
  if (outcome === 'not_due' && targetTime(siteStatus) <= now.getTime()) {
    throw new Error('网站尚未允许签到，未获取到新的计划时间');
  }
  return {
    version: 1,
    ...siteStatus,
    scheduledAt,
    lastCheckedAt: now.toISOString(),
    lastOutcome: outcome,
    lastSuccessfulCheckinAt: outcome === 'success' ? now.toISOString() : previous.lastSuccessfulCheckinAt || null,
  };
}

function readState(file = statePath) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function recordSiteSchedule(siteStatus, outcome, file = statePath) {
  let previous = {};
  try {
    previous = readState(file) || {};
  } catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error;
  }
  const state = buildState(siteStatus, outcome, previous);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2) + '\n');
  fs.renameSync(`${file}.tmp`, file);
  return state;
}

function isDue(state, now = Date.now()) {
  // Recalculate from the website value, so a stale or corrupt saved target cannot delay a check-in.
  return now >= targetTime(state);
}

function gate() {
  let due = process.env.FORCE_CHECKIN === 'true';
  let state;
  try {
    state = readState();
    due ||= isDue(state);
  } catch (error) {
    // Missing state is bootstrapped by reading the website, without guessing a 24-hour interval.
    console.log(`需要从网站重新读取签到计划：${error.message}`);
    due = true;
  }
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `due=${due}\n`);
  console.log(due ? '执行网站检查。' : `尚未到计划时间。下次执行目标：${new Date(targetTime(state)).toISOString()}（网站允许时间 + 5 分钟）`);
  if (!due && process.env.GITHUB_STEP_SUMMARY) {
    const target = new Date(targetTime(state) + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `本次只检查计划，未登录、未签到。\n\n网站允许时间：${state.siteNextEligibleAt}（北京时间）\n\n下次执行目标：${target}（北京时间，网站允许时间 + 5 分钟）\n`);
  }
}

if (require.main === module) gate();
module.exports = { parseSiteTime, parseSiteStatus, targetTime, validateRenewal, buildState, readState, recordSiteSchedule, isDue };
