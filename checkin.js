// checkin.js - 皎月连自动签到
const puppeteer = require('puppeteer');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { execSync } = require('child_process');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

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
    
    // 网站使用北京时间；尚未到可签到时间时正常结束，避免重复提交。
    const signPageText = await page.evaluate(() => document.body.innerText);
    const scheduledTime = signPageText.match(/下次可签到时间[：:]\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/);
    if (scheduledTime && Date.parse(scheduledTime[1].replace(/\s+/, 'T') + '+08:00') > Date.now()) {
      checkinResult = `尚未到可签到时间，下次可签到时间: ${scheduledTime[1]}`;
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
    console.log('调用签到API...');
    const result = await page.evaluate(() => {
      return new Promise((resolve) => {
        $.post('/pc/sign/qiandao.html', {}, function(t) { resolve(t); }, 'json');
      });
    });
    
    console.log('API返回:', JSON.stringify(result));
    
    // 签到成功后刷新页面获取最新的下次可签到时间
    if (result.code === 200) {
      console.log('签到成功，刷新页面获取最新时间...');
      await delay(1000);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
      await delay(2000);
    }
    
    // 获取最终状态
    const finalContent = await page.content();
    const nextTimeMatch = finalContent.match(/下次可签到时间[：:]\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/);
    const nextTime = nextTimeMatch ? nextTimeMatch[1] : '未知';
    
    if (result.code === 200) {
      checkinResult = `签到成功！下次可签到时间: ${nextTime}`;
      console.log('签到成功!');
    } else if (result.message && result.message.includes('服务尚未到期')) {
      checkinResult = `${result.message}，下次可签到时间: ${nextTime}`;
      console.log('服务尚未到期');
    } else {
      checkinResult = `签到失败: ${JSON.stringify(result)}`;
      console.log('签到失败:', result);
      process.exitCode = 1;
    }
    
  } catch (error) {
    checkinResult = `签到出错: ${error.message}`;
    console.error('错误:', error.message);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    // 即使提前结束，也输出结果供 workflow 提取。
    console.log(`CHECKIN_RESULT: ${checkinResult}`);
  }
}

autoCheckIn();
