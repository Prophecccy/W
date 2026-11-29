/**
 * Shared cancellation helpers for speech-to-text providers.
 */
export class TranscriptionCancelledError extends Error {
  constructor(message = "Transcription cancelled.") {
    super(message);
    this.name = "TranscriptionCancelledError";
  }
}

export function isTranscriptionCancelledError(err: unknown): boolean {
  if (err instanceof TranscriptionCancelledError) return true;
  if (err instanceof Error && err.name === "AbortError") return true;
  return typeof DOMException !== "undefined" && err instanceof DOMException && err.name === "AbortError";
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new TranscriptionCancelledError();
  }
}

export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new TranscriptionCancelledError());
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new TranscriptionCancelledError());
    };
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        cleanup();
        resolve(val);
      },
      (err) => {
        cleanup();
        reject(err);
      }
    );
  });
}
