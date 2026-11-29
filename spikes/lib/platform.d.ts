/**
 * Type augmentations for spike-only platform APIs.
 *
 * These members are real in Safari 17+ (and Chromium) but are missing from
 * TypeScript's DOM library as of the versions this repo pins. Declaring them
 * here keeps the spikes type-checked instead of falling back to `any`, which is
 * banned (AGENTS.md §3).
 *
 * Scoped to `spikes/` via `spikes/tsconfig.json`; production code must not rely
 * on these declarations.
 */

declare global {
  interface FileSystemFileHandle {
    /**
     * Creates a synchronous access handle. Worker-only on Safari (plan §9.6).
     */
    createSyncAccessHandle?(): Promise<FileSystemSyncAccessHandleLike>;
  }

  /** Subset of `FileSystemSyncAccessHandle` this repo actually uses. */
  interface FileSystemSyncAccessHandleLike {
    read(buffer: AllowSharedBufferSource, options?: { readonly at?: number }): number;
    write(buffer: AllowSharedBufferSource, options?: { readonly at?: number }): number;
    getSize(): number;
    flush(): void;
    truncate(newSize: number): void;
    close(): void;
  }

  var FileSystemSyncAccessHandle: unknown;
}

export {};
