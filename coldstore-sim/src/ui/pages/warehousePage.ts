import type { Warehouse } from '../../types';
import { store } from '../../store';
import { clear, h, numField, selectField, toast } from '../dom';
import { SimSession } from '../../sim/simController';

/** 库房页面：尺寸/保温/库门编辑 + 简单 3D 预览 */
export function renderWarehousePage(root: HTMLElement): void {
  const wh = store.current;
  clear(root);
  if (!wh) {
    root.append(h('div', { class: 'empty' }, '请先在左侧选择或新建库房'));
    return;
  }

  const draft: Warehouse = structuredClone(wh);
  let session: SimSession | null = null;

  const side = h('div', { class: 'side wide' });
  const stage = h('div', { class: 'stage' });
  const canvas = h('canvas', { class: 'webgpu' }) as HTMLCanvasElement;
  const wrap = h('div', { class: 'canvas-wrap' }, canvas,
    h('div', { class: 'hud' },
      h('span', { class: 'chip' }, '库房几何预览（实时参数）')
    )
  );
  stage.append(wrap);

  const persist = async (): Promise<void> => {
    draft.updatedAt = Date.now();
    await store.save(draft);
    toast('库房参数已保存到 IndexedDB');
  };

  const rebuildPreview = (): void => {
    session?.stop();
    session = new SimSession(canvas, draft);
    session.subSteps = 1;
    session.start().catch((e: Error) => {
      wrap.replaceChildren(h('div', { class: 'gpu-error' },
        h('strong', {}, 'WebGPU 不可用：'), document.createTextNode(e.message)));
    });
  };

  // ---- 表单 ----
  side.append(h('h2', {}, '库房几何与保温'));
  side.append(numField('长（X，m）', draft.length, (v) => { draft.length = v; }, { min: 5, max: 60 }));
  side.append(numField('宽（Z，m）', draft.width, (v) => { draft.width = v; }, { min: 5, max: 40 }));
  side.append(numField('高（Y，m）', draft.height, (v) => { draft.height = v; }, { min: 3, max: 15 }));
  side.append(numField('保温层厚度（m）', draft.insulationThickness, (v) => { draft.insulationThickness = v; }, { min: 0.05, max: 0.4, step: 0.01 }));
  side.append(numField('保温导热系数', draft.insulationK, (v) => { draft.insulationK = v; }, { min: 0.01, max: 0.06, step: 0.001 }));
  side.append(numField('库温设定（℃）', draft.setTempC, (v) => { draft.setTempC = v; }, { min: -40, max: 5 }));
  side.append(numField('库内相对湿度（%）', draft.humidityRH, (v) => { draft.humidityRH = v; }, { min: 30, max: 100 }));
  side.append(numField('货位报警温度（℃）', draft.alarmTempC, (v) => { draft.alarmTempC = v; }, { min: -40, max: 10 }));

  side.append(h('h2', {}, '库门'));
  side.append(selectField('门所在墙面', draft.door.wall,
    [['x-', 'X− 端墙'], ['x+', 'X+ 端墙'], ['z-', 'Z− 侧墙'], ['z+', 'Z+ 侧墙']],
    (v) => { draft.door.wall = v; }));
  side.append(numField('门宽（m）', draft.door.width, (v) => { draft.door.width = v; }, { min: 1, max: 5 }));
  side.append(numField('门高（m）', draft.door.height, (v) => { draft.door.height = v; }, { min: 2, max: 4.5 }));
  side.append(numField('门中心位置（m）', draft.door.center, (v) => { draft.door.center = v; }));
  side.append(numField('外界温度（℃）', draft.door.outsideTempC, (v) => { draft.door.outsideTempC = v; }));
  side.append(numField('外界湿度（%）', draft.door.outsideRH, (v) => { draft.door.outsideRH = v; }, { min: 20, max: 100 }));

  side.append(h('h2', {}, '库房名称'));
  const nameInput = h('input', { value: draft.name }) as HTMLInputElement;
  nameInput.addEventListener('change', () => { draft.name = nameInput.value; });
  side.append(h('div', { class: 'field' }, h('label', {}, '名称'), nameInput));

  side.append(h('div', { class: 'btn-row' },
    h('button', {
      class: 'primary',
      onclick: () => { void persist(); }
    }, '保存参数'),
    h('button', {
      onclick: () => {
        Object.assign(draft, structuredClone(wh));
        toast('已还原为已保存值');
        rebuildPreview();
      }
    }, '重置'),
    h('button', {
      class: 'danger',
      onclick: () => {
        if (confirm(`确认删除库房「${wh.name}」？`)) {
          void store.remove(wh.id).then(() => toast('已删除'));
        }
      }
    }, '删除库房')
  ));

  root.append(side, stage);
  rebuildPreview();

  (root as unknown as { cleanup?: () => void }).cleanup = () => session?.stop();
}
