/**
 * Per-device display/audio preferences. These are the ONLY things kept in
 * localStorage; auction state always comes from the server.
 */
import { useSyncExternalStore } from 'react';

export interface DevicePrefs {
  muted: boolean;
  volume: number;
  reducedMotion: boolean;
}

const listeners = new Set<() => void>();
const cache = new Map<string, DevicePrefs>();

function keyFor(scope: string) {
  return `tsa-prefs:${scope}`;
}

export function defaultPrefs(scope: string): DevicePrefs {
  // The projector is the main audio device; phones/laptops start muted.
  return { muted: scope !== 'projector', volume: 90, reducedMotion: false };
}

export function getPrefs(scope: string): DevicePrefs {
  const hit = cache.get(scope);
  if (hit) return hit;
  let value = defaultPrefs(scope);
  try {
    const raw = localStorage.getItem(keyFor(scope));
    if (raw) value = { ...value, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  cache.set(scope, value);
  return value;
}

export function setPrefs(scope: string, patch: Partial<DevicePrefs>) {
  const next = { ...getPrefs(scope), ...patch };
  cache.set(scope, next);
  try {
    localStorage.setItem(keyFor(scope), JSON.stringify(next));
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function usePrefs(scope: string): [DevicePrefs, (p: Partial<DevicePrefs>) => void] {
  const value = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => getPrefs(scope),
  );
  return [value, (p) => setPrefs(scope, p)];
}

export function getLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function setLocal(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}
