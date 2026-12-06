// GPU 冒烟测试：真实 WebGPU 设备上验证 LBM 内核编译、步进、回读与渲染帧率
import { initWebGPU, webgpuSupportSummary } from './gpu/device.ts';
import { presetWarehouses } from './core/presets.ts';
import { SimController } from './sim/SimController.ts';
import { SceneRenderer } from './render/SceneRenderer.ts';

interface CaseResult {
  name: string;
  grid: string;
  cells: number;
  finite: boolean;
  avgSpeed: number;
  maxSpeed: number;
  avgTemp: number;
  cargo: number;
  overLimit: number;
  heatDifferentiates: boolean;
  arrows: number;
  doorWorks: boolean;
  fps: number;
  error?: string;
}

function assertFinite(arr: Float32Array | undefined): boolean {
  if (!arr || !(arr.buffer instanceof ArrayBuffer)) {
    throw new TypeError(`assertFinite: 输入不是 Float32Array（${typeof arr}）`);
  }
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) return false;
  }
  return true;
}

async function main() {
  const out = document.getElementById('result')!;
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const results: CaseResult[] = [];
  const t0 = performance.now();

  const gpu = await initWebGPU(canvas);
  const adapterLine = webgpuSupportSummary(gpu.adapter);

  for (const scheme of presetWarehouses()) {
    const name = scheme.name;
    try {
      const sim = new SimController(gpu.device, scheme, 0.5);
      // 1) 常规步进 40 格子步
      sim.solver.step(40, false);
      let snap = await sim.snapshot(4);
      const finite = assertFinite(snap.temperature) && assertFinite(snap.velocity);
      // 2) 开门侵入再步进 20 步
      sim.setDoor(true, 2);
      sim.solver.step(20, true);
      const doorSnap = await sim.snapshot(4);
      const doorWorks = doorSnap.stats.avgTemp >= snap.stats.avgTemp - 0.5;
      sim.setDoor(false);
      // 2.5) 长时间积热：货物内热源使死角货位升温，验证超标标红链路
      sim.solver.step(360, false);
      const heatSnap = await sim.snapshot(4);
      const overLimitCount = heatSnap.cargo.filter((c) => c.overLimit).length;
      const heatDifferentiates = Math.max(...heatSnap.cargo.map((c) => c.tempC)) -
        Math.min(...heatSnap.cargo.map((c) => c.tempC)) > 0.5;

      // 3) 渲染 120 帧测 FPS
      const renderer = new SceneRenderer(
        gpu.device, gpu.context, gpu.format, canvas, sim.geo, scheme,
      );
      const cargoCount = renderer.writeCargoInstances(snap.cargo, scheme.cargoTempLimit);
      const fanCount = renderer.writeFanInstances();
      const lineCount = renderer.writeLines(renderer.buildStaticLines());
      const arrowCount = renderer.writeArrows(snap.arrows);
      const sliceCount = renderer.writeSlice(
        snap.temperature, 'y', 0.55, scheme.setTemp - 6, scheme.cargoTempLimit + 4,
      );
      const tFrame0 = performance.now();
      for (let f = 0; f < 120; f++) {
        renderer.render(canvas, cargoCount, fanCount, lineCount, arrowCount, sliceCount, {
          showVectors: true, showSlice: true, sliceAxis: 'y', slicePos: 0.55, showRacks: true,
        });
        // 旋转相机，验证交互路径
        renderer.getCamera().azimuth += 0.01;
      }
      await gpu.device.queue.onSubmittedWorkDone();
      const elapsed = performance.now() - tFrame0;
      const fps = 120000 / elapsed;
      renderer.dispose();
      sim.destroy();

      results.push({
        name,
        grid: `${sim.geo.nx}×${sim.geo.ny}×${sim.geo.nz}`,
        cells: sim.geo.nx * sim.geo.ny * sim.geo.nz,
        finite,
        avgSpeed: snap.stats.avgSpeed,
        maxSpeed: snap.stats.maxSpeed,
        avgTemp: snap.stats.avgTemp,
        cargo: snap.cargo.length,
        overLimit: overLimitCount,
        heatDifferentiates,
        arrows: snap.arrows.length,
        doorWorks,
        fps: Math.round(fps),
      });
    } catch (err) {
      results.push({
        name, grid: '-', cells: 0, finite: false, avgSpeed: 0, maxSpeed: 0, avgTemp: 0,
        cargo: 0, overLimit: 0, heatDifferentiates: false, arrows: 0, doorWorks: false, fps: 0,
        error: (err as Error).stack ?? (err as Error).message,
      });
    }
  }

  const allPass = results.every((r) =>
    !r.error && r.finite && r.doorWorks && r.heatDifferentiates && r.fps >= 40);
  const report = {
    verdict: allPass ? 'PASS' : 'FAIL',
    adapter: adapterLine,
    elapsedMs: Math.round(performance.now() - t0),
    cases: results,
  };
  out.textContent = JSON.stringify(report, null, 2);
  document.title = report.verdict;
  // 暴露给自动化轮询
  (window as unknown as Record<string, unknown>).__smokeResult = report;
  console.log('SMOKE_RESULT ' + JSON.stringify(report));
}

main().catch((err) => {
  const report = { verdict: 'FAIL', error: String(err?.stack ?? err) };
  document.getElementById('result')!.textContent = JSON.stringify(report, null, 2);
  document.title = 'FAIL';
  (window as unknown as Record<string, unknown>).__smokeResult = report;
});
