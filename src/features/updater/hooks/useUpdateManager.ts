import { create } from 'zustand';
import { isTauri } from '../../../shared/utils/tauri';

// ─── State types ─────────────────────────────────────────────────
export type UpdatePhase =
  | 'idle'         // No update / browser mode
  | 'checking'     // Polling endpoint
  | 'available'    // Update found, waiting for user
  | 'downloading'  // Actively downloading
  | 'ready'        // Downloaded + installed, awaiting reboot
  | 'error';       // Something broke

export interface UpdateProgress {
  downloaded: number;
  total: number;
  percent: number;
}

export interface UpdateInfo {
  version: string;
  body: string | null;
}

export interface UpdaterState {
  phase: UpdatePhase;
  progress: UpdateProgress | null;
  updateInfo: UpdateInfo | null;
  error: string | null;
  dismissed: boolean;
  updateRef: any;

  // Actions
  checkForUpdates: (manual?: boolean) => Promise<void>;
  startUpdate: () => Promise<void>;
  reboot: () => Promise<void>;
  dismiss: () => void;
}

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  phase: 'idle',
  progress: null,
  updateInfo: null,
  error: null,
  dismissed: false,
  updateRef: null,

  checkForUpdates: async (manual = false) => {
    if (!isTauri()) return;

    const currentPhase = get().phase;
    if (
      currentPhase === 'checking' ||
      currentPhase === 'downloading' ||
      currentPhase === 'ready'
    ) {
      return;
    }

    try {
      set({
        phase: 'checking',
        ...(manual ? { dismissed: false, error: null } : {}),
      });

      // Dynamic import — never bundled into browser builds
      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();

      const oldRef = get().updateRef;
      if (update) {
        const isNewerVersion = get().updateInfo?.version !== update.version;
        if (oldRef && oldRef !== update && typeof oldRef.close === 'function') {
          oldRef.close().catch(() => {});
        }
        set({
          updateRef: update,
          updateInfo: {
            version: update.version,
            body: update.body || null,
          },
          phase: 'available',
          error: null,
          dismissed: manual || isNewerVersion ? false : get().dismissed,
        });
      } else {
        if (oldRef && typeof oldRef.close === 'function') {
          oldRef.close().catch(() => {});
        }
        set({
          phase: 'idle',
          updateRef: null,
          updateInfo: null,
          error: null,
        });
        if (manual) {
          window.dispatchEvent(new CustomEvent('w:toast', { detail: '[ ALREADY UP TO DATE ]' }));
        }
      }
    } catch (err) {
      console.error('[Evolution Protocol] Update check failed:', err);
      set({
        phase: 'error',
        error: err instanceof Error ? err.message : 'Update check failed.',
      });
      if (manual) {
        const msg = err instanceof Error ? err.message : String(err);
        window.dispatchEvent(new CustomEvent('w:toast', { detail: `[ UPDATE CHECK FAILED: ${msg.slice(0, 80)} ]` }));
      }
    }
  },

  startUpdate: async () => {
    let { updateRef, phase } = get();
    if (phase !== 'available' && phase !== 'error') return;

    if (!updateRef) {
      if (!isTauri()) return;
      try {
        set({ phase: 'checking', error: null, dismissed: false });
        const { check } = await import('@tauri-apps/plugin-updater');
        const freshUpdate = await check();
        if (!freshUpdate) {
          set({ phase: 'idle', updateRef: null, updateInfo: null });
          return;
        }
        updateRef = freshUpdate;
        set({
          updateRef: freshUpdate,
          updateInfo: {
            version: freshUpdate.version,
            body: freshUpdate.body || null,
          },
          phase: 'available',
        });
      } catch (err) {
        console.error('[Evolution Protocol] Update re-check failed:', err);
        set({
          error: 'Update check failed. Try again later.',
          phase: 'error',
          progress: null,
        });
        return;
      }
    }

    // Transition to downloading before awaits so double-clicks cannot launch concurrent downloads
    set({ phase: 'downloading', error: null });

    try {
      // Safety flush: ensure all notes are saved to $APPDATA disk and GDrive before updating
      try {
        const { flushAllNotesToDisk } = await import('../../logs/services/localLogService');
        await flushAllNotesToDisk();
      } catch (err) {
        console.warn('[Evolution Protocol] Pre-update notes flush to disk failed:', err);
      }

      try {
        const { runBackgroundSync } = await import('../../../shared/services/googleDriveService');
        await runBackgroundSync();
      } catch (err) {
        console.warn('[Evolution Protocol] Pre-update GDrive sync failed:', err);
      }

      let downloadedBytes = 0;
      let totalBytes = 0;

      await updateRef.downloadAndInstall((event: any) => {
        switch (event.event) {
          case 'Started':
            totalBytes = event.data?.contentLength || 0;
            set({ progress: { downloaded: 0, total: totalBytes, percent: 0 } });
            break;
          case 'Progress': {
            downloadedBytes += event.data?.chunkLength || 0;
            const percent =
              totalBytes > 0
                ? Math.min(Math.round((downloadedBytes / totalBytes) * 100), 100)
                : 0;
            set({ progress: { downloaded: downloadedBytes, total: totalBytes, percent } });
            break;
          }
          case 'Finished': {
            const finalTotal = totalBytes > 0 ? totalBytes : downloadedBytes;
            set({ progress: { downloaded: finalTotal, total: finalTotal, percent: 100 } });
            break;
          }
        }
      });

      // Download complete — waiting for user to trigger reboot
      set({ phase: 'ready' });
    } catch (err) {
      console.error('[Evolution Protocol] Download failed:', err);
      set({
        error: 'Update download failed. Try again later.',
        phase: 'error',
        progress: null,
      });
    }
  },

  reboot: async () => {
    try {
      try {
        const { flushAllNotesToDisk } = await import('../../logs/services/localLogService');
        await flushAllNotesToDisk();
      } catch (err) {
        console.warn('[Evolution Protocol] Pre-reboot notes flush failed:', err);
      }

      // Tell Rust to allow window closing right before relaunch so failed downloads never unlock close
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('allow_app_close');
      } catch (err) {
        console.warn('[Evolution Protocol] Failed to call allow_app_close:', err);
      }

      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (err) {
      console.error('[Evolution Protocol] Relaunch failed:', err);
      // Re-lock window close so closing the app later still hides to tray.
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('disallow_app_close');
      } catch {
        /* ignore fallback failure */
      }
      // Stay in 'ready' so retry invokes reboot() instead of re-downloading the package
      set({
        error: 'Relaunch failed. Please try restarting again.',
        phase: 'ready',
      });
    }
  },

  dismiss: () => set({ dismissed: true }),
}));

// Compatibility hook matching the previous signature
export function useUpdateManager() {
  const store = useUpdaterStore();
  const effectivePhase = store.dismissed ? 'idle' : store.phase;

  return {
    phase: effectivePhase,
    progress: store.progress,
    updateInfo: store.updateInfo,
    error: store.error,
    startUpdate: store.startUpdate,
    reboot: store.reboot,
    dismiss: store.dismiss,
  };
}

let initialized = false;
export function initUpdater() {
  if (initialized || !isTauri()) return;
  initialized = true;

  // Auto-check on startup
  setTimeout(() => {
    useUpdaterStore.getState().checkForUpdates(false);
  }, 5000);

  // Listen for manual checks
  window.addEventListener('w:check-update', () => {
    useUpdaterStore.getState().checkForUpdates(true);
  });
}
