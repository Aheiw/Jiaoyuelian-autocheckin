// checkin.js - 皎月连自动签到
const puppeteer = require('puppeteer');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { execSync } = require('child_process');
const { parseSiteStatus, validateRenewal, recordSiteSchedule } = require('./scripts/schedule');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function readRenewal(page, before) {
  // 网站可能先返回成功，再更新页面。只重读状态，不重复提交。
  for (const wait of [1000, 3000, 6000]) {
    await delay(wait);
    try {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
      await delay(2000);
      const after = parseSiteStatus(await page.evaluate(() => document.body.innerText));
      validateRenewal(before, after);
      return after;
    } catch (error) {
      console.log(`等待网站更新签到时间：${error.message}`);
    }
  }
  throw new Error('网站返回成功，刷新后仍不能确认签到已生效');
}

function downloadImage(url, filepath) {
  return new Promise((resolve, reject) => {
    if (!url) return resolve();
    const protocol = url.startsWith('https') ? https : http;
    protocol.get(url, (res) => {
      const file = fs.createWriteStream(filepath);
      res.pipe(file);
      file.on('finish', () => { file.close(); resolve(); });
    }).on('error', reject);
  });
}

function solveWithOpenCV(bgPath, jigPath) {
  const result = execSync(`python3 ${__dirname}/solve_slider.py "${bgPath}" "${jigPath}"`);
  return parseInt(result.toString().trim());
}

async function autoCheckIn() {
  let browser;
  let checkinResult = '';
  let outcome = 'error';
  let siteStatus = {};

  try {
    const USERNAME = process.env.NATPIERCE_USERNAME;
    const PASSWORD = process.env.NATPIERCE_PASSWORD;
    if (!USERNAME || !PASSWORD) {
      throw new Error('缺少 NATPIERCE_USERNAME 或 NATPIERCE_PASSWORD，请检查 GitHub Actions Secrets 的名称和值');
    }

    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
    });
    const page = await browser.newPage();

    // 设置User-Agent和视口
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');
    await page.setViewport({ width: 1280, height: 720 });

    console.log('登录中...');
    await page.goto('https://www.natpierce.cn/pc/login/login.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await delay(2000);

    await page.waitForSelector('input[placeholder="请输入手机号或邮箱"]', { timeout: 30000 });
    await page.waitForSelector('input[placeholder="请输入密码"]', { timeout: 30000 });

    await page.focus('input[placeholder="请输入手机号或邮箱"]');
    await page.keyboard.type(USERNAME);
    await page.focus('input[placeholder="请输入密码"]');
    await page.keyboard.type(PASSWORD);
    await page.click('div.login_btn');

    console.log('等待登录完成...');
    await delay(3000);

    // 检查登录后的URL
    try {
      await page.waitForFunction(() => window.location.href.includes('natpierce.cn') && !window.location.href.includes('login'), { timeout: 30000 });
    } catch (e) {
      throw new Error('登录失败：仍停留在登录页，请检查账号密码或网站登录验证');
    }
    console.log(`当前URL: ${page.url()}`);

    console.log('进入签到页...');
    if (!page.url().includes('sign')) {
      await page.goto('https://www.natpierce.cn/pc/sign/index.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    }
    await delay(2000);

    siteStatus = parseSiteStatus(await page.evaluate(() => document.body.innerText));
    console.log(`网站下次允许签到：${siteStatus.siteNextEligibleAt || '未读取到'}（北京时间）`);
    console.log(`网站服务到期：${siteStatus.serviceExpiresAt || '未读取到'}（北京时间）`);
    if (process.env.CHECKIN_MODE === 'status') {
      outcome = 'status_only';
      checkinResult = `只读取状态，未签到。下次可签到时间: ${siteStatus.siteNextEligibleAt}`;
      return;
    }

    // 询问网站自身是否允许签到；不设置本地 24 小时冷却期。
    const preflight = await page.evaluate(() => new Promise((resolve, reject) => {
      $.ajax({ url: '/pc/sign/qiandao_bf.html', method: 'POST', data: {}, dataType: 'json', timeout: 20000 })
        .done(resolve)
        .fail((_xhr, status) => reject(new Error(`网站签到检查请求失败: ${status}`)));
    }));
    console.log('网站签到检查:', JSON.stringify(preflight));
    if (Number(preflight.code) !== 200) {
      outcome = preflight.message?.includes('服务尚未到期') ? 'not_due' : 'error';
      checkinResult = `未签到：${preflight.message || '网站未允许签到'}。下次可签到时间: ${siteStatus.siteNextEligibleAt}`;
      process.exitCode = outcome === 'not_due' ? 2 : 1;
      return;
    }

    // 等待签到按钮（最多重试5次，每次失败后刷新页面）
    const maxRetries = 5;
    let selectorFound = false;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(`尝试查找签到按钮 (第 ${attempt}/${maxRetries} 次)...`);
        await page.waitForSelector('#qiandao', { timeout: 30000 });
        selectorFound = true;
        console.log('签到按钮已找到！');
        break;
      } catch (e) {
        console.log(`第 ${attempt} 次未找到签到按钮: ${e.message}`);
        if (attempt < maxRetries) {
          console.log('刷新页面后重试...');
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
          await delay(3000);
        }
      }
    }

    if (!selectorFound) {
      throw new Error(`等待签到按钮失败：已重试 ${maxRetries} 次`);
    }

    // 检查按钮状态
    const buttonText = await page.evaluate(() => document.querySelector('#qiandao')?.innerText);
    console.log(`按钮文本: ${buttonText}`);

    // 验证码回调可能已经完成签到，保留实际返回，避免再提交一次。
    let observedSignResult;
    page.on('response', response => {
      if (!observedSignResult && response.request().method() === 'POST' && new URL(response.url()).pathname === '/pc/sign/qiandao.html') {
        observedSignResult = response.json().then(value => ({ value }), error => ({ error }));
      }
    });

    console.log('点击签到按钮...');
    await page.click('#qiandao');
    await delay(5000);

    // 检查是否需要验证码
    const images = await page.evaluate(() => {
      const bg = document.querySelector('img.yidun_bg-img');
      const jig = document.querySelector('img.yidun_jigsaw');
      return { bg: bg?.src, jig: jig?.src };
    });

    if (images.bg && images.jig) {
      console.log('检测到验证码，解决中...');
      await downloadImage(images.bg, '/tmp/captcha_bg.jpg');
      await downloadImage(images.jig, '/tmp/captcha_jig.png');

      const offset = solveWithOpenCV('/tmp/captcha_bg.jpg', '/tmp/captcha_jig.png');
      console.log('计算偏移:', offset);

      const slider = await page.$('.yidun_slider');
      if (slider) {
        const box = await slider.boundingBox();
        console.log('拖动滑块...');
        await page.mouse.move(box.x + box.width/2, box.y + box.height/2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width/2 + offset, box.y + box.height/2, { steps: 30 });
        await page.mouse.up();
      }

      await delay(3000);
    }

    // 调用签到API
    let result;
    if (observedSignResult) {
      const observed = await observedSignResult;
      if (observed.error) throw observed.error;
      result = observed.value;
      console.log('使用网站回调的签到结果，不重复提交。');
    } else {
      console.log('调用签到API...');
      result = await page.evaluate(() => new Promise((resolve, reject) => {
        $.ajax({ url: '/pc/sign/qiandao.html', method: 'POST', data: {}, dataType: 'json', timeout: 20000 })
          .done(resolve)
          .fail((_xhr, status) => reject(new Error(`签到请求失败: ${status}`)));
      }));
    }

    console.log('API返回:', JSON.stringify(result));

    if (Number(result.code) === 200) {
      siteStatus = await readRenewal(page, siteStatus);
      outcome = 'success';
      checkinResult = `签到成功！下次可签到时间: ${siteStatus.siteNextEligibleAt}，服务到期时间: ${siteStatus.serviceExpiresAt}`;
      console.log('签到成功!');
    } else if (result.message && result.message.includes('服务尚未到期')) {
      siteStatus = parseSiteStatus(await page.evaluate(() => document.body.innerText));
      outcome = 'not_due';
      checkinResult = `未签到：${result.message}，下次可签到时间: ${siteStatus.siteNextEligibleAt}`;
      process.exitCode = 2;
    } else {
      checkinResult = `签到失败: ${JSON.stringify(result)}`;
      console.log('签到失败:', result);
      process.exitCode = 1;
    }

  } catch (error) {
    outcome = 'error';
    checkinResult = `签到出错: ${error.message}`;
    console.error('错误:', error.message);
    process.exitCode = 1;
  } finally {
    if (browser) {
      try { await browser.close(); } catch (error) { console.error('关闭浏览器失败:', error.message); }
    }
    if (['success', 'not_due', 'status_only'].includes(outcome)) {
      try {
        const state = recordSiteSchedule(siteStatus, outcome);
        console.log(`下次执行目标（网站允许时间 + 5 分钟）：${state.scheduledAt}`);
      } catch (error) {
        outcome = 'error';
        checkinResult += `；保存下一次计划失败: ${error.message}`;
        process.exitCode = 1;
      }
    }
    console.log(`CHECKIN_STATUS: ${outcome}`);
    // 即使提前结束，也输出结果供 workflow 提取。
    console.log(`CHECKIN_RESULT: ${checkinResult}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `本次结果：${checkinResult}\n\n结果类型：\`${outcome}\`\n\n网站下次允许时间：${siteStatus.siteNextEligibleAt || '未读取到'}（北京时间）\n\n下一次执行目标为网站允许时间 + 5 分钟；GitHub 调度可能延迟，后续检查会补跑。\n`);
    }
  }
}

autoCheckIn();
