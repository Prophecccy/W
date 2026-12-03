import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const pipelineMock = vi.fn();
const envMock = {
  allowRemoteModels: false,
  allowLocalModels: true,
  remoteHost: "",
  useBrowserCache: false,
  useWasmCache: true,
  backends: {
    onnx: {
      wasm: {
        proxy: true,
        numThreads: 4,
        wasmPaths: undefined as undefined | string | { wasm?: string; mjs?: string },
      },
    },
  },
};

vi.mock("@huggingface/transformers", () => ({
  pipeline: pipelineMock,
  env: envMock,
}));

vi.mock("onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url", () => ({
  default: "/assets/ort-wasm-simd-threaded.asyncify.wasm",
}));

class FakeAudioContext {
  state = "running";
  decodeAudioData = vi.fn(async () => ({
    numberOfChannels: 1,
    length: 4,
    sampleRate: 16000,
    getChannelData: () => new Float32Array([0.1, 0.2, 0.3, 0.4]),
  }));
  close = vi.fn(async () => {
    this.state = "closed";
  });
}

describe("whisperLocal", () => {
  beforeEach(() => {
    vi.resetModules();
    pipelineMock.mockReset();
    envMock.allowRemoteModels = false;
    envMock.allowLocalModels = true;
    envMock.remoteHost = "";
    envMock.useBrowserCache = false;
    envMock.useWasmCache = true;
    envMock.backends.onnx.wasm = {
      proxy: true,
      numThreads: 4,
      wasmPaths: undefined,
    };

    vi.stubGlobal("window", {
      location: { origin: "https://w.example.com" },
      caches: {},
      AudioContext: FakeAudioContext,
    });
    vi.stubGlobal("navigator", {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("pins same-origin WASM path without mjs blob override, uses base tier by default, and enables long-form timestamp seeking", async () => {
    const asrRun = vi.fn(async (_audio?: Float32Array, _opts?: Record<string, unknown>) => ({
      text: "  hello world  ",
    }));
    pipelineMock.mockResolvedValue(asrRun);

    const { transcribeWithLocalWhisper } = await import("./whisperLocal");
    const blob = { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Blob;

    const text = await transcribeWithLocalWhisper(blob);

    expect(text).toBe("hello world");
    expect(pipelineMock).toHaveBeenCalledWith(
      "automatic-speech-recognition",
      "onnx-community/whisper-base.en",
      expect.objectContaining({ device: "wasm", dtype: "q8" })
    );
    expect(asrRun).toHaveBeenCalledWith(
      expect.any(Float32Array),
      expect.objectContaining({
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: true,
      })
    );
    expect(asrRun.mock.calls[0][1]).not.toHaveProperty("no_repeat_ngram_size");
    expect(envMock.allowRemoteModels).toBe(true);
    expect(envMock.allowLocalModels).toBe(false);
    expect(envMock.remoteHost).toBe("https://huggingface.co/");
    expect(envMock.useBrowserCache).toBe(true);
    expect(envMock.useWasmCache).toBe(false);
    expect(envMock.backends.onnx.wasm.proxy).toBe(false);
    expect(envMock.backends.onnx.wasm.numThreads).toBe(1);
    expect(envMock.backends.onnx.wasm.wasmPaths).toEqual({
      wasm: "https://w.example.com/assets/ort-wasm-simd-threaded.asyncify.wasm",
    });
  });

  it("supports switching across all 5 allowlisted local Whisper tiers, configures turbo multilingual options, and disposes the prior pipeline", async () => {
    const disposeFirst = vi.fn(async () => {});
    const firstRunner = Object.assign(vi.fn(async () => ({ text: "first" })), { dispose: disposeFirst });
    const secondRunner = vi.fn(async () => ({ text: "second" }));

    pipelineMock.mockResolvedValueOnce(firstRunner).mockResolvedValueOnce(secondRunner);

    const { transcribeWithLocalWhisper, LOCAL_WHISPER_MODELS } = await import("./whisperLocal");
    expect(Object.keys(LOCAL_WHISPER_MODELS)).toEqual(["tiny", "base", "distil-small", "small", "turbo"]);

    const blob = { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Blob;
    expect(await transcribeWithLocalWhisper(blob, undefined, "tiny")).toBe("first");
    expect(await transcribeWithLocalWhisper(blob, undefined, "turbo")).toBe("second");

    expect(disposeFirst).toHaveBeenCalledTimes(1);
    expect(pipelineMock.mock.calls[0][1]).toBe("onnx-community/whisper-tiny.en");
    expect(pipelineMock.mock.calls[1][1]).toBe("onnx-community/whisper-large-v3-turbo");
    expect(pipelineMock.mock.calls[1][2]).toMatchObject({ device: "wasm", dtype: "q8" });
    expect(secondRunner).toHaveBeenCalledWith(
      expect.any(Float32Array),
      expect.objectContaining({
        language: "english",
        task: "transcribe",
        return_timestamps: true,
      })
    );
  });

  it("uses fp16 precision on WebGPU shader-f16 and falls back cleanly to wasm", async () => {
    vi.stubGlobal("navigator", {
      gpu: {
        requestAdapter: vi.fn(async () => ({
          name: "mock-gpu",
          features: new Set(["shader-f16"]),
        })),
      },
    });

    const asrRun = vi.fn(async () => ({ text: "fallback success" }));
    pipelineMock
      .mockRejectedValueOnce(new Error("WebGPU shader compilation failed"))
      .mockResolvedValueOnce(asrRun);

    const { transcribeWithLocalWhisper } = await import("./whisperLocal");
    const blob = { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Blob;

    const text = await transcribeWithLocalWhisper(blob, undefined, "small");

    expect(text).toBe("fallback success");
    expect(pipelineMock).toHaveBeenCalledTimes(2);
    expect(pipelineMock.mock.calls[0][1]).toBe("onnx-community/whisper-small.en");
    expect(pipelineMock.mock.calls[0][2]).toMatchObject({
      device: "webgpu",
      dtype: "fp16",
    });
    expect(pipelineMock.mock.calls[1][2]).toMatchObject({ device: "wasm", dtype: "q8" });
  });

  it("reports network download failures separately from dynamic module import failures", async () => {
    const { transcribeWithLocalWhisper } = await import("./whisperLocal");
    const blob = { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Blob;

    pipelineMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(transcribeWithLocalWhisper(blob)).rejects.toThrow(
      "Unable to download local Whisper model. Please check internet connection or switch to Groq mode in Settings."
    );

    pipelineMock.mockRejectedValueOnce(
      new TypeError("Failed to fetch dynamically imported module: blob:https://w.example.com/123")
    );
    await expect(transcribeWithLocalWhisper(blob)).rejects.toThrow(
      "Failed to load local Whisper: Failed to fetch dynamically imported module"
    );
  });

  it("aborts in-flight model download cleanly and recovers on subsequent run", async () => {
    const controller = new AbortController();
    let markDownloadStarted!: () => void;
    const downloadStarted = new Promise<void>((resolve) => {
      markDownloadStarted = resolve;
    });
    let rejectDownload!: (err: unknown) => void;
    pipelineMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectDownload = reject;
          markDownloadStarted();
        })
    );

    const asrRun = vi.fn(async () => ({ text: "recovered" }));
    pipelineMock.mockResolvedValueOnce(asrRun);

    const { transcribeWithLocalWhisper } = await import("./whisperLocal");
    const blob = { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Blob;

    const pending = transcribeWithLocalWhisper(blob, undefined, "turbo", controller.signal);
    await downloadStarted;
    controller.abort();

    await expect(pending).rejects.toThrow("Transcription cancelled.");
    rejectDownload(new DOMException("Aborted", "AbortError"));
    await Promise.resolve();

    expect(await transcribeWithLocalWhisper(blob, undefined, "tiny")).toBe("recovered");
  });

  it("disposes cached Whisper pipeline after idle timeout and reloads cleanly on next run", async () => {
    vi.useFakeTimers();
    const disposeMock = vi.fn(async () => undefined);
    const asrRun = Object.assign(
      vi.fn(async () => ({ text: "idle check" })),
      { dispose: disposeMock }
    );
    pipelineMock.mockResolvedValue(asrRun);

    const {
      transcribeWithLocalWhisper,
      LOCAL_WHISPER_IDLE_DISPOSE_MS,
    } = await import("./whisperLocal");
    const blob = { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Blob;

    await transcribeWithLocalWhisper(blob, undefined, "base");
    expect(pipelineMock).toHaveBeenCalledTimes(1);
    expect(disposeMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(LOCAL_WHISPER_IDLE_DISPOSE_MS);
    expect(disposeMock).toHaveBeenCalledTimes(1);

    await transcribeWithLocalWhisper(blob, undefined, "base");
    expect(pipelineMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
