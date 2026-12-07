import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
import { FAMILIES, type Family, type StateView } from "../shared/model";
import { getState } from "../shared/rpc";

const IDLE_POLL_MS = 20_000;
export const VISIBLE_POLL_MS = 5_000;
const ACTIVE_POLL_MS = 1_500;

export interface StoreSnapshot {
  state: StateView | null;
  error: string | null;
}

export interface AccountsStore {
  start(): void;
  stop(): void;
  rpc<InputSchema extends ZodType, OutputSchema extends ZodType>(
    contract: PluginRpcContract<InputSchema, OutputSchema>,
    input: ZodInput<InputSchema>,
    options?: { skipStateRefresh?: boolean },
  ): Promise<ZodOutput<OutputSchema>>;
  readonly current: StoreSnapshot;
  subscribe(listener: () => void): () => void;
  getSnapshot(): StoreSnapshot;
  watch(intervalMs: number): () => void;
  watchClosely(): () => void;
  refresh(options?: { refreshUsage?: boolean; fresh?: boolean }): Promise<void>;
}

/** Closure-based store (Hermes-safe on iOS/Android). */
export function createStore(client: PluginClientContext): AccountsStore {
  let snapshot: StoreSnapshot = { state: null, error: null };
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let issued = 0;
  let published = 0;
  let stopped = false;
  const watchers: number[] = [];

  const publish = (next: StoreSnapshot) => {
    if (stopped) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };

  const schedule = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    const loginActive = snapshot.state?.logins.some((login) => isOpen(login.step)) ?? false;
    const cliInstallActive =
      snapshot.state?.cliEnvironment?.jobs.some((job) => job.status === "running") ?? false;
    const delay = Math.min(
      IDLE_POLL_MS,
      loginActive || cliInstallActive ? ACTIVE_POLL_MS : IDLE_POLL_MS,
      ...watchers,
    );
    timer = setTimeout(() => void refresh(), delay);
  };

  const refresh = (options: { refreshUsage?: boolean; fresh?: boolean } = {}): Promise<void> => {
    if (inFlight && !options.refreshUsage) {
      if (!options.fresh) return inFlight;
      return inFlight.then(() => refresh({ refreshUsage: options.refreshUsage }));
    }
    const sequence = ++issued;
    const run = client
      .rpc(getState, { refreshUsage: options.refreshUsage })
      .then((state) => {
        if (sequence >= published) {
          published = sequence;
          publish({ state, error: null });
        }
      })
      .catch((error: unknown) => {
        if (sequence >= published) publish({ state: snapshot.state, error: describe(error) });
      })
      .finally(() => {
        if (inFlight === run) inFlight = null;
        schedule();
      });
    inFlight = run;
    return run;
  };

  const watch = (intervalMs: number): (() => void) => {
    watchers.push(intervalMs);
    schedule();
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      const index = watchers.indexOf(intervalMs);
      if (index >= 0) watchers.splice(index, 1);
      schedule();
    };
  };

  return {
    start: () => void refresh(),
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      listeners.clear();
    },
    rpc: async (contract, input, options) => {
      try {
        return await client.rpc(contract, input as never);
      } finally {
        if (!options?.skipStateRefresh) void refresh({ fresh: true });
      }
    },
    get current() {
      return snapshot;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    watch,
    watchClosely: () => watch(ACTIVE_POLL_MS),
    refresh,
  };
}

function isOpen(step: string): boolean {
  return step === "starting" || step === "waiting" || step === "verifying";
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useStore(store: AccountsStore): StoreSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Always show all 4 supported provider sections so uninstalled CLIs remain visible with status badges. */
export function visibleFamilies(_state: StateView | null): Family[] {
  return [...FAMILIES];
}
