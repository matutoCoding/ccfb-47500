// IndexedDB 方案存储（手写 Promise 封装，无第三方依赖）
import type { Storehouse } from '../types.ts';

const DB_NAME = 'coldstore-sim-db';
const DB_VERSION = 1;
const STORE = 'storehouses';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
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
}

function tx<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const schemeStore = {
  async getAll(): Promise<Storehouse[]> {
    const db = await openDb();
    try {
      return await tx(db, 'readonly', (s) => s.getAll() as IDBRequest<Storehouse[]>);
    } finally {
      db.close();
    }
  },

  async get(id: string): Promise<Storehouse | undefined> {
    const db = await openDb();
    try {
      return await tx(db, 'readonly', (s) => s.get(id) as IDBRequest<Storehouse | undefined>);
    } finally {
      db.close();
    }
  },

  async put(scheme: Storehouse): Promise<void> {
    const db = await openDb();
    try {
      await tx(db, 'readwrite', (s) => s.put({ ...scheme, updatedAt: Date.now() }));
    } finally {
      db.close();
    }
  },

  async bulkPut(schemes: Storehouse[]): Promise<void> {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const t = db.transaction(STORE, 'readwrite');
        const store = t.objectStore(STORE);
        for (const s of schemes) store.put({ ...s, updatedAt: Date.now() });
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  },

  async remove(id: string): Promise<void> {
    const db = await openDb();
    try {
      await tx(db, 'readwrite', (s) => s.delete(id));
    } finally {
      db.close();
    }
  },
};
