const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { readState, targetTime } = require('./schedule');

const intervals = [1320, 720, 360, 120, 60, 30, 10, 5];

function chooseWait(target, now, failed) {
  const remaining = (target - now) / 60000;
  if (failed || !Number.isFinite(remaining)) return 30;
  if (remaining <= 0) return 5;
  return intervals.find(minutes => minutes <= remaining) || 5;
}

function timerWakeAt(run) {
  const match = run.display_title?.match(/^NatPierce wait (\d+) min$/);
  const created = Date.parse(run.created_at);
  if (!match || !Number.isFinite(created)) return NaN;
  return created + Number(match[1]) * 60000;
}

function armTimer(api, now = Date.now(), failed = process.env.CHECK_FAILED === 'true') {
  const workflow = `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/checkin-timer.yml`;
  let target;
  try {
    target = targetTime(readState());
  } catch {
    console.log('计划缺失或无效，稍后重新同步网站。');
  }
  const desiredWake = Number.isFinite(target) && !failed ? target : now + 30 * 60000;
  const { workflow_runs: runs } = api(`${workflow}/runs?branch=main&per_page=30`);
  // Keep an already-pending wake-up only when it will not miss the current plan
  // (or the shorter retry). Environment timers may overlap after a correction.
  const pending = runs
    .filter(run => ['waiting', 'pending', 'queued', 'requested'].includes(run.status))
    .map(run => ({ run, wakeAt: timerWakeAt(run) }))
    .filter(item => Number.isFinite(item.wakeAt) && item.wakeAt <= desiredWake + 2 * 60000)
    .sort((a, b) => a.wakeAt - b.wakeAt)[0]?.run;
  if (pending) return `已有等待中的唤醒任务 ${pending.html_url}`;

  const minutes = chooseWait(target, now, failed);
  api(`${workflow}/dispatches`, { ref: 'main', inputs: { minutes: String(minutes) } });
  return `已安排 ${minutes} 分钟后重新检查最新计划。`;
}

function githubApi(endpoint, body) {
  const args = ['api', endpoint];
  if (body) args.push('--method', 'POST', '--input', '-');
  const output = execFileSync('gh', args, { input: JSON.stringify(body), encoding: 'utf8' });
  return output ? JSON.parse(output) : null;
}

if (require.main === module) {
  const message = armTimer(githubApi);
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
}

module.exports = { armTimer, chooseWait, timerWakeAt, intervals };
