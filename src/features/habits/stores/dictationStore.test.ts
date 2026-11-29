import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const getLocalNoteRecordMock = vi.fn();
const saveLocalNoteMock = vi.fn();
const transcribeAudioMock = vi.fn();
const runBackgroundSyncMock = vi.fn();

vi.mock("../../logs/services/localLogService", () => ({
  getLocalNoteRecord: getLocalNoteRecordMock,
  saveLocalNote: saveLocalNoteMock,
}));

vi.mock("../services/transcriptionService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/transcriptionService")>();
  return {
    ...actual,
    transcribeAudio: transcribeAudioMock,
  };
});

vi.mock("../../../shared/services/googleDriveService", () => ({
  runBackgroundSync: runBackgroundSyncMock,
}));

class FakeMediaRecorder {
  static isTypeSupported = () => true;
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  start() {
    this.state = "recording";
    this.ondataavailable?.({ data: new Blob(["abc"], { type: this.mimeType }) });
  }

  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
}

describe("dictationStore", () => {
  const dispatched: Array<{ type: string; detail: unknown }> = [];

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    dispatched.length = 0;
    getLocalNoteRecordMock.mockReset();
    saveLocalNoteMock.mockReset();
    transcribeAudioMock.mockReset();
    runBackgroundSyncMock.mockReset();

    vi.stubGlobal("window", {
      dispatchEvent: (evt: { type: string; detail?: unknown }) => {
        dispatched.push({ type: evt.type, detail: evt.detail });
        return true;
      },
    });
    vi.stubGlobal("CustomEvent", class {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    });
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: vi.fn() }],
        })),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("persists transcribed text directly to IndexedDB even when DailyNote is unmounted", async () => {
    getLocalNoteRecordMock.mockResolvedValue({ notes: "Existing thought." });
    saveLocalNoteMock.mockResolvedValue(undefined);
    runBackgroundSyncMock.mockResolvedValue(undefined);
    transcribeAudioMock.mockResolvedValue({ text: "and a new idea", source: "local" });

    const { useDictationStore } = await import("./dictationStore");
    const started = await useDictationStore.getState().startRecording("2026-11-30");
    expect(started).toBe(true);
    expect(useDictationStore.getState().isRecording).toBe(true);

    vi.advanceTimersByTime(2000);
    expect(useDictationStore.getState().durationSec).toBe(2);

    await useDictationStore.getState().stopAndTranscribe({
      fallbackDate: "2026-11-30",
      mode: "local",
      localModelTier: "base",
    });

    expect(saveLocalNoteMock).toHaveBeenCalledWith("2026-11-30", "Existing thought.\nAnd a new idea");
    expect(useDictationStore.getState().isTranscribing).toBe(false);
    expect(useDictationStore.getState().targetDate).toBeNull();
    expect(dispatched).toContainEqual({
      type: "w:dictation-appended",
      detail: { date: "2026-11-30", notes: "Existing thought.\nAnd a new idea" },
    });
    expect(dispatched).toContainEqual({
      type: "w:toast",
      detail: "[ DICTATION APPENDED (LOCAL) ]",
    });
  });

  it("aborts in-flight transcription via cancelTranscription, resets state, and ignores late results", async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolvePending!: (val: { text: string; source: "local" }) => void;

    transcribeAudioMock.mockImplementation(async (req: { signal?: AbortSignal }) => {
      capturedSignal = req.signal;
      return new Promise<{ text: string; source: "local" }>((resolve) => {
        resolvePending = resolve;
      });
    });

    const { useDictationStore } = await import("./dictationStore");
    await useDictationStore.getState().startRecording("2026-11-30");
    vi.advanceTimersByTime(1500);

    const stopPromise = useDictationStore.getState().stopAndTranscribe({
      fallbackDate: "2026-11-30",
      mode: "local",
      localModelTier: "turbo",
    });

    // Wait a microtask for MediaRecorder stop -> transcribeAudio invocation
    await Promise.resolve();
    expect(useDictationStore.getState().isTranscribing).toBe(true);
    expect(capturedSignal?.aborted).toBe(false);

    useDictationStore.getState().cancelTranscription();

    expect(capturedSignal?.aborted).toBe(true);
    expect(useDictationStore.getState().isTranscribing).toBe(false);
    expect(useDictationStore.getState().transcriptionStatus).toBe("");
    expect(useDictationStore.getState().targetDate).toBeNull();
    expect(dispatched).toContainEqual({
      type: "w:toast",
      detail: "[ TRANSCRIPTION CANCELLED ]",
    });

    // Even if the cancelled worker resolves later, nothing should be saved or appended
    resolvePending({ text: "late stale transcript", source: "local" });
    await stopPromise;

    expect(saveLocalNoteMock).not.toHaveBeenCalled();
    expect(dispatched.some((e) => e.type === "w:dictation-appended")).toBe(false);
  });
});
