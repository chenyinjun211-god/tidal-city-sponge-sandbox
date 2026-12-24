// ============================================================
// 关键帧自动截图 + 浏览器控制台检查
// 用法：node scripts/shot.mjs
// 会自动启动 vite dev（127.0.0.1:5173），用系统 Chrome 无头模式
// 访问 5 个 ?shot= 模式，收集 console / pageerror / 失败请求，
// 运行 3 次确定性自检，并把 5 张 1600×1000 PNG 写入 shots/。
// ============================================================
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SHOTS_DIR = resolve(ROOT, 'shots');
const PORT = 5173;
const BASE = `http://127.0.0.1:${PORT}/`;
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : ''
].filter(Boolean);

const SHOTS = [
  { mode: 'panorama', file: '01-城市全景.png' },
  { mode: 'rain', file: '02-降雨状态.png' },
  { mode: 'flood', file: '03-积水状态.png' },
  { mode: 'after', file: '04-干预后状态.png' },
  { mode: 'compare', file: '05-干预前后分屏对比.png' }
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* 未启动，继续轮询 */
    }
    await sleep(400);
  }
  throw new Error(`开发服务器在 ${timeoutMs}ms 内未就绪：${url}`);
}

function startDevServer() {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const child = spawn(npmCmd, ['run', 'dev'], {
    cwd: ROOT,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => process.stdout.write(`[vite] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[vite-err] ${d}`));
  return child;
}

async function main() {
  mkdirSync(SHOTS_DIR, { recursive: true });

  const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chromePath) {
    console.error('未找到系统 Chrome，请确认安装路径，或设置 PUPPETEER_EXECUTABLE_PATH。');
    process.exit(2);
  }
  console.log('使用 Chrome：', chromePath);

  const server = startDevServer();
  let browser;
  const problems = [];
  const externalRequests = [];

  try {
    await waitForServer(BASE);

    browser = await puppeteer.launch({
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || chromePath,
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--window-size=1600,1000',
        '--disable-dev-shm-usage'
      ],
      defaultViewport: { width: 1600, height: 1000, deviceScaleFactor: 1 }
    });

    const page = await browser.newPage();
    const consoleMessages = [];

    page.on('console', (msg) => {
      const text = `[${msg.type()}] ${msg.text()}`;
      consoleMessages.push(text);
      if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      problems.push(`pageerror: ${err.stack || err.message}`);
    });
    page.on('requestfailed', (req) => {
      problems.push(`requestfailed: ${req.url()} ${req.failure()?.errorText ?? ''}`);
    });
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1') &&
        !url.startsWith('http://localhost') &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:') &&
        !url.startsWith('devtools:')
      ) {
        externalRequests.push(url);
      }
    });

    // ---- 先在全景页跑确定性自检与基础就绪检查 ----
    console.log('\n=== 打开全景页并运行自检 ===');
    await page.goto(`${BASE}?shot=panorama`, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForFunction('window.__APP_READY__ === true', { timeout: 15000 });
    await page.waitForFunction('window.__SHOT_READY__ === true', { timeout: 45000 });

    const selfcheck = await page.evaluate(() => window.__runSelfCheck?.());
    if (!selfcheck || selfcheck.ok !== true) {
      problems.push(`确定性自检失败：${JSON.stringify(selfcheck)}`);
    } else {
      console.log('确定性自检通过：3 次运行 checksum 一致 ->', selfcheck.runs[0].checksum);
    }
    await sleep(1500);

    // 全景截图直接在当前页完成
    const panoPath = resolve(SHOTS_DIR, SHOTS[0].file);
    await page.screenshot({ path: panoPath });
    console.log('已保存', panoPath);

    // ---- 其余 4 个关键帧 ----
    for (const shot of SHOTS.slice(1)) {
      console.log(`\n=== 拍摄 ${shot.file}（?shot=${shot.mode}）===`);
      await page.goto(`${BASE}?shot=${shot.mode}`, { waitUntil: 'networkidle0', timeout: 60000 });
      await page.waitForFunction('window.__APP_READY__ === true', { timeout: 15000 });
      const shotError = await page
        .waitForFunction(
          'window.__SHOT_READY__ === true || typeof window.__SHOT_ERROR__ === "string"',
          { timeout: 45000 }
        )
        .then(() => page.evaluate(() => window.__SHOT_ERROR__ || null));
      if (shotError) {
        problems.push(`截图模式 ${shot.mode} 初始化出错：${shotError}`);
      }
      await sleep(1600); // 等待 SwiftShader 多帧渲染稳定
      const outPath = resolve(SHOTS_DIR, shot.file);
      await page.screenshot({ path: outPath });
      console.log('已保存', outPath);
    }

    writeFileSync(resolve(SHOTS_DIR, 'console-log.txt'), consoleMessages.join('\n'), 'utf8');

    if (externalRequests.length) {
      problems.push(`发现外部网络请求（要求零外部资产）：\n  ${[...new Set(externalRequests)].join('\n  ')}`);
    }
  } catch (err) {
    problems.push(`截图脚本异常：${err.stack || err.message}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill();
    // Windows 下确保子进程树退出
    if (process.platform === 'win32') {
      try {
        spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        /* ignore */
      }
    }
  }

  console.log('\n================ 控制台检查结果 ================');
  if (problems.length) {
    console.error(`发现 ${problems.length} 个问题：`);
    for (const p of problems) console.error(' -', p);
    process.exit(1);
  }
  console.log('✅ 零 console.error / 零 pageerror / 零失败请求 / 零外部请求 / 自检通过');
  console.log('✅ 5 张关键帧已输出到 shots/');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
