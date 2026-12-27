/**
 * On-Device Local Speech Recognition using @huggingface/transformers
 * Runs quantized Whisper models client-side with WebGPU/WASM acceleration.
 */

import { LocalWhisperModelTier } from "../../../shared/types";
import {
  isTranscriptionCancelledError,
  raceWithAbort,
  throwIfAborted,
  TranscriptionCancelledError,
} from "./transcriptionAbort";

export interface LocalTranscriptionProgress {
  status: "idle" | "loading-runtime" | "downloading-model" | "decoding-audio" | "transcribing" | "ready";
  progress?: number; // 0 to 100
  file?: string;
  message?: string;
}

export interface LocalWhisperModelMeta {
  repoId: string;
  label: string;
  sizeLabel: string;
  description: string;
  isMultilingual?: boolean;
}

export const LOCAL_WHISPER_MODELS: Record<LocalWhisperModelTier, LocalWhisperModelMeta> = {
  tiny: {
    repoId: "onnx-community/whisper-tiny.en",
    label: "TINY (~39MB)",
    sizeLabel: "~39MB",
    description: "Fastest startup, lightweight fallback.",
  },
  base: {
    repoId: "onnx-community/whisper-base.en",
    label: "BASE (~73MB)",
    sizeLabel: "~73MB",
    description: "Balanced speed and much cleaner conversational accuracy.",
  },
  "distil-small": {
    repoId: "onnx-community/distil-small.en",
    label: "DISTIL-SMALL (~164MB)",
    sizeLabel: "~164MB",
    description: "High accuracy with fast distilled decoding for long speech.",
  },
  small: {
    repoId: "onnx-community/whisper-small.en",
    label: "SMALL (~237MB)",
    sizeLabel: "~237MB",
    description: "Strong on-device English accuracy (WebGPU recommended).",
  },
  turbo: {
    repoId: "onnx-community/whisper-large-v3-turbo",
    label: "LARGE-V3-TURBO (~1GB)",
    sizeLabel: "~1GB",
    description: "Near-Groq accuracy (809M params, 8-bit/fp16 precision). Best on WebGPU.",
    isMultilingual: true,
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedPipeline: any = null;
let cachedModelId: string | null = null;
let operationQueue: Promise<void> = Promise.resolve();
let activeOperationCount = 0;
let idleDisposeTimer: ReturnType<typeof setTimeout> | null = null;

export const LOCAL_WHISPER_IDLE_DISPOSE_MS = 5 * 60_000;

function clearPipelineIdleTimer(): void {
  if (idleDisposeTimer !== null && typeof globalThis.clearTimeout === "function") {
    globalThis.clearTimeout(idleDisposeTimer);
    idleDisposeTimer = null;
  }
}

async function runExclusive<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  clearPipelineIdleTimer();
  activeOperationCount++;
  const prev = operationQueue;
  let runStarted = false;
  let release!: () => void;
  const myTurn = new Promise<void>((resolve) => {
    release = resolve;
  });
  operationQueue = prev.then(() => myTurn, () => myTurn);

  try {
    await raceWithAbort(prev, signal);
    runStarted = true;
    throwIfAborted(signal);
    return await fn();
  } finally {
    if (!runStarted) {
      prev.then(release, release);
    } else {
      release();
    }
    activeOperationCount = Math.max(0, activeOperationCount - 1);
    if (activeOperationCount === 0 && cachedPipeline) {
      schedulePipelineIdleDisposal();
    }
  }
}

function combineAbortSignals(
  a: AbortSignal | null | undefined,
  b: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  if (!a) return { signal: b, cleanup: () => {} };
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([a, b]), cleanup: () => {} };
  }
  const merged = new AbortController();
  const abortFrom = (src: AbortSignal) => {
    if (!merged.signal.aborted) {
      merged.abort(src.reason);
    }
  };
  if (a.aborted) {
    abortFrom(a);
    return { signal: merged.signal, cleanup: () => {} };
  }
  if (b.aborted) {
    abortFrom(b);
    return { signal: merged.signal, cleanup: () => {} };
  }
  const onAbortA = () => abortFrom(a);
  const onAbortB = () => abortFrom(b);
  a.addEventListener("abort", onAbortA, { once: true });
  b.addEventListener("abort", onAbortB, { once: true });
  return {
    signal: merged.signal,
    cleanup: () => {
      a.removeEventListener("abort", onAbortA);
      b.removeEventListener("abort", onAbortB);
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function awaitPipelineOrDisposeLate(promise: Promise<any>, signal?: AbortSignal): Promise<any> {
  try {
    const result = await raceWithAbort(promise, signal);
    if (signal?.aborted) {
      if (result && typeof result.dispose === "function") {
        void Promise.resolve(result.dispose()).catch(() => {});
      }
      throw new TranscriptionCancelledError();
    }
    return result;
  } catch (err) {
    // If aborted while pipeline creation is still running, dispose the instance once it resolves
    promise
      .then((latePipeline) => {
        if (latePipeline && typeof latePipeline.dispose === "function") {
          return Promise.resolve(latePipeline.dispose());
        }
      })
      .catch(() => {});
    throw err;
  }
}

export async function disposeCachedWhisperPipeline(): Promise<void> {
  await runExclusive(async () => {
    await disposeCachedPipelineUnlocked();
  });
}

async function disposeCachedPipelineUnlocked(): Promise<void> {
  clearPipelineIdleTimer();
  const pipelineToDispose = cachedPipeline;
  cachedPipeline = null;
  cachedModelId = null;
  if (pipelineToDispose && typeof pipelineToDispose.dispose === "function") {
    try {
      await Promise.resolve(pipelineToDispose.dispose());
    } catch {
      /* ignore disposal failures */
    }
  }
}

function schedulePipelineIdleDisposal(): void {
  clearPipelineIdleTimer();
  if (!cachedPipeline || activeOperationCount > 0 || typeof globalThis.setTimeout !== "function") return;
  idleDisposeTimer = globalThis.setTimeout(() => {
    idleDisposeTimer = null;
    if (activeOperationCount > 0) return;
    void runExclusive(async () => {
      if (activeOperationCount > 1) return;
      await disposeCachedPipelineUnlocked();
    }).catch(() => {});
  }, LOCAL_WHISPER_IDLE_DISPOSE_MS);
  if (idleDisposeTimer && typeof (idleDisposeTimer as { unref?: () => void }).unref === "function") {
    (idleDisposeTimer as { unref: () => void }).unref();
  }
}

const MAX_AUDIO_BLOB_BYTES = 100 * 1024 * 1024;

/**
 * Resamples and converts an audio Blob to a 16kHz mono Float32Array.
 */
export async function decodeAudioBlob(blob: Blob, signal?: AbortSignal): Promise<Float32Array> {
  throwIfAborted(signal);
  if (blob.size > MAX_AUDIO_BLOB_BYTES) {
    throw new Error("Audio recording exceeds the maximum allowed size (100 MB).");
  }
  const arrayBuffer = await raceWithAbort(blob.arrayBuffer(), signal);
  throwIfAborted(signal);
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  // Decode at native sample rate so OfflineAudioContext handles anti-aliased 16kHz resampling
  const audioCtx = new AudioCtx();

  try {
    const audioBuffer = await raceWithAbort(audioCtx.decodeAudioData(arrayBuffer), signal);
    throwIfAborted(signal);
    const numberOfChannels = audioBuffer.numberOfChannels;
    const length = audioBuffer.length;
    const sampleRate = audioBuffer.sampleRate;

    if (numberOfChannels === 0 || length === 0) {
      return new Float32Array(0);
    }

    // Extract or mix down ALL channels to mono Float32Array
    let monoData: Float32Array;
    if (numberOfChannels === 1) {
      monoData = audioBuffer.getChannelData(0);
    } else {
      monoData = new Float32Array(length);
      const channels: Float32Array[] = [];
      for (let ch = 0; ch < numberOfChannels; ch++) {
        channels.push(audioBuffer.getChannelData(ch));
      }
      for (let i = 0; i < length; i++) {
        let sum = 0;
        for (let ch = 0; ch < numberOfChannels; ch++) {
          sum += channels[ch][i];
        }
        monoData[i] = sum / numberOfChannels;
      }
    }

    // Resample to 16kHz using anti-aliased OfflineAudioContext when available
    if (sampleRate !== 16000) {
      const targetLength = Math.max(1, Math.round((length * 16000) / sampleRate));
      const OfflineCtx =
        typeof window !== "undefined"
          ? window.OfflineAudioContext ||
            (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext
          : undefined;
      if (OfflineCtx) {
        const offlineCtx = new OfflineCtx(1, targetLength, 16000);
        const monoBuffer = offlineCtx.createBuffer(1, length, sampleRate);
        monoBuffer.getChannelData(0).set(monoData);
        const source = offlineCtx.createBufferSource();
        source.buffer = monoBuffer;
        source.connect(offlineCtx.destination);
        source.start(0);
        const rendered = await raceWithAbort(offlineCtx.startRendering(), signal);
        throwIfAborted(signal);
        return rendered.getChannelData(0);
      }

      const ratio = 16000 / sampleRate;
      const resampled = new Float32Array(targetLength);
      for (let i = 0; i < targetLength; i++) {
        const sourceIndex = i / ratio;
        const indexFloor = Math.floor(sourceIndex);
        const indexCeil = Math.min(indexFloor + 1, length - 1);
        const weight = sourceIndex - indexFloor;
        resampled[i] = (1 - weight) * monoData[indexFloor] + weight * monoData[indexCeil];
      }
      return resampled;
    }

    return monoData;
  } finally {
    if (audioCtx.state !== "closed") {
      audioCtx.close().catch(() => {});
    }
  }
}

const ALLOWED_LOCAL_WHISPER_MODELS = new Set(
  Object.values(LOCAL_WHISPER_MODELS).map((model) => model.repoId)
);
const TRUSTED_HF_REMOTE_HOST = "https://huggingface.co/";

function resolveSameOriginAssetUrl(assetPath: string): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    try {
      return new URL(assetPath, window.location.origin).href;
    } catch {
      return assetPath;
    }
  }
  return assetPath;
}

function isModelDownloadNetworkError(message: string): boolean {
  const lower = message.toLowerCase();
  if (lower.includes("dynamically imported module")) {
    return false;
  }
  return (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed") ||
    lower.includes("err_internet_disconnected") ||
    lower.includes("err_name_not_resolved") ||
    lower.includes("err_network") ||
    lower.includes("load failed") ||
    lower.includes("occurred while trying to load file")
  );
}

async function detectPreferredDevice(): Promise<{ device: "webgpu" | "wasm"; supportsFp16: boolean }> {
  if (typeof navigator === "undefined") {
    return { device: "wasm", supportsFp16: false };
  }
  const gpu = (
    navigator as unknown as {
      gpu?: { requestAdapter?: () => Promise<{ features?: { has?: (f: string) => boolean } } | null> };
    }
  ).gpu;
  if (!gpu || typeof gpu.requestAdapter !== "function") {
    return { device: "wasm", supportsFp16: false };
  }
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      return { device: "wasm", supportsFp16: false };
    }
    const supportsFp16 = Boolean(adapter.features?.has?.("shader-f16"));
    return { device: "webgpu", supportsFp16 };
  } catch {
    return { device: "wasm", supportsFp16: false };
  }
}

function resolveModelDtype(
  tier: LocalWhisperModelTier,
  device: "webgpu" | "wasm",
  supportsFp16: boolean
): "q8" | "fp16" | { encoder_model: "q8"; decoder_model_merged: "fp16" } {
  if (tier === "turbo") {
    return device === "webgpu" && supportsFp16
      ? { encoder_model: "q8", decoder_model_merged: "fp16" }
      : "q8";
  }
  if (tier !== "tiny" && device === "webgpu" && supportsFp16) {
    return "fp16";
  }
  return "q8";
}

/**
 * Lazy-loads the Whisper pipeline and runs transcription entirely on-device.
 */
export async function transcribeWithLocalWhisper(
  audioBlob: Blob,
  onProgress?: (progress: LocalTranscriptionProgress) => void,
  modelTier: LocalWhisperModelTier = "base",
  signal?: AbortSignal
): Promise<string> {
  throwIfAborted(signal);
  clearPipelineIdleTimer();
  onProgress?.({ status: "loading-runtime", message: "Initializing AI runtime..." });

  const modelMeta = LOCAL_WHISPER_MODELS[modelTier] ?? LOCAL_WHISPER_MODELS.base;
  const targetModel = modelMeta.repoId;
  if (!ALLOWED_LOCAL_WHISPER_MODELS.has(targetModel)) {
    throw new Error("Untrusted Whisper model identifier.");
  }

  return runExclusive(async () => {
    throwIfAborted(signal);
    onProgress?.({ status: "loading-runtime", message: "Initializing AI runtime..." });

    // Dynamically import @huggingface/transformers and the local ONNX WASM asset URL to keep the initial bundle small.
    // Serving the WASM binary from 'self' and leaving mjs unset lets onnxruntime-web use its embedded WASM factory
    // without blob: or external CDN dynamic imports blocked by strict script-src CSP.
    const [{ pipeline, env }, { default: localWasmUrl }] = await raceWithAbort(
      Promise.all([
        import("@huggingface/transformers"),
        import("onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url"),
      ]),
      signal
    );
    throwIfAborted(signal);

    // Pin remote host explicitly to verified HuggingFace Hub and disable untrusted local model loading
    env.allowRemoteModels = true;
    env.allowLocalModels = false;
    env.remoteHost = TRUSTED_HF_REMOTE_HOST;
    env.useBrowserCache = typeof window !== "undefined" && "caches" in window;
    env.useWasmCache = false;
    if (env.backends?.onnx?.wasm) {
      env.backends.onnx.wasm.proxy = false;
      env.backends.onnx.wasm.numThreads = 1;
      env.backends.onnx.wasm.wasmPaths = {
        wasm: resolveSameOriginAssetUrl(localWasmUrl),
      };
    }

    if (cachedPipeline && cachedModelId !== targetModel) {
      try {
        await raceWithAbort(Promise.resolve(cachedPipeline.dispose?.()), signal);
      } catch (err) {
        if (isTranscriptionCancelledError(err) || signal?.aborted) {
          throw new TranscriptionCancelledError();
        }
        // ignore disposal errors on old pipeline instance
      }
      cachedPipeline = null;
      cachedModelId = null;
    }

    if (!cachedPipeline) {
      onProgress?.({ status: "downloading-model", progress: 0, message: `Loading ${modelTier.toUpperCase()} model...` });

      // Route Hugging Face weight downloads through env.fetch with our AbortSignal so cancellation aborts HTTP transfers immediately.
      const envWithFetch = env as unknown as {
        fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
      };
      const previousEnvFetch = envWithFetch.fetch;
      const baseFetch =
        typeof previousEnvFetch === "function"
          ? previousEnvFetch
          : typeof globalThis.fetch === "function"
            ? globalThis.fetch.bind(globalThis)
            : null;

      if (baseFetch && signal) {
        envWithFetch.fetch = (input: string | URL, init?: RequestInit) => {
          if (signal.aborted) {
            return Promise.reject(new TranscriptionCancelledError());
          }
          const combined = combineAbortSignals(init?.signal, signal);
          try {
            const fetchPromise = baseFetch(input, { ...init, signal: combined.signal });
            return fetchPromise.finally(combined.cleanup);
          } catch (err) {
            combined.cleanup();
            throw err;
          }
        };
      }

      const createPipelineForDevice = (device: "webgpu" | "wasm", supportsFp16: boolean) =>
        pipeline("automatic-speech-recognition", targetModel, {
          device,
          dtype: resolveModelDtype(modelTier, device, supportsFp16),
          progress_callback: (item: { status: string; progress?: number; file?: string }) => {
            if (signal?.aborted) return;
            if (item.status === "progress" && typeof item.progress === "number") {
              onProgress?.({
                status: "downloading-model",
                progress: Math.round(item.progress),
                file: item.file,
                message: `Downloading model weights (${Math.round(item.progress)}%)...`,
              });
            }
          },
        });

      try {
        const { device: preferredDevice, supportsFp16 } = await raceWithAbort(detectPreferredDevice(), signal);
        throwIfAborted(signal);
        try {
          cachedPipeline = await awaitPipelineOrDisposeLate(
            createPipelineForDevice(preferredDevice, supportsFp16),
            signal
          );
          cachedModelId = targetModel;
        } catch (primaryErr: unknown) {
          if (isTranscriptionCancelledError(primaryErr) || signal?.aborted) {
            throw new TranscriptionCancelledError();
          }
          const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
          if (preferredDevice !== "webgpu" || isModelDownloadNetworkError(primaryMsg)) {
            throw primaryErr;
          }
          onProgress?.({ status: "downloading-model", progress: 0, message: "Falling back to WASM runtime..." });
          cachedPipeline = await awaitPipelineOrDisposeLate(
            createPipelineForDevice("wasm", false),
            signal
          );
          cachedModelId = targetModel;
        }
      } catch (err: unknown) {
        cachedPipeline = null;
        cachedModelId = null;
        if (isTranscriptionCancelledError(err) || signal?.aborted) {
          throw new TranscriptionCancelledError();
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (isModelDownloadNetworkError(msg)) {
          throw new Error("Unable to download local Whisper model. Please check internet connection or switch to Groq mode in Settings.");
        }
        throw new Error(`Failed to load local Whisper: ${msg}`);
      } finally {
        if (baseFetch && signal) {
          envWithFetch.fetch = previousEnvFetch;
        }
      }
    }

    throwIfAborted(signal);
    onProgress?.({ status: "decoding-audio", message: "Processing audio waveform..." });
    const audioData = await decodeAudioBlob(audioBlob, signal);
    throwIfAborted(signal);

    onProgress?.({ status: "transcribing", message: "Transcribing on-device..." });
    try {
      const output = await raceWithAbort<{ text?: string } | Array<{ text?: string }>>(
        cachedPipeline(audioData, {
          ...(modelMeta.isMultilingual ? { language: "english", task: "transcribe" } : {}),
          chunk_length_s: 30,
          stride_length_s: 5,
          return_timestamps: true,
        }),
        signal
      );
      throwIfAborted(signal);

      const text = (Array.isArray(output) ? output[0]?.text : output?.text) || "";
      onProgress?.({ status: "ready", message: "Transcription complete." });

      return text.trim();
    } catch (err: unknown) {
      if (isTranscriptionCancelledError(err) || signal?.aborted) {
        throw new TranscriptionCancelledError();
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Local transcription processing error: ${msg}`);
    }
  }, signal);
}
