// 全局应用状态（发布订阅，无框架）
import { presetWarehouses } from '../core/presets.ts';
import type { Storehouse } from '../types.ts';
import { schemeStore } from '../storage/indexeddb.ts';

export type PageId = 'warehouse' | 'rack' | 'fan' | 'airflow' | 'frost' | 'scheme';

export interface AppState {
  page: PageId;
  schemes: Storehouse[];
  activeId: string;
  gpuAvailable: boolean;
  gpuError: string | null;
}

type Listener = (s: AppState) => void;

const state: AppState = {
  page: 'warehouse',
  schemes: [],
  activeId: '',
  gpuAvailable: typeof navigator !== 'undefined' && 'gpu' in navigator,
  gpuError: null,
};

const listeners = new Set<Listener>();

export function getState(): AppState {
  return state;
}

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn({ ...state });
}

export async function initStore(): Promise<void> {
  const existing = await schemeStore.getAll();
  if (existing.length === 0) {
    const presets = presetWarehouses();
    await schemeStore.bulkPut(presets);
    state.schemes = presets;
  } else {
    state.schemes = existing;
  }
  state.activeId = state.schemes[0]?.id ?? '';
  emit();
}

export function activeScheme(): Storehouse {
  const s = state.schemes.find((x) => x.id === state.activeId) ?? state.schemes[0];
  if (!s) throw new Error('没有可用库房方案');
  return structuredClone(s);
}

export function setPage(page: PageId) {
  state.page = page;
  emit();
}

export function setActive(id: string) {
  state.activeId = id;
  emit();
}

export async function saveScheme(scheme: Storehouse) {
  await schemeStore.put(scheme);
  const idx = state.schemes.findIndex((x) => x.id === scheme.id);
  if (idx >= 0) state.schemes[idx] = scheme;
  else state.schemes.push(scheme);
  state.activeId = scheme.id;
  emit();
}

export async function deleteScheme(id: string) {
  await schemeStore.remove(id);
  state.schemes = state.schemes.filter((x) => x.id !== id);
  if (state.activeId === id) state.activeId = state.schemes[0]?.id ?? '';
  emit();
}

export function newScheme(): Storehouse {
  const base = activeScheme();
  const clone = structuredClone(base);
  clone.id = `wh-${Date.now().toString(36)}`;
  clone.name = `${base.name}（副本）`;
  clone.note = '由现有方案复制，请调整参数后保存';
  return clone;
}
