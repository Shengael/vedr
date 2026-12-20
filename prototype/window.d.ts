interface Window {
  __TAURI__?: { core: { invoke: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T> } };
  __TAURI_INTERNALS__?: { invoke(command: string): Promise<unknown> };
  __vedrActiveProfileId?: () => string | null;
  __VEDR_FAST_POLL?: boolean;
}

interface WindowEventMap {
  "vedr:app-menu": CustomEvent<{ action: string }>;
  "vedr:commit-menu": CustomEvent<{ session: number; action: string; id: string; error?: string | null }>;
}
