// 极简 DOM 构造助手与表单控件
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | EventListener> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else {
      el.setAttribute(k, String(v));
    }
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function field(
  label: string,
  input: HTMLElement,
  hint?: string,
): HTMLDivElement {
  return h('div', { class: 'field' },
    h('label', {}, label),
    input,
    hint ? h('small', { class: 'hint' }, hint) : null,
  );
}

export function numberInput(value: number, step = 1, onChange?: (v: number) => void): HTMLInputElement {
  const el = h('input', { type: 'number', step: String(step), value: String(value) }) as HTMLInputElement;
  if (onChange) el.addEventListener('change', () => onChange(Number(el.value)));
  return el;
}

export function slider(
  value: number, min: number, max: number, step: number,
  unit: string, onChange: (v: number) => void,
): HTMLDivElement {
  const out = h('output', {}, `${value}${unit}`);
  const input = h('input', {
    type: 'range', min: String(min), max: String(max), step: String(step), value: String(value),
  }) as HTMLInputElement;
  input.addEventListener('input', () => {
    const v = Number(input.value);
    out.textContent = `${v}${unit}`;
    onChange(v);
  });
  return h('div', { class: 'slider' }, input, out);
}

export function select<T extends string>(
  value: T, options: [T, string][], onChange: (v: T) => void,
): HTMLSelectElement {
  const el = h('select', {},
    ...options.map(([v, label]) =>
      h('option', { value: v, ...(v === value ? { selected: true } : {}) }, label)),
  ) as HTMLSelectElement;
  el.addEventListener('change', () => onChange(el.value as T));
  return el;
}

export function button(label: string, onClick: EventListener, primary = false): HTMLButtonElement {
  return h('button', { class: primary ? 'btn primary' : 'btn', onClick }, label);
}

/** 轻量折线图（Canvas 2D） */
export function lineChart(
  series: { name: string; color: string; points: { x: number; y: number }[] }[],
  opts: { xLabel: string; yLabel: string; height?: number } = { xLabel: '', yLabel: '' },
): HTMLCanvasElement {
  const canvas = h('canvas', { class: 'chart' }) as HTMLCanvasElement;
  canvas.height = opts.height ?? 220;
  const draw = () => {
    const dpr = devicePixelRatio || 1;
    const w = canvas.clientWidth || 600;
    canvas.width = w * dpr;
    canvas.height = (opts.height ?? 220) * dpr;
    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const W = w;
    const H = opts.height ?? 220;
    ctx.clearRect(0, 0, W, H);
    const padL = 48; const padB = 30; const padT = 14; const padR = 12;
    const allX = series.flatMap((s) => s.points.map((p) => p.x));
    const allY = series.flatMap((s) => s.points.map((p) => p.y));
    if (allX.length === 0) return;
    const xMin = Math.min(...allX); const xMax = Math.max(...allX) || 1;
    const yMin = Math.min(0, ...allY); const yMax = Math.max(...allY) || 1;
    const px = (x: number) => padL + ((x - xMin) / (xMax - xMin || 1)) * (W - padL - padR);
    const py = (y: number) => padT + (1 - (y - yMin) / (yMax - yMin || 1)) * (H - padT - padB);

    ctx.strokeStyle = '#2a3550'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT); ctx.lineTo(padL, H - padB); ctx.lineTo(W - padR, H - padB);
    ctx.stroke();
    ctx.fillStyle = '#8ea0c0'; ctx.font = '11px system-ui';
    for (let g = 0; g <= 4; g++) {
      const yv = yMin + ((yMax - yMin) * g) / 4;
      ctx.fillText(yv.toFixed(1), 4, py(yv) + 3);
      ctx.strokeStyle = '#1d2740';
      ctx.beginPath(); ctx.moveTo(padL, py(yv)); ctx.lineTo(W - padR, py(yv)); ctx.stroke();
    }
    ctx.fillText(`${xMin}`, padL, H - 10);
    ctx.fillText(`${xMax.toFixed(0)}`, W - padR - 24, H - 10);
    ctx.fillText(opts.yLabel, 4, padT + 4);
    ctx.fillText(opts.xLabel, W - padR - 60, H - 10);

    series.forEach((s) => {
      if (s.points.length < 2) return;
      ctx.strokeStyle = s.color; ctx.lineWidth = 2;
      ctx.beginPath();
      s.points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(px(p.x), py(p.y));
        else ctx.lineTo(px(p.x), py(p.y));
      });
      ctx.stroke();
    });
    series.forEach((s, i) => {
      ctx.fillStyle = s.color;
      ctx.fillRect(padL + i * 120, H - padB + 10, 10, 3);
      ctx.fillStyle = '#aebbd4';
      ctx.fillText(s.name, padL + i * 120 + 14, H - padB + 14);
    });
  };
  requestAnimationFrame(draw);
  return canvas;
}

export function statCard(label: string, value: string, tone: 'normal' | 'warn' | 'good' = 'normal'): HTMLDivElement {
  return h('div', { class: `stat ${tone}` },
    h('div', { class: 'stat-label' }, label),
    h('div', { class: 'stat-value' }, value),
  );
}
