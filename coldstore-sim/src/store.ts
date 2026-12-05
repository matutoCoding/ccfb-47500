import type { Warehouse } from './types';
import { storage } from './data/storage';

/** 极简全局状态 + 订阅 */
class AppStore {
  warehouses: Warehouse[] = [];
  currentId: string | null = null;
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  async load(): Promise<void> {
    this.warehouses = await storage.ensureSeeded();
    if (!this.currentId && this.warehouses[0]) this.currentId = this.warehouses[0].id;
    this.emit();
  }

  get current(): Warehouse | undefined {
    return this.warehouses.find((w) => w.id === this.currentId);
  }

  select(id: string): void {
    this.currentId = id;
    this.emit();
  }

  async save(wh: Warehouse): Promise<void> {
    await storage.put(wh);
    const idx = this.warehouses.findIndex((w) => w.id === wh.id);
    if (idx >= 0) this.warehouses[idx] = wh;
    else this.warehouses.push(wh);
    this.currentId = wh.id;
    this.emit();
  }

  async remove(id: string): Promise<void> {
    await storage.remove(id);
    this.warehouses = this.warehouses.filter((w) => w.id !== id);
    if (this.currentId === id) this.currentId = this.warehouses[0]?.id ?? null;
    this.emit();
  }

  async duplicate(id: string): Promise<Warehouse | undefined> {
    const src = this.warehouses.find((w) => w.id === id);
    if (!src) return undefined;
    const copy: Warehouse = {
      ...structuredClone(src),
      id: `wh-${Date.now().toString(36)}`,
      name: `${src.name}（副本）`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      fans: src.fans.map((f) => ({ ...f, id: `fan-${Date.now().toString(36)}-${Math.round(performance.now())}` }))
    };
    await storage.put(copy);
    this.warehouses.push(copy);
    this.emit();
    return copy;
  }
}

export const store = new AppStore();
