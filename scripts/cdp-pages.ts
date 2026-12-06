// 主应用六页面运行时验证：逐页切换，捕获控制台错误与未捕获异常
const base = 'http://127.0.0.1:9333';
const pageUrl = 'http://127.0.0.1:5210/';

const target = await (await fetch(`${base}/json/new?${encodeURIComponent(pageUrl)}`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const errors = [];
const send = (method: string, params = {}) => new Promise((r) => {
  const mid = ++id;
  pending.set(mid, r);
  ws.send(JSON.stringify({ id: mid, method, params }));
});
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push('EXCEPTION: ' + (msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text));
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push('CONSOLE.ERROR: ' + JSON.stringify(msg.params.args.map((a: unknown) =>
      (a as { text?: string; value?: unknown; description?: string }).description ??
      (a as { text?: string }).text ??
      (a as { value?: unknown }).value)));
  }
};
await new Promise((r) => ws.addEventListener('open', r));
await send('Runtime.enable');
await send('Page.enable');

const evalJs = async (expr: string) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r?.result?.value;
};

// 等 IndexedDB 预置 + 首屏
await new Promise((r) => setTimeout(r, 2500));
const pages = ['warehouse', 'rack', 'fan', 'airflow', 'frost', 'scheme'];
const report: Record<string, unknown> = {};
for (const p of pages) {
  // 点击对应导航
  await evalJs(`[...document.querySelectorAll('.nav-item')].find(b=>b.textContent.includes(${JSON.stringify(
    { warehouse: '库房', rack: '货架', fan: '冷风机', airflow: '气流', frost: '结霜', scheme: '方案' }[p],
  )}))?.click()`);
  await new Promise((r) => setTimeout(r, p === 'airflow' ? 4000 : 1200));
  report[p] = await evalJs(`({
    hasContent: document.querySelector('.page')?.children.length > 0,
    heading: document.querySelector('.page h2')?.textContent ?? null,
    cards: document.querySelectorAll('.card').length,
    buttons: document.querySelectorAll('button').length,
  })`);
}
// 检查 IndexedDB 三座库房
const dbCount = await evalJs(`new Promise(res => {
  const req = indexedDB.open('coldstore-sim-db');
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('storehouses', 'readonly');
    const g = tx.objectStore('storehouses').getAll();
    g.onsuccess = () => res(g.result.length);
  };
})`);

const result = { verdict: errors.length === 0 ? 'PASS' : 'FAIL', pages: report, indexedDbWarehouses: dbCount, errors: errors.slice(0, 10) };
console.log(JSON.stringify(result, null, 2));
ws.close();
if (result.verdict !== 'PASS') process.exit(1);
process.exit(0);
