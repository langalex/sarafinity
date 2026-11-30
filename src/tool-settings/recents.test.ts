import { describe, expect, it } from 'vitest';
import { RECENTS_LIMIT, RecentsList } from './recents.ts';

describe('the recents row', () => {
  it('is empty until a non-palette colour is used', () => {
    const recents = new RecentsList();
    expect(recents.entries()).toEqual([]);
    expect(recents.isEmpty()).toBe(true);
  });

  it('holds at most five colours', () => {
    const recents = new RecentsList();
    for (const hex of ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666']) {
      recents.record(hex);
    }
    expect(recents.entries()).toHaveLength(RECENTS_LIMIT);
  });

  it('keeps the newest colour first', () => {
    const recents = new RecentsList();
    recents.record('#111111');
    recents.record('#222222');
    expect(recents.entries()).toEqual(['#222222', '#111111']);
  });

  it('evicts the oldest when full', () => {
    const recents = new RecentsList();
    for (const hex of ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666']) {
      recents.record(hex);
    }
    expect(recents.entries()).toEqual(['#666666', '#555555', '#444444', '#333333', '#222222']);
  });

  it('moves a repeated colour to the front without duplicating it', () => {
    const recents = new RecentsList();
    recents.record('#111111');
    recents.record('#222222');
    recents.record('#111111');
    expect(recents.entries()).toEqual(['#111111', '#222222']);
  });

  it('treats hex case as the same colour', () => {
    const recents = new RecentsList();
    recents.record('#aabbcc');
    recents.record('#AABBCC');
    expect(recents.entries()).toEqual(['#AABBCC']);
  });

  it('normalises to uppercase hex so a stored value round-trips', () => {
    const recents = new RecentsList();
    recents.record('#aabbcc');
    expect(recents.entries()).toEqual(['#AABBCC']);
  });

  it('ignores a colour already in the palette, so the row holds only new mixes', () => {
    const recents = new RecentsList();
    recents.record('#2B6CB0'); // Ocean, a palette colour.
    expect(recents.isEmpty()).toBe(true);
    recents.record('#123456');
    expect(recents.entries()).toEqual(['#123456']);
  });

  it('can be seeded from stored settings and truncates to the limit', () => {
    const recents = RecentsList.from([
      '#111111',
      '#222222',
      '#333333',
      '#444444',
      '#555555',
      '#666666',
    ]);
    expect(recents.entries()).toHaveLength(RECENTS_LIMIT);
    expect(recents.entries()[0]).toBe('#111111');
  });

  it('drops invalid stored values rather than showing an unrenderable swatch', () => {
    const recents = RecentsList.from(['#111111', 'not-a-colour', '#222222']);
    expect(recents.entries()).toEqual(['#111111', '#222222']);
  });

  it('rejects a value that is not a hex colour', () => {
    const recents = new RecentsList();
    expect(() => recents.record('blue')).toThrow(RangeError);
  });
});
