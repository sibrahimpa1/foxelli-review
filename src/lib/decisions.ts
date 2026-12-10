"use client";
import { useSyncExternalStore } from "react";

// A strategist's keep/dismiss call on each AI note, kept in this browser only.
export type Decision = "keep" | "dismiss";
type Store = Record<string, Decision>;

const KEY = "cr_decisions_v1";
const listeners = new Set<() => void>();
let cache: Store | null = null;
const EMPTY: Store = {};

function read(): Store {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Store; } catch { cache = {}; }
  return cache;
}

export function setDecision(id: string, d: Decision | null) {
  const next = { ...read() };
  if (d) next[id] = d; else delete next[id];
  cache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage full or blocked: keep in memory */ }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) { cache = null; l(); } };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(l); window.removeEventListener("storage", onStorage); };
}

export function useDecisions(): Store {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

export const noteId = (series: string, episode: string, v: number, i: number) => `${series}|${episode}|v${v}|${i}`;
