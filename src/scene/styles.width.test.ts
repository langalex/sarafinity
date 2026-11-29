import { describe, expect, it } from 'vite-plus/test';
import { StyleTable } from './styles.ts';

const INK = {
  colorHex: '#1a1a1a',
  opacity: 1,
  widthWorld: 4,
  blend: 'source-over',
  preset: 'ink',
} as const;

describe('StyleTable.maxWidthWorld', () => {
  it('is zero for an empty table, so a query rect is never inflated by a phantom style', () => {
    expect(new StyleTable().maxWidthWorld()).toBe(0);
  });

  it('reports the widest interned style', () => {
    const table = new StyleTable();
    table.intern(INK);
    table.intern({ ...INK, widthWorld: 12 });
    table.intern({ ...INK, widthWorld: 2, colorHex: '#2b6cb0' });
    expect(table.maxWidthWorld()).toBe(12);
  });

  it('counts a style added by define, so a loaded document is covered', () => {
    const table = new StyleTable();
    table.define(1, { ...INK, widthWorld: 30 });
    expect(table.maxWidthWorld()).toBe(30);
  });
});
