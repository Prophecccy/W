import { create } from "zustand";
import { LocalWhisperModelTier } from "../../../shared/types";
import { getLocalNoteRecord, saveLocalNote } from "../../logs/services/localLogService";
import {
  formatTranscribedText,
  isTranscriptionCancelledError,
  transcribeAudio,
  TranscriptionMode,
} from "../services/transcriptionService";

export interface DictationStopOptions {
  fallbackDate: string;
  mode: TranscriptionMode;
  uid?: string;
  localModelTier?: LocalWhisperModelTier;
  groqApiKey?: string;
  maxChars?: number;
}

export interface DictationState {
  isRecording: boolean;
  durationSec: number;
  isTranscribing: boolean;
  transcriptionStatus: string;
  targetDate: string | null;
  error: string | null;
  isSupported: boolean;
  startRecording: (targetDate: string) => Promise<boolean>;
  stopAndTranscribe: (options: DictationStopOptions) => Promise<void>;
  cancelRecording: () => void;
  cancelTranscription: () => void;
}

const DEFAULT_MAX_CHARS = 20000;

let mediaRecorder: MediaRecorder | null = null;
let audioChunks: Blob[] = [];
let mediaStream: MediaStream | null = null;
let durationTimer: ReturnType<typeof setInterval> | null = null;
let activeTranscriptionController: AbortController | null = null;
let activeTranscriptionJobId = 0;
let pendingStart = false;
let isStopping = false;
let recordingSessionToken = 0;

function isMicrophoneSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined"
  );
}

function emitToast(detail: string): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("w:toast", { detail }));
  }
}

function cleanupActiveStream(): void {
  if (mediaStream) {
    mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
  }
  if (durationTimer) {
    clearInterval(durationTimer);
    durationTimer = null;
  }
}

function stopMediaRecorderToBlob(): Promise<Blob | null> {
  return new Promise((resolve) => {
    const recorder = mediaRecorder;
    if (!recorder || recorder.state === "inactive") {
      audioChunks = [];
      mediaRecorder = null;
      cleanupActiveStream();
      resolve(null);
      return;
    }

    let settled = false;
    const finish = (blob: Blob | null) => {
      if (settled) return;
      settled = true;
      recorder.onstop = null;
      recorder.onerror = null;
      recorder.ondataavailable = null;
      audioChunks = [];
      mediaRecorder = null;
      cleanupActiveStream();
      resolve(blob);
    };

    recorder.onstop = () => {
      const mimeType = recorder.mimeType || "audio/webm";
      finish(new Blob(audioChunks, { type: mimeType }));
    };

    recorder.onerror = () => {
      finish(null);
    };

    try {
      recorder.stop();
    } catch {
      finish(null);
    }
  });
}

function appendTranscribedNote(currentText: string, rawText: string, maxChars: number): string {
  const formatted = formatTranscribedText(rawText, currentText.length, maxChars);
  if (!formatted) return currentText;

  let updatedText = currentText;
  if (currentText && currentText.trim()) {
    updatedText =
      currentText.endsWith("\n") || currentText.endsWith(" ")
        ? `${currentText}${formatted}`
        : `${currentText}\n${formatted}`;
  } else {
    updatedText = formatted;
  }

  return updatedText.length > maxChars ? updatedText.slice(0, maxChars) : updatedText;
}

export const useDictationStore = create<DictationState>((set, get) => ({
  isRecording: false,
  durationSec: 0,
  isTranscribing: false,
  transcriptionStatus: "",
  targetDate: null,
  error: null,
  isSupported: isMicrophoneSupported(),

  startRecording: async (targetDate: string): Promise<boolean> => {
    const state = get();
    if (state.isRecording || state.isTranscribing || pendingStart || isStopping) {
      return false;
    }
    if (!isMicrophoneSupported()) {
      const msg = "Audio recording is not supported in this environment.";
      set({ error: msg, isSupported: false });
      emitToast("[ MICROPHONE NOT SUPPORTED ]");
      return false;
    }

    pendingStart = true;
    const sessionToken = ++recordingSessionToken;
    set({ error: null, isSupported: true });

    try {
      cleanupActiveStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (sessionToken !== recordingSessionToken || !pendingStart) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }

      mediaStream = stream;

      let mimeType = "";
      const candidates = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/mp4",
      ];
      for (const cand of candidates) {
        if (MediaRecorder.isTypeSupported(cand)) {
          mimeType = cand;
          break;
        }
      }

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128000 })
        : new MediaRecorder(stream, { audioBitsPerSecond: 128000 });

      audioChunks = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunks.push(event.data);
        }
      };

      recorder.start(250);
      mediaRecorder = recorder;
      set({ isRecording: true, durationSec: 0, targetDate });

      durationTimer = setInterval(() => {
        set((prev) => ({ durationSec: prev.durationSec + 1 }));
      }, 1000);

      emitToast("[ RECORDING: SPEAK YOUR THOUGHTS ]");
      return true;
    } catch (err: unknown) {
      if (sessionToken !== recordingSessionToken) {
        return false;
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      const formattedErr =
        errMessage.includes("Permission") || errMessage.includes("NotAllowedError")
          ? "Microphone permission denied. Enable microphone access in settings."
          : `Failed to access microphone: ${errMessage}`;
      cleanupActiveStream();
      set({ isRecording: false, error: formattedErr, targetDate: null });
      emitToast(`[ DICTATION ERROR: ${formattedErr} ]`);
      return false;
    } finally {
      if (sessionToken === recordingSessionToken) {
        pendingStart = false;
      }
    }
  },

  stopAndTranscribe: async (options: DictationStopOptions): Promise<void> => {
    const { fallbackDate, mode, uid, localModelTier, groqApiKey, maxChars = DEFAULT_MAX_CHARS } = options;
    const { isRecording, isTranscribing, durationSec, targetDate } = get();
    if (!isRecording || isTranscribing || isStopping) return;

    const noteDate = targetDate || fallbackDate;
    const recordedDuration = durationSec;

    isStopping = true;
    set({ isRecording: false });
    let audioBlob: Blob | null = null;
    try {
      audioBlob = await stopMediaRecorderToBlob();
    } finally {
      isStopping = false;
    }

    if (!audioBlob || recordedDuration < 1) {
      set({ durationSec: 0, targetDate: null });
      emitToast("[ AUDIO TOO SHORT ]");
      return;
    }

    const jobId = ++activeTranscriptionJobId;
    activeTranscriptionController?.abort();
    const controller = new AbortController();
    activeTranscriptionController = controller;

    set({
      isTranscribing: true,
      transcriptionStatus: "TRANSCRIBING...",
      durationSec: 0,
    });

    try {
      const result = await transcribeAudio({
        audioBlob,
        mode,
        uid,
        localModelTier,
        groqApiKey,
        signal: controller.signal,
        onProgress: (p) => {
          if (jobId !== activeTranscriptionJobId || controller.signal.aborted) return;
          if (p.message) {
            set({ transcriptionStatus: p.message.toUpperCase() });
          }
        },
      });

      if (jobId !== activeTranscriptionJobId || controller.signal.aborted) {
        return;
      }

      if (result.text && result.text.trim()) {
        let existingRecord: Awaited<ReturnType<typeof getLocalNoteRecord>>;
        try {
          existingRecord = await getLocalNoteRecord(noteDate);
        } catch (readErr) {
          console.error("Dictation failed to read existing note:", readErr);
          emitToast("[ DICTATION ERROR: COULD NOT READ EXISTING NOTE ]");
          return;
        }
        if (jobId !== activeTranscriptionJobId || controller.signal.aborted) {
          return;
        }

        // Guard against overwriting an unrecoverable encrypted note (v1/v2 or v3 dual-layer) with empty text
        if (existingRecord && existingRecord.notes === "") {
          const { isEncryptedRecord, decryptAnyNote } = await import("../../../shared/utils/noteCrypto");
          if (isEncryptedRecord(existingRecord)) {
            const { auth } = await import("../../../shared/config/firebase");
            const safeUid = (auth.currentUser?.uid || "local_user").replace(/[^A-Za-z0-9_-]/g, "_");
            const decrypted = await decryptAnyNote(
              existingRecord.encrypted,
              `note:${safeUid}:${noteDate}`,
              "notes"
            );
            if (decrypted === null) {
              emitToast("[ DICTATION ERROR: EXISTING NOTE COULD NOT BE DECRYPTED ]");
              return;
            }
          }
        }
        if (jobId !== activeTranscriptionJobId || controller.signal.aborted) {
          return;
        }

        const currentText = typeof existingRecord?.notes === "string" ? existingRecord.notes : "";
        const updatedText = appendTranscribedNote(currentText, result.text, maxChars);

        await saveLocalNote(noteDate, updatedText);

        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("w:dictation-appended", {
              detail: { date: noteDate, notes: updatedText },
            })
          );
        }

        import("../../../shared/services/googleDriveService")
          .then((m) => m.runBackgroundSync())
          .catch(() => {});

        emitToast(`[ DICTATION APPENDED (${result.source.toUpperCase()}) ]`);
      } else {
        emitToast("[ NO SPEECH DETECTED ]");
      }
    } catch (err: unknown) {
      if (
        jobId !== activeTranscriptionJobId ||
        controller.signal.aborted ||
        isTranscriptionCancelledError(err)
      ) {
        return;
      }
      console.error("Dictation error:", err);
      const errMsg = err instanceof Error ? err.message : String(err);
      emitToast(`[ DICTATION ERROR: ${errMsg} ]`);
    } finally {
      if (jobId === activeTranscriptionJobId) {
        activeTranscriptionController = null;
        set({
          isTranscribing: false,
          transcriptionStatus: "",
          targetDate: null,
        });
      }
    }
  },

  cancelRecording: (): void => {
    recordingSessionToken++;
    pendingStart = false;
    isStopping = false;
    const recorder = mediaRecorder;
    if (recorder) {
      recorder.onstop = null;
      recorder.onerror = null;
      recorder.ondataavailable = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {}
      }
    }
    audioChunks = [];
    mediaRecorder = null;
    cleanupActiveStream();
    set({
      isRecording: false,
      durationSec: 0,
      targetDate: null,
    });
  },

  cancelTranscription: (): void => {
    const { isTranscribing } = get();
    if (!isTranscribing && !activeTranscriptionController) return;

    activeTranscriptionJobId++;
    if (activeTranscriptionController) {
      activeTranscriptionController.abort();
      activeTranscriptionController = null;
    }

    set({
      isTranscribing: false,
      transcriptionStatus: "",
      targetDate: null,
    });
    emitToast("[ TRANSCRIPTION CANCELLED ]");
  },
}));
