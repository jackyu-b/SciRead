/// <reference lib="webworker" />

interface InitMessage {
  type: "init";
  id: number;
  ortJsBytes: ArrayBuffer;
  wasmMjsBytes: ArrayBuffer;
  wasmBytes: ArrayBuffer;
  modelBytes: ArrayBuffer;
}

interface DetectMessage {
  type: "detect";
  id: number;
  rgba: Uint8ClampedArray;
  imgW: number;
  imgH: number;
  pageW: number;
  pageH: number;
  scoreThreshold: number;
}

type WorkerIn = InitMessage | DetectMessage;

const LABELS = [
  "paragraph_title",
  "image",
  "text",
  "number",
  "abstract",
  "content",
  "figure_title",
  "formula",
  "table",
  "table_title",
  "reference",
  "doc_title",
  "footnote",
  "header",
  "algorithm",
  "footer",
  "seal",
  "chart_title",
  "chart",
  "formula_number",
  "header_image",
  "footer_image",
  "aside_text",
];

const TARGET = 480;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

interface OrtModule {
  env: {
    wasm: {
      wasmPaths?: Record<string, string> | string;
      numThreads?: number;
      simd?: boolean;
      proxy?: boolean;
    };
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
  InferenceSession: {
    create: (
      buf: Uint8Array,
      opts: { executionProviders: string[]; graphOptimizationLevel: string },
    ) => Promise<{
      inputNames: string[];
      outputNames: string[];
      run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array | Int32Array; dims: number[] }>>;
    }>;
  };
}

let ortMod: OrtModule | null = null;
let session: Awaited<ReturnType<OrtModule["InferenceSession"]["create"]>> | null = null;

function preprocessRgbaToChw(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const out = new Float32Array(3 * TARGET * TARGET);
  const plane = TARGET * TARGET;
  const scaleX = w / TARGET;
  const scaleY = h / TARGET;

  for (let y = 0; y < TARGET; y++) {
    const sy = Math.min(h - 1, Math.floor(y * scaleY));
    const rowOff = sy * w;
    const yOff = y * TARGET;
    for (let x = 0; x < TARGET; x++) {
      const sx = Math.min(w - 1, Math.floor(x * scaleX));
      const p = (rowOff + sx) * 4;
      const idx = yOff + x;
      out[idx] = (rgba[p] / 255 - MEAN[0]) / STD[0];
      out[plane + idx] = (rgba[p + 1] / 255 - MEAN[1]) / STD[1];
      out[plane * 2 + idx] = (rgba[p + 2] / 255 - MEAN[2]) / STD[2];
    }
  }
  return out;
}

self.onmessage = async (ev: MessageEvent<WorkerIn>) => {
  const msg = ev.data;
  try {
    if (msg.type === "init") {
      const t0 = performance.now();
      const ortJsUrl = URL.createObjectURL(
        new Blob([msg.ortJsBytes], { type: "text/javascript" }),
      );
      const wasmMjsUrl = URL.createObjectURL(
        new Blob([msg.wasmMjsBytes], { type: "text/javascript" }),
      );
      const wasmUrl = URL.createObjectURL(
        new Blob([msg.wasmBytes], { type: "application/wasm" }),
      );

      ortMod = (await import(/* @vite-ignore */ ortJsUrl)) as OrtModule;
      ortMod.env.wasm.wasmPaths = {
        mjs: wasmMjsUrl,
        wasm: wasmUrl,
      };
      ortMod.env.wasm.numThreads = 1;
      ortMod.env.wasm.simd = true;
      ortMod.env.wasm.proxy = false;

      session = await ortMod.InferenceSession.create(new Uint8Array(msg.modelBytes), {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });

      const initMs = Math.round(performance.now() - t0);
      self.postMessage({ type: "init-ok", id: msg.id, initMs });
      return;
    }

    if (msg.type === "detect") {
      if (!ortMod || !session) {
        throw new Error("ONNX 版面分析会话尚未初始化");
      }
      const t0 = performance.now();
      const chw = preprocessRgbaToChw(msg.rgba, msg.imgW, msg.imgH);
      const imageTensor = new ortMod.Tensor("float32", chw, [1, 3, TARGET, TARGET]);
      const scaleFactor = new ortMod.Tensor(
        "float32",
        new Float32Array([TARGET / msg.pageH, TARGET / msg.pageW]),
        [1, 2],
      );

      const feeds: Record<string, unknown> = {
        image: imageTensor,
        scale_factor: scaleFactor,
      };
      const outputs = await session.run(feeds);
      const detKey = session.outputNames[0];
      const det = outputs[detKey];
      const data = det.data as Float32Array;
      const rows = Math.floor(data.length / 6);

      const boxes: Array<{
        label: string;
        score: number;
        bbox: [number, number, number, number];
      }> = [];
      for (let i = 0; i < rows; i++) {
        const clsId = Math.round(data[i * 6]);
        const score = data[i * 6 + 1];
        if (score < msg.scoreThreshold || clsId < 0 || clsId >= LABELS.length) continue;
        const x0 = Math.max(0, Math.min(msg.pageW, data[i * 6 + 2]));
        const y0 = Math.max(0, Math.min(msg.pageH, data[i * 6 + 3]));
        const x1 = Math.max(0, Math.min(msg.pageW, data[i * 6 + 4]));
        const y1 = Math.max(0, Math.min(msg.pageH, data[i * 6 + 5]));
        if (x1 - x0 < 4 || y1 - y0 < 4) continue;
        boxes.push({
          label: LABELS[clsId],
          score: Number(score.toFixed(3)),
          bbox: [x0, y0, x1, y1],
        });
      }

      const inferMs = Math.round(performance.now() - t0);
      self.postMessage({ type: "detect-ok", id: msg.id, boxes, inferMs });
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      id: msg.id,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
