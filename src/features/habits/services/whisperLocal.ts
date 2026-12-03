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
let isPipelineLoading = false;
let inFlightPipelineLoad: Promise<void> | null = null;
let idleDisposeTimer: ReturnType<typeof setTimeout> | null = null;

export const LOCAL_WHISPER_IDLE_DISPOSE_MS = 5 * 60_000;

function clearPipelineIdleTimer(): void {
  if (idleDisposeTimer !== null && typeof globalThis.clearTimeout === "function") {
    globalThis.clearTimeout(idleDisposeTimer);
    idleDisposeTimer = null;
  }
}

export async function disposeCachedWhisperPipeline(): Promise<void> {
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
  if (!cachedPipeline || typeof globalThis.setTimeout !== "function") return;
  idleDisposeTimer = globalThis.setTimeout(() => {
    idleDisposeTimer = null;
    if (!isPipelineLoading && !inFlightPipelineLoad) {
      void disposeCachedWhisperPipeline();
    }
  }, LOCAL_WHISPER_IDLE_DISPOSE_MS);
  if (idleDisposeTimer && typeof (idleDisposeTimer as { unref?: () => void }).unref === "function") {
    (idleDisposeTimer as { unref: () => void }).unref();
  }
}

/**
 * Resamples and converts an audio Blob to a 16kHz mono Float32Array.
 */
export async function decodeAudioBlob(blob: Blob): Promise<Float32Array> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  // Decode at native sample rate so OfflineAudioContext handles anti-aliased 16kHz resampling
  const audioCtx = new AudioCtx();

  try {
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    const numberOfChannels = audioBuffer.numberOfChannels;
    const length = audioBuffer.length;
    const sampleRate = audioBuffer.sampleRate;

    // Extract or mix down to mono Float32Array
    let monoData: Float32Array;
    if (numberOfChannels === 1) {
      monoData = audioBuffer.getChannelData(0);
    } else {
      monoData = new Float32Array(length);
      const ch0 = audioBuffer.getChannelData(0);
      const ch1 = audioBuffer.getChannelData(1);
      for (let i = 0; i < length; i++) {
        monoData[i] = (ch0[i] + ch1[i]) / 2;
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
        const rendered = await offlineCtx.startRendering();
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

  if (inFlightPipelineLoad) {
    await raceWithAbort(inFlightPipelineLoad.catch(() => {}), signal);
    throwIfAborted(signal);
  }

  if (cachedPipeline && cachedModelId !== targetModel) {
    if (isPipelineLoading) {
      throw new Error("Local model is currently switching. Please wait...");
    }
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
    if (isPipelineLoading) {
      throw new Error("Local model is already loading. Please wait...");
    }

    isPipelineLoading = true;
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
        const combinedSignal =
          init?.signal && typeof AbortSignal.any === "function"
            ? AbortSignal.any([init.signal, signal])
            : init?.signal || signal;
        return baseFetch(input, { ...init, signal: combinedSignal });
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

    const loadTask = (async () => {
      try {
        const { device: preferredDevice, supportsFp16 } = await raceWithAbort(detectPreferredDevice(), signal);
        throwIfAborted(signal);
        try {
          cachedPipeline = await raceWithAbort(createPipelineForDevice(preferredDevice, supportsFp16), signal);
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
          cachedPipeline = await raceWithAbort(createPipelineForDevice("wasm", false), signal);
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
        isPipelineLoading = false;
        inFlightPipelineLoad = null;
      }
    })();

    inFlightPipelineLoad = loadTask.then(
      () => undefined,
      () => undefined
    );
    await loadTask;
  }

  throwIfAborted(signal);
  onProgress?.({ status: "decoding-audio", message: "Processing audio waveform..." });
  const audioData = await raceWithAbort(decodeAudioBlob(audioBlob), signal);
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
  } finally {
    schedulePipelineIdleDisposal();
  }
}
