import { describe, expect, it } from 'vitest';
import { createLocalStorage, type StorageLike } from './local-storage.ts';

/** A storage double that can fail on either operation. */
class ThrowingStorage implements StorageLike {
  public failRead = false;
  public failWrite = false;
  public value: string | null = null;

  getItem(): string | null {
    if (this.failRead) {
      throw new DOMException('blocked', 'SecurityError');
    }
    return this.value;
  }

  setItem(_key: string, next: string): void {
    if (this.failWrite) {
      throw new DOMException('full', 'QuotaExceededError');
    }
    this.value = next;
  }
}

describe('the localStorage adapter', () => {
  it('reads and writes through to the backing store', () => {
    const backing = new ThrowingStorage();
    const storage = createLocalStorage('key', backing);
    storage.write('{"a":1}');
    expect(storage.read()).toBe('{"a":1}');
  });

  it('reads null when there is no backing store', () => {
    expect(createLocalStorage('key', null).read()).toBeNull();
  });

  it('treats a write with no backing store as a no-op rather than throwing', () => {
    expect(() => {
      createLocalStorage('key', null).write('{}');
    }).not.toThrow();
  });

  it('returns null and reports a blocked read instead of throwing', () => {
    const backing = new ThrowingStorage();
    backing.failRead = true;
    const failures: string[] = [];
    const storage = createLocalStorage('key', backing, (reason) => failures.push(reason));
    expect(storage.read()).toBeNull();
    expect(failures).toEqual(['read']);
  });

  it('swallows a quota failure on write and reports it', () => {
    const backing = new ThrowingStorage();
    backing.failWrite = true;
    const failures: string[] = [];
    const storage = createLocalStorage('key', backing, (reason) => failures.push(reason));
    expect(() => {
      storage.write('{}');
    }).not.toThrow();
    expect(failures).toEqual(['write']);
  });

  it('does not call the failure sink on a successful operation', () => {
    const backing = new ThrowingStorage();
    const failures: string[] = [];
    const storage = createLocalStorage('key', backing, (reason) => failures.push(reason));
    storage.write('{}');
    storage.read();
    expect(failures).toEqual([]);
  });
});
