/**
 * Groq Whisper Cloud Transcription Service
 * Uses Groq's high-speed Whisper Large v3 endpoint for instant dictation.
 * On Tauri Desktop, API requests execute strictly inside Rust using the DPAPI vault.
 */

import { sanitizeText } from "../../../shared/utils/security";
import { isTauri } from "../../../shared/utils/tauri";
import { loadLocalGroqKey } from "../../../shared/utils/localSecretStorage";
import { raceWithAbort, throwIfAborted } from "./transcriptionAbort";

export interface GroqTranscriptionOptions {
  uid?: string;
  apiKey?: string;
  language?: string;
  prompt?: string;
  signal?: AbortSignal;
}

export async function transcribeWithGroq(
  audioBlob: Blob,
  options: GroqTranscriptionOptions
): Promise<string> {
  const { uid, apiKey, language, prompt, signal } = options;
  throwIfAborted(signal);

  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const buffer = await audioBlob.arrayBuffer();
    throwIfAborted(signal);
    const text = await raceWithAbort(
      invoke<string>("groq_transcribe_audio", {
        uid: uid || "local_user",
        audioBytes: Array.from(new Uint8Array(buffer)),
        mimeType: audioBlob.type || "audio/webm",
        language: language?.trim() || null,
        prompt: prompt ? sanitizeText(prompt, 500) : null,
      }),
      signal
    );
    throwIfAborted(signal);
    return (text || "").trim();
  }

  const resolvedKey = (apiKey && apiKey.trim()) || (uid ? (await loadLocalGroqKey(uid)).trim() : "");
  if (!resolvedKey) {
    throw new Error("Groq API key is missing. Add your key in Settings -> Data & System.");
  }

  const formData = new FormData();
  // Name the file based on mime type or default to webm
  const mime = (audioBlob.type || "").toLowerCase();
  const extension = mime.includes("mp4") ? "mp4" : mime.includes("ogg") ? "ogg" : "webm";
  formData.append("file", audioBlob, `recording.${extension}`);
  formData.append("model", "whisper-large-v3");
  formData.append("response_format", "json");
  formData.append("temperature", "0");

  if (language) {
    const safeLang = language.trim();
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,4})?$/.test(safeLang)) {
      throw new Error("Invalid transcription language code.");
    }
    formData.append("language", safeLang);
  }
  if (prompt) {
    formData.append("prompt", sanitizeText(prompt, 500));
  }

  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resolvedKey}`,
    },
    body: formData,
    signal,
  });

  if (!response.ok) {
    let errorDetail = "";
    try {
      const errJson = await response.json();
      errorDetail = sanitizeText(String(errJson.error?.message || response.statusText || ""), 180);
    } catch {
      const rawText = await response.text().catch(() => "");
      errorDetail = sanitizeText(rawText, 180);
    }

    if (response.status === 401) {
      throw new Error("Invalid Groq API key. Please check your key in Settings.");
    }
    if (response.status === 429) {
      throw new Error("Groq rate limit exceeded. Please wait a moment and try again.");
    }
    throw new Error(`Groq transcription failed (${response.status}): ${errorDetail}`);
  }

  const data = await response.json();
  return (data.text || "").trim();
}

/**
 * Validates a Groq API key (or the DPAPI-stored vault key when candidateKey is omitted).
 */
export async function testGroqApiKey(
  input: string | { uid?: string; candidateKey?: string }
): Promise<{ valid: boolean; error?: string }> {
  const uid = typeof input === "string" ? "local_user" : input.uid || "local_user";
  const candidateKey = typeof input === "string" ? input : input.candidateKey || "";

  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<{ valid: boolean; error?: string }>("groq_test_key", {
        uid,
        candidateKey: candidateKey.trim() || null,
      });
    } catch (err: unknown) {
      return {
        valid: false,
        error: err instanceof Error ? err.message : "Failed to verify API key via vault.",
      };
    }
  }

  const keyToTest = candidateKey.trim() || (typeof input !== "string" && input.uid ? (await loadLocalGroqKey(input.uid)).trim() : "");
  if (!keyToTest) {
    return { valid: false, error: "API key is required." };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch("https://api.groq.com/openai/v1/models", {
      headers: {
        Authorization: `Bearer ${keyToTest}`,
      },
      signal: controller.signal,
    });

    if (res.ok) {
      return { valid: true };
    }

    if (res.status === 401) {
      return { valid: false, error: "Invalid API key." };
    }
    return { valid: false, error: `Verification failed with HTTP ${res.status}.` };
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      return { valid: false, error: "Verification timed out. Check your connection and retry." };
    }
    return {
      valid: false,
      error: err instanceof Error ? err.message : "Network error verifying API key.",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
