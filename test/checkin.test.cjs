const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const schedule = require('../scripts/schedule');
const source = fs.readFileSync(path.join(__dirname, '..', 'checkin.js'), 'utf8');

async function run({ mode = 'checkin', missingCredentials = false, loginFails = false, allowed = true, callback = false, updated = true, updateAfter = 1, apiCode = 200 } = {}) {
  const now = new Date(allowed ? '2026-12-03T10:05:00Z' : '2026-12-03T09:00:00Z');
  const logs = [];
  const saved = [];
  let clicks = 0, apiCalls = 0, preflights = 0, refreshes = 0, responseHandler;
  const page = {
    setUserAgent: async () => {}, setViewport: async () => {}, goto: async () => {},
    waitForSelector: async () => {}, focus: async () => {}, keyboard: { type: async () => {} },
    waitForFunction: async () => { if (loginFails) throw new Error('timeout'); },
    url: () => 'https://www.natpierce.cn/pc/index/index.html',
    reload: async () => { refreshes++; },
    on: (_event, handler) => { responseHandler = handler; },
    click: async selector => {
      clicks++;
      if (selector === '#qiandao' && callback) {
        apiCalls++;
        responseHandler({ request: () => ({ method: () => 'POST' }), url: () => 'https://www.natpierce.cn/pc/sign/qiandao.html', json: async () => ({ code: apiCode, message: '签到成功' }) });
      }
    },
    evaluate: async fn => {
      const body = String(fn);
      if (body.includes('document.body.innerText')) return refreshes >= updateAfter && updated
        ? '服务到期时间：2026-12-04 19:00:00\n下次可签到时间：2026-12-04 17:00:00'
        : '服务到期时间：2026-12-03 20:00:00\n下次可签到时间：2026-12-03 18:00:00';
      if (body.includes('qiandao_bf.html')) { preflights++; return allowed ? { code: 200 } : { code: 400, message: '服务尚未到期，无需签到' }; }
      if (body.includes('qiandao.html')) { apiCalls++; return { code: apiCode, message: 'test' }; }
      if (body.includes('yidun_bg-img')) return {};
      if (body.includes('innerText')) return '签到';
      throw new Error('Unexpected evaluate');
    },
  };
  const processStub = { env: missingCredentials ? {} : { NATPIERCE_USERNAME: 'test', NATPIERCE_PASSWORD: 'test', CHECKIN_MODE: mode } };
  const context = {
    require(name) {
      if (name === 'puppeteer') return { launch: async () => ({ newPage: async () => page, close: async () => {} }) };
      if (name === './scripts/schedule') return {
        ...schedule,
        validateRenewal: (before, after) => schedule.validateRenewal(before, after, now.getTime()),
        recordSiteSchedule: (...args) => {
          const state = schedule.buildState(...args, {}, now);
          saved.push(args);
          return state;
        },
      };
      return require(name);
    },
    process: processStub, URL, __dirname: path.join(__dirname, '..'),
    console: { log: (...args) => logs.push(args.join(' ')), error: (...args) => logs.push(args.join(' ')) },
    setTimeout: fn => fn(),
  };
  await vm.runInNewContext(source, context);
  return { code: processStub.exitCode || 0, logs: logs.join('\n'), saved, clicks, apiCalls, preflights, refreshes };
}

test('status mode reads the website without attempting check-in', async () => {
  const r = await run({ mode: 'status' });
  assert.equal(r.code, 0); assert.equal(r.apiCalls, 0); assert.equal(r.preflights, 0);
  assert.equal(r.saved[0][1], 'status_only');
});

test('website refusal is explicitly not a successful check-in', async () => {
  const r = await run({ allowed: false });
  assert.equal(r.code, 2); assert.equal(r.apiCalls, 0); assert.equal(r.clicks, 1);
  assert.equal(r.saved[0][1], 'not_due'); assert.match(r.logs, /CHECKIN_RESULT: 未签到/);
});

test('website callback result prevents a duplicate API submission', async () => {
  const r = await run({ callback: true });
  assert.equal(r.code, 0); assert.equal(r.apiCalls, 1); assert.equal(r.saved[0][1], 'success');
  assert.equal(r.saved[0][0].siteNextEligibleAt, '2026-12-04 17:00:00');
});

test('successful API response with unchanged expiry is not accepted as proof', async () => {
  const r = await run({ updated: false });
  assert.equal(r.code, 1); assert.equal(r.saved.length, 0); assert.match(r.logs, /不能确认签到已生效/);
});

test('late status update retries only the page read', async () => {
  const r = await run({ callback: true, updateAfter: 3 });
  assert.equal(r.code, 0);
  assert.equal(r.refreshes, 3);
  assert.equal(r.apiCalls, 1);
  assert.equal(r.saved[0][1], 'success');
});

test('API failure does not overwrite the pending schedule', async () => {
  const r = await run({ apiCode: 500 });
  assert.equal(r.code, 1); assert.equal(r.saved.length, 0);
});

test('missing credentials or failed login stops before check-in', async () => {
  for (const options of [{ missingCredentials: true }, { loginFails: true }]) {
    const r = await run(options);
    assert.equal(r.code, 1); assert.equal(r.apiCalls, 0); assert.equal(r.saved.length, 0);
  }
});
