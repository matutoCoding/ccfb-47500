// 货位温度分化与超标标红验证
import { initWebGPU } from './gpu/device.ts';
import { presetWarehouses } from './core/presets.ts';
import { SimController } from './sim/SimController.ts';
import { evaluateCargo } from './core/geometry.ts';

async function main() {
  const canvas = document.createElement('canvas');
  const gpu = await initWebGPU(canvas);
  const scheme = presetWarehouses()[0];
  const sim = new SimController(gpu.device, scheme, 0.5);
  // 跑较长时间让死角积热、冷风区降温分化
  sim.solver.step(400, false);
  await gpu.device.queue.onSubmittedWorkDone();
  const { temperature } = await sim.solver.readback();
  const cargo = evaluateCargo(sim.geo, temperature, scheme.cargoTempLimit);
  const temps = cargo.map((c) => c.tempC);
  console.log('货位温度 min', Math.min(...temps).toFixed(2), 'max', Math.max(...temps).toFixed(2),
    '限值', scheme.cargoTempLimit, '超标数', cargo.filter((c) => c.overLimit).length, '/', cargo.length);
  // 温度分桶
  const buckets: Record<number, number> = {};
  for (const t of temps) { const b = Math.round(t); buckets[b] = (buckets[b] || 0) + 1; }
  console.log('温度分布', JSON.stringify(buckets));
  console.log('DIAG_DONE');
  (window as unknown as Record<string, unknown>).__diagDone = true;
}
main().catch((e) => { console.log('DIAG_FAIL', e.stack ?? e); (window as unknown as Record<string, unknown>).__diagDone = true; });
