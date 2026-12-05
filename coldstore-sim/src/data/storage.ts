import type { Warehouse } from '../types';
import { createSeedWarehouses } from '../data/seedWarehouses';

const DB_NAME = 'coldstore-sim-db';
const DB_VERSION = 1;
const STORE = 'warehouses';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = run(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

export const storage = {
  async list(): Promise<Warehouse[]> {
    const rows = await tx('readonly', (s) => s.getAll() as IDBRequest<Warehouse[]>);
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  },

  async get(id: string): Promise<Warehouse | undefined> {
    return tx('readonly', (s) => s.get(id) as IDBRequest<Warehouse | undefined>);
  },

  async put(warehouse: Warehouse): Promise<void> {
    await tx('readwrite', (s) => s.put({ ...warehouse, updatedAt: Date.now() }));
  },

  async remove(id: string): Promise<void> {
    await tx('readwrite', (s) => s.delete(id));
  },

  /** 首次启动时写入三座测试库房；已存在数据则跳过 */
  async ensureSeeded(): Promise<Warehouse[]> {
    const existing = await this.list();
    if (existing.length > 0) return existing;
    const seeds = createSeedWarehouses();
    for (const wh of seeds) {
      await this.put(wh);
    }
    return seeds;
  }
};
