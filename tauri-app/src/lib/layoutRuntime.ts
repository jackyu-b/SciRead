/**
 * Lazy ONNX Runtime Web (WASM) layout detector manager backed by a dedicated Web Worker.
 * Never loaded unless the user has installed the optional component AND runs Text mode.
 */

import { api } from "./ipc";
import {
  PP_DOCLAYOUT_S_KEY,
  type LayoutBox,
  type LayoutDetector,
} from "./layoutFusion";

let worker: Worker | null = null;
let initPromise: Promise<void> | null = null;
let seq = 0;
const pending = new Map<
  number,
  { resolve: (val: unknown) => void; reject: (err: Error) => void }
>();

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("../workers/layout.worker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (ev: MessageEvent) => {
    const msg = ev.data;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.type === "error") {
      entry.reject(new Error(msg.message || "版面分析推理失败"));
    } else {
      entry.resolve(msg);
    }
  };
  worker.onerror = (ev) => {
    const err = new Error(ev.message || "版面分析 Web Worker 异常");
    for (const [, p] of pending) p.reject(err);
    pending.clear();
    worker?.terminate();
    worker = null;
    initPromise = null;
  };
  return worker;
}

export function disposeLayoutWorker(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  initPromise = null;
  pending.clear();
}

async function ensureInitialized(): Promise<Worker> {
  const w = ensureWorker();
  if (!initPromise) {
    initPromise = (async () => {
      const [ortJsBytes, wasmMjsBytes, wasmBytes, modelBytes] = await Promise.all([
        api.readLayoutAsset("ort.wasm.min.mjs"),
        api.readLayoutAsset("ort-wasm-simd-threaded.mjs"),
        api.readLayoutAsset("ort-wasm-simd-threaded.wasm"),
        api.readLayoutAsset("pp-doclayout-s.onnx"),
      ]);
      const id = ++seq;
      await new Promise<void>((resolve, reject) => {
        pending.set(id, { resolve: () => resolve(), reject });
        w.postMessage(
          { type: "init", id, ortJsBytes, wasmMjsBytes, wasmBytes, modelBytes },
          [ortJsBytes, wasmMjsBytes, wasmBytes, modelBytes],
        );
      });
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  await initPromise;
  return w;
}

export const ppDocLayoutSDetector: LayoutDetector = {
  key: PP_DOCLAYOUT_S_KEY,
  async detect(
    rgba: Uint8ClampedArray,
    imgW: number,
    imgH: number,
    pageW: number,
    pageH: number,
  ): Promise<{ boxes: LayoutBox[]; inferMs: number }> {
    const w = await ensureInitialized();
    const id = ++seq;
    const msg = (await new Promise<{ boxes: LayoutBox[]; inferMs: number }>(
      (resolve, reject) => {
        pending.set(id, { resolve: (v) => resolve(v as { boxes: LayoutBox[]; inferMs: number }), reject });
        w.postMessage(
          {
            type: "detect",
            id,
            rgba,
            imgW,
            imgH,
            pageW,
            pageH,
            scoreThreshold: 0.4,
          },
          [rgba.buffer],
        );
      },
    ));
    return msg;
  },
};
