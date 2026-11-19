import { useSyncExternalStore } from "react";
import { BAG_STORAGE_KEY, sanitizeBag, type BagLine } from "./bag";

/**
 * Browser store for the bag: localStorage plus an in-memory snapshot, shared by every component through
 * useSyncExternalStore. Other tabs stay in sync through the `storage` event. Storage failures (private mode,
 * quota) degrade to an in-memory bag for this tab.
 */
const EMPTY: BagLine[] = [];
let snapshot: BagLine[] | null = null;
const listeners = new Set<() => void>();

function read(): BagLine[] {
  try {
    return sanitizeBag(JSON.parse(window.localStorage.getItem(BAG_STORAGE_KEY) ?? "[]"));
  } catch {
    return EMPTY;
  }
}

function getSnapshot(): BagLine[] {
  if (snapshot === null) snapshot = read();
  return snapshot;
}

function getServerSnapshot(): BagLine[] {
  return EMPTY;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== BAG_STORAGE_KEY && event.key !== null) return;
    snapshot = read();
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Applies a change to the bag, persists it and notifies every subscriber. */
export function updateBag(change: (lines: BagLine[]) => BagLine[]): BagLine[] {
  const next = sanitizeBag(change(getSnapshot()));
  snapshot = next;
  try {
    window.localStorage.setItem(BAG_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: keep the in-memory bag for this tab.
  }
  listeners.forEach((l) => l());
  return next;
}

/** The current bag. Empty during server rendering and hydration, then the stored bag. */
export function useBag(): BagLine[] {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

const noop = () => () => {};
/** False during server rendering and hydration, true once the stored bag can be read. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
}
