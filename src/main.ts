import './styles.css';
import { initStore } from './state/store.ts';
import { mountApp } from './ui/app.ts';

async function main() {
  const root = document.getElementById('app');
  if (!root) throw new Error('#app 根节点缺失');
  try {
    await initStore();
  } catch (err) {
    root.innerHTML = `<div class="fatal">IndexedDB 初始化失败：${(err as Error).message}</div>`;
    return;
  }
  mountApp(root);
}

void main();
