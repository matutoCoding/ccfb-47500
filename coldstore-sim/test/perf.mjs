// 帧率与旋转交互实测：RAF 帧率分布、拖动旋转、大网格（C 库）压力测试
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME,
  args: ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--no-sandbox']
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });

// 在页面里挂 RAF 采样器
await page.addInitScript(() => {
  window.__frames = [];
  let last = performance.now();
  function tick(now) {
    const dt = now - last;
    last = now;
    window.__frames.push(dt);
    if (window.__frames.length > 500) window.__frames.shift();
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
});

await page.goto(BASE + '#/airflow', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);

const stats = async (label) => {
  const r = await page.evaluate(() => {
    const dts = window.__frames.slice(-120);
    const fps = dts.map((d) => 1000 / d);
    const avg = fps.reduce((a, b) => a + b, 0) / fps.length;
    const sorted = [...fps].sort((a, b) => a - b);
    return {
      avg: Math.round(avg),
      p10: Math.round(sorted[Math.floor(sorted.length * 0.1)]),
      min: Math.round(sorted[0]),
      hudFps: document.querySelector('#hud-fps')?.textContent,
      samples: dts.length
    };
  });
  console.log(`${label}: 平均 ${r.avg} FPS, P10 ${r.p10}, 最低 ${r.min}, HUD=${r.hudFps}`);
  return r;
};

await stats('A 库静态（22×12×15）');

// 模拟持续拖动旋转 3 秒
const box = await page.locator('canvas.webgpu').boundingBox();
await page.mouse.move(box.x + 400, box.y + 400);
await page.mouse.down();
for (let i = 0; i < 30; i++) {
  await page.mouse.move(box.x + 400 + i * 8, box.y + 400 + Math.sin(i / 3) * 30);
  await page.waitForTimeout(100);
}
await page.mouse.up();
const rotating = await stats('A 库旋转中');

// 切到最大的 C 库（30×18×10，网格最密）做压力测试
await page.locator('.wh-selector select').selectOption({ index: 2 });
await page.waitForTimeout(3000);
await stats('C 库静态（最大网格 30×18×10 库房）');

// C 库旋转
await page.mouse.move(box.x + 400, box.y + 400);
await page.mouse.down();
for (let i = 0; i < 30; i++) {
  await page.mouse.move(box.x + 400 + i * 8, box.y + 400 + Math.cos(i / 3) * 30);
  await page.waitForTimeout(100);
}
await page.mouse.up();
const cRotating = await stats('C 库旋转中');

const pass = rotating.avg >= 40 && cRotating.avg >= 40;
console.log(`\n帧率验收（旋转 ≥40 FPS）: ${pass ? 'PASS' : 'FAIL'}（A库旋转 ${rotating.avg} / C库旋转 ${cRotating.avg}）`);
await browser.close();
process.exit(pass ? 0 : 1);
