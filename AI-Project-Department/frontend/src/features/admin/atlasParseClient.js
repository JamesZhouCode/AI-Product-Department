// 解析 Worker 客户端：解析在后台线程跑，主线程保持可交互并显示进度。
// Worker 不可用（老浏览器 / 打包环境异常）时抛错，由调用方回退到主线程解析。
export function parseWorkerSupported() {
  return typeof Worker !== 'undefined' && typeof URL !== 'undefined';
}

/**
 * 在 Worker 中逐个解析上传文件。
 * uploads: [{ name, buffer }]
 * onProgress: ({ index, total, name }) => void
 * 返回: [{ name, recognized, data, summary }]
 */
export function parseUploadsInWorker(uploads, industry, { onProgress } = {}) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./atlasParseWorker.js', import.meta.url), { type: 'module' });
    } catch (error) {
      // 后台线程不可用（打包/浏览器限制/OOM）→ 由调用方回退主线程解析。
      console.warn('[atlas] 解析线程不可用，回退主线程：', error?.message || error);
      reject(error);
      return;
    }
    const finish = (fn, value) => {
      worker.terminate();
      fn(value);
    };
    worker.addEventListener('message', (event) => {
      const message = event.data || {};
      if (message.type === 'progress') {
        onProgress?.({ index: message.index, total: message.total, name: message.name });
        return;
      }
      if (message.type === 'error') {
        console.warn('[atlas] 解析线程报错：', message.error);
        finish(reject, new Error(message.error || '解析线程异常'));
        return;
      }
      if (message.type === 'done') finish(resolve, message.results || []);
    });
    worker.addEventListener('error', (event) => {
      console.warn('[atlas] 解析线程异常：', event?.message);
      finish(reject, new Error(event?.message || '解析线程异常'));
    });
    // 注意：不能 transfer buffer —— 原件还要用于后端落库与 IndexedDB 归档。
    worker.postMessage({
      industry,
      files: uploads.map((upload) => ({ name: upload.name, buffer: upload.buffer })),
    });
  });
}
