// WebGPU 设备初始化与能力探测
export interface GpuContext {
  device: GPUDevice;
  adapter: GPUAdapter;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
}

export async function initWebGPU(canvas: HTMLCanvasElement): Promise<GpuContext> {
  if (!('gpu' in navigator)) {
    throw new Error('当前浏览器不支持 WebGPU，请使用 Chrome/Edge 113+ 或桌面版 Safari');
  }
  const adapter = await navigator.gpu.requestAdapter({
    powerPreference: 'high-performance',
  });
  if (!adapter) throw new Error('未找到可用 GPU 适配器');
  const device = await adapter.requestDevice({
    requiredLimits: {
      // LBM 内核需要 9 个存储缓冲（含出风面格簇），申请放宽到上限
      maxStorageBuffersPerShaderStage: Math.min(
        16,
        adapter.limits.maxStorageBuffersPerShaderStage,
      ),
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
    },
  });
  device.lost.then((info) => {
    console.error('WebGPU device lost:', info.message);
  });
  device.addEventListener('uncapturederror', ((e: Event) => {
    const err = (e as GPUUncapturedErrorEvent).error;
    console.error('WebGPU validation error:', err?.message ?? String(err));
  }) as EventListener);
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('无法获取 WebGPU canvas context');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  return { device, adapter, context, format };
}

export function webgpuSupportSummary(adapter: GPUAdapter): string {
  const info = adapter.info;
  const parts = [info.vendor, info.architecture, info.description].filter(Boolean);
  return parts.join(' · ') || '独立/集成 GPU';
}
