// 通过 CDP 驱动无头 Chrome 跑 GPU 冒烟测试并取回页面内 JSON 结果
const base = 'http://127.0.0.1:9333';

async function main() {
  // 新建标签页
  const target = await (await fetch(`${base}/json/new?http://127.0.0.1:5210/gpu-smoke.html`, {
    method: 'PUT',
  })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const logs = [];
  const send = (method, params = {}) => new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });

  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg.result);
      pending.delete(msg.id);
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map((a: { value?: unknown }) =>
        typeof a.value === 'string' ? a.value : JSON.stringify(a.value)).join(' ');
      logs.push(text);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      logs.push('EXCEPTION: ' + JSON.stringify(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text));
    }
    if (msg.method === 'Log.entryAdded') {
      logs.push(`LOG[${msg.params.entry.level}]: ${msg.params.entry.text}`);
    }
  };

  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  // 让设备上的未捕获错误（含 WebGPU 校验）冒泡到控制台
  await send('Runtime.evaluate', {
    expression: `window.addEventListener('unhandledrejection', e => console.log('UNHANDLED_REJECTION', e.reason?.stack ?? e.reason));`,
  });

  // 轮询页面上的 __smokeResult（冒烟脚本约需 10-30s）
  const deadline = Date.now() + 120000;
  let result = null;
  while (Date.now() < deadline) {
    const r = await send('Runtime.evaluate', {
      expression: 'window.__smokeResult ? JSON.stringify(window.__smokeResult) : ""',
      returnByValue: true,
    });
    const val = r?.result?.value;
    if (val) { result = JSON.parse(val); break; }
    await new Promise((r) => setTimeout(r, 1000));
  }

  console.log('--- console logs ---');
  console.log(logs.join('\n'));
  console.log('--- result ---');
  console.log(JSON.stringify(result, null, 2));
  if (!result || result.verdict !== 'PASS') process.exit(1);
  ws.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
