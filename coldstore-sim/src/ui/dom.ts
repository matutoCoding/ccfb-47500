/** 极简 DOM 构造工具，避免引入框架 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | EventListener> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, val] of Object.entries(attrs)) {
    if (typeof val === 'function') {
      el.addEventListener(k.replace(/^on/, '').toLowerCase(), val as EventListener);
    } else if (k === 'value' || k === 'checked') {
      (el as unknown as Record<string, unknown>)[k] = val;
    } else if (k === 'dataset') {
      Object.assign(el.dataset, val);
    } else {
      el.setAttribute(k, String(val));
    }
  }
  for (const child of children) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(el: HTMLElement): void {
  el.replaceChildren();
}

export function toast(msg: string, ms = 2200): void {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

export function numField(
  label: string,
  value: number,
  onChange: (v: number) => void,
  opts: { min?: number; max?: number; step?: number; suffix?: string } = {}
): HTMLElement {
  const input = h('input', {
    type: 'number',
    value: String(value),
    ...(opts.min != null ? { min: String(opts.min) } : {}),
    ...(opts.max != null ? { max: String(opts.max) } : {}),
    step: String(opts.step ?? 0.1)
  }) as HTMLInputElement;
  input.addEventListener('change', () => {
    const v = parseFloat(input.value);
    if (!Number.isNaN(v)) onChange(v);
  });
  return h('div', { class: 'field' }, h('label', {}, label + (opts.suffix ? `（${opts.suffix}）` : '')), input);
}

export function selectField<T extends string>(
  label: string,
  value: T,
  options: [T, string][],
  onChange: (v: T) => void
): HTMLElement {
  const sel = h('select', {},
    ...options.map(([v, text]) =>
      h('option', { value: v, ...(v === value ? { selected: true } : {}) }, text)
    )
  ) as HTMLSelectElement;
  sel.addEventListener('change', () => onChange(sel.value as T));
  return h('div', { class: 'field' }, h('label', {}, label), sel);
}

/** 纯 Canvas 折线图（无依赖） */
export function lineChart(
  canvas: HTMLCanvasElement,
  series: { points: { x: number; y: number }[]; color: string; label: string }[],
  opts: { xLabel?: string; yLabel?: string; xMin?: number; xMax?: number; yMin?: number; yMax?: number } = {}
): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = hgt * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, hgt);

  const padL = 52, padR = 14, padT = 28, padB = 36;
  const plotW = w - padL - padR;
  const plotH = hgt - padT - padB;

  const allX = series.flatMap((s) => s.points.map((p) => p.x));
  const allY = series.flatMap((s) => s.points.map((p) => p.y));
  if (allX.length === 0) return;
  const xMin = opts.xMin ?? Math.min(...allX);
  const xMax = opts.xMax ?? Math.max(...allX, xMin + 1);
  const yMin = opts.yMin ?? Math.min(...allY);
  const yMax = opts.yMax ?? Math.max(...allY, yMin + 1);

  ctx.strokeStyle = '#2a3a58';
  ctx.fillStyle = '#8ba0bf';
  ctx.font = '11px system-ui';
  ctx.lineWidth = 1;

  // 网格 + 刻度
  for (let g = 0; g <= 4; g++) {
    const yy = padT + (plotH * g) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, yy);
    ctx.lineTo(padL + plotW, yy);
    ctx.stroke();
    const val = yMax - ((yMax - yMin) * g) / 4;
    ctx.fillText(val.toFixed(2), 6, yy + 4);
  }
  for (let g = 0; g <= 5; g++) {
    const xx = padL + (plotW * g) / 5;
    const val = xMin + ((xMax - xMin) * g) / 5;
    ctx.fillText(val.toFixed(0), xx - 8, hgt - 12);
  }

  const px = (x: number) => padL + ((x - xMin) / Math.max(1e-9, xMax - xMin)) * plotW;
  const py = (y: number) => padT + (1 - (y - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

  for (const s of series) {
    if (s.points.length < 2) continue;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    s.points.forEach((p, i) => {
      const x = px(p.x);
      const y = py(p.y);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  // 图例
  series.forEach((s, i) => {
    const lx = padL + i * 130;
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, 8, 18, 4);
    ctx.fillStyle = '#dbe6f5';
    ctx.fillText(s.label, lx + 24, 13);
  });
  if (opts.xLabel) {
    ctx.fillStyle = '#8ba0bf';
    ctx.fillText(opts.xLabel, padL + plotW / 2 - 20, hgt - 2);
  }
}

export function barChart(
  canvas: HTMLCanvasElement,
  bars: { label: string; value: number; color: string }[],
  opts: { yLabel?: string } = {}
): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = hgt * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, hgt);
  if (bars.length === 0) return;

  const padL = 52, padR = 14, padT = 16, padB = 46;
  const plotW = w - padL - padR;
  const plotH = hgt - padT - padB;
  const yMax = Math.max(...bars.map((b) => b.value)) * 1.15;
  ctx.strokeStyle = '#2a3a58';
  ctx.fillStyle = '#8ba0bf';
  ctx.font = '11px system-ui';

  for (let g = 0; g <= 4; g++) {
    const yy = padT + (plotH * g) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, yy);
    ctx.lineTo(padL + plotW, yy);
    ctx.stroke();
    ctx.fillText((yMax * (1 - g / 4)).toFixed(1), 8, yy + 4);
  }

  const bw = Math.min(70, (plotW / bars.length) * 0.62);
  bars.forEach((b, i) => {
    const cx = padL + (plotW * (i + 0.5)) / bars.length;
    const bh = (b.value / yMax) * plotH;
    ctx.fillStyle = b.color;
    ctx.fillRect(cx - bw / 2, padT + plotH - bh, bw, bh);
    ctx.fillStyle = '#dbe6f5';
    ctx.font = 'bold 12px system-ui';
    ctx.fillText(b.value.toFixed(2), cx - 14, padT + plotH - bh - 6);
    ctx.fillStyle = '#8ba0bf';
    ctx.font = '11px system-ui';
    const label = b.label.length > 10 ? b.label.slice(0, 9) + '…' : b.label;
    ctx.fillText(label, cx - 30, hgt - 16);
  });
  if (opts.yLabel) {
    ctx.save();
    ctx.fillStyle = '#8ba0bf';
    ctx.translate(12, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(opts.yLabel, -20, 0);
    ctx.restore();
  }
}
