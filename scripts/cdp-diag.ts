// CDP 驱动 diag 页，抓 console 输出
const base = 'http://127.0.0.1:9333';
const pageUrl = process.argv[2] ?? 'http://127.0.0.1:5210/gpu-diag.html';

const target = await (await fetch(`${base}/json/new?${encodeURIComponent(pageUrl)}`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method: string, params = {}) => new Promise((r) => {
  const mid = ++id;
  pending.set(mid, r);
  ws.send(JSON.stringify({ id: mid, method, params }));
});
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
  if (msg.method === 'Runtime.consoleAPICalled') {
    console.log(msg.params.args.map((a: { value?: unknown }) =>
      typeof a.value === 'string' ? a.value : JSON.stringify(a.value)).join(' '));
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    console.log('EXCEPTION:', msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
  }
};
await new Promise((r) => ws.addEventListener('open', r));
await send('Runtime.enable');
await send('Page.enable');
const deadline = Date.now() + 60000;
while (Date.now() < deadline) {
  const r = await send('Runtime.evaluate', { expression: 'window.__diagDone === true' });
  if (r?.result?.value) break;
  await new Promise((r) => setTimeout(r, 500));
}
ws.close();
process.exit(0);
