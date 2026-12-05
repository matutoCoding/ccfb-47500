// 无头冒烟测试：WebGPU 初始化、页面渲染、结霜单调性、IndexedDB 落库
// 用法：先启动 vite dev，再 node test/smoke.mjs
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME,
  args: [
    '--enable-unsafe-webgpu',
    '--enable-unsafe-swiftshader',
    '--disable-gpu-sandbox',
    '--no-sandbox'
  ]
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + e.message));

try {
  // 1. WebGPU 可用性
  await page.goto(BASE + '#/airflow', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  const gpuInfo = await page.evaluate(async () => {
    if (!navigator.gpu) return { hasGpu: false };
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { hasGpu: true, adapter: false };
    const device = await adapter.requestDevice();
    return { hasGpu: true, adapter: true, device: !!device };
  });
  check('WebGPU 适配器与设备', gpuInfo.hasGpu && gpuInfo.adapter && gpuInfo.device, JSON.stringify(gpuInfo));

  // 2. 气流页：画布 + 帧率 HUD
  const fpsText = await page.locator('#hud-fps').textContent().catch(() => '');
  const fps = parseInt((fpsText ?? '').replace(/[^0-9]/g, ''), 10);
  check('气流页渲染并输出帧率', fps > 0, `HUD=${fpsText}`);

  // 3. 无 GPU 致命错误（WebGPU 初始化失败提示不应出现）
  const gpuFatal = await page.locator('.gpu-error').count();
  check('气流页无 WebGPU 致命错误', gpuFatal === 0);

  // 4. 跑 5 秒后检查风速场是否被驱动（最大风速 > 0）
  await page.waitForTimeout(5000);
  const speedText = await page.locator('#hud-speed').textContent();
  const speed = parseFloat((speedText ?? '').replace(/[^0-9.\-]/g, ''));
  check('风机驱动速度场（最大风速>0.1m/s）', speed > 0.1, `speed=${speedText}`);

  // 5. 温度场有读数
  const tempText = await page.locator('#hud-temp').textContent();
  check('温度场读回有数值', /-?\d+\.\d/.test(tempText ?? ''), tempText);

  // 6. 库房页
  await page.goto(BASE + '#/warehouse', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  check('库房页渲染', await page.locator('.side h2').first().textContent() !== null);

  // 7. 货架页
  await page.goto(BASE + '#/rack', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const rackStats = await page.locator('.stat .v').first().textContent();
  check('货架页统计输出', /\d/.test(rackStats ?? ''), rackStats);

  // 8. 风机页
  await page.goto(BASE + '#/fan', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const fanBlocks = await page.locator('.fan-block').count();
  check('风机页风机块渲染', fanBlocks >= 1, `${fanBlocks} 台`);

  // 9. 开门页：开门交互
  await page.goto(BASE + '#/door', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: /开启库门/ }).click();
  await page.waitForTimeout(800);
  const doorState = await page.locator('#door-state').textContent();
  check('开门交互状态切换', doorState === '开启', doorState);

  // 10. 结霜页：单调性校验徽章 + 速率表
  await page.goto(BASE + '#/frost', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  const badge = await page.locator('.badge').first().textContent();
  check('结霜速率湿度单调性校验通过', /单调递增/.test(badge ?? ''), badge);
  const sweepRows = await page.locator('tbody tr').count();
  check('湿度扫描 8 档全部输出', sweepRows === 8, `${sweepRows} 行`);

  // 11. 方案页：三座库房对比
  await page.goto(BASE + '#/scheme', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  const schemeRows = await page.locator('tbody tr').count();
  check('方案对比覆盖三座测试库房', schemeRows === 3, `${schemeRows} 行`);

  // 12. IndexedDB 落库验证
  const dbNames = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  check('IndexedDB 数据库创建', dbNames.includes('coldstore-sim-db'), dbNames.join(','));
  const stored = await page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('coldstore-sim-db');
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('warehouses', 'readonly');
      const getAll = tx.objectStore('warehouses').getAll();
      getAll.onsuccess = () => resolve(getAll.result.length);
    };
  }));
  check('三座测试库房已持久化', stored === 3, `${stored} 条`);

  // 13. 控制台无错误
  const serious = consoleErrors.filter((e) => !/GPU stall|favicon/.test(e));
  check('浏览器控制台无错误', serious.length === 0, serious.slice(0, 3).join(' | '));
} catch (e) {
  check('测试执行异常', false, e.message);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
