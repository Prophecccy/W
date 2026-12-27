import { set, get, del } from 'idb-keyval';
import { Wallpapers } from '../types';
import { auth } from '../services/localDb';

const LEGACY_WP_PREFIX = 'wallpaper_';
const channel: BroadcastChannel | null =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('w_channel') : null;

interface ActiveWallpaperEntry {
  url: string;
  dirty: boolean;
}

const activeUrls = new Map<string, ActiveWallpaperEntry>();
const URL_REVOKE_GRACE_MS = 30_000;

function scheduleRevokeUrl(url: string): void {
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }, URL_REVOKE_GRACE_MS);
}

if (channel) {
  channel.addEventListener('message', (e: MessageEvent) => {
    if (e.data?.type !== 'WALLPAPER_CHANGED') return;
    const slot = e.data.slot as keyof Wallpapers | undefined;
    if (slot) {
      const key = getScopedWallpaperKey(slot);
      const entry = activeUrls.get(key);
      if (entry) entry.dirty = true;
    } else {
      for (const entry of activeUrls.values()) {
        entry.dirty = true;
      }
    }
  });
}

function getScopedWallpaperKey(slot: keyof Wallpapers): string {
  const uid = (auth.currentUser?.uid || 'local_user').replace(/[^A-Za-z0-9_-]/g, '_');
  return `wallpaper_${uid}_${slot}`;
}

export async function setLocalWallpaper(slot: keyof Wallpapers, blob: Blob): Promise<string> {
  const key = getScopedWallpaperKey(slot);
  await set(key, blob);

  const prev = activeUrls.get(key);
  const url = URL.createObjectURL(blob);
  activeUrls.set(key, { url, dirty: false });
  if (prev && prev.url !== url) {
    scheduleRevokeUrl(prev.url);
  }

  channel?.postMessage({ type: 'WALLPAPER_CHANGED', slot });
  window.dispatchEvent(new Event('wallpaper-changed'));
  return url;
}

export async function getLocalWallpaper(slot: keyof Wallpapers): Promise<string | null> {
  const key = getScopedWallpaperKey(slot);
  const existing = activeUrls.get(key);
  if (existing && !existing.dirty) {
    return existing.url;
  }

  let blob = await get<Blob>(key);

  if (!blob) {
    const legacyKey = `${LEGACY_WP_PREFIX}${slot}`;
    const legacyBlob = await get<Blob>(legacyKey);
    if (legacyBlob) {
      blob = legacyBlob;
      await set(key, legacyBlob).catch(() => {});
      await del(legacyKey).catch(() => {});
    }
  }

  if (!blob) {
    if (existing) {
      activeUrls.delete(key);
      scheduleRevokeUrl(existing.url);
    }
    return null;
  }

  const url = URL.createObjectURL(blob);
  activeUrls.set(key, { url, dirty: false });
  if (existing && existing.url !== url) {
    scheduleRevokeUrl(existing.url);
  }
  return url;
}

export async function removeLocalWallpaper(slot: keyof Wallpapers): Promise<void> {
  const key = getScopedWallpaperKey(slot);
  await del(key);
  await del(`${LEGACY_WP_PREFIX}${slot}`).catch(() => {});

  const prev = activeUrls.get(key);
  if (prev) {
    activeUrls.delete(key);
    scheduleRevokeUrl(prev.url);
  }

  channel?.postMessage({ type: 'WALLPAPER_CHANGED', slot });
  window.dispatchEvent(new Event('wallpaper-changed'));
}

export async function getAllLocalWallpapers(): Promise<Wallpapers> {
  const desktop = await getLocalWallpaper("desktop");
  const widget = await getLocalWallpaper("widget");
  const mobile = await getLocalWallpaper("mobile");

  return { desktop, widget, mobile };
}

export function clearLocalWallpaperCache(): void {
  for (const entry of activeUrls.values()) {
    try {
      URL.revokeObjectURL(entry.url);
    } catch {
      /* ignore */
    }
  }
  activeUrls.clear();
}
