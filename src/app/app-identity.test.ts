/**
 * The name the app presents itself as (ADR 0027).
 *
 * Both files that carry it are static, so the test reads them instead of
 * mounting the app: `index.html` is the document Safari labels a Home Screen
 * shortcut with, and `public/manifest.webmanifest` is what the install prompt
 * reads. Nothing at runtime re-derives either, so a rename that misses one of
 * them would only surface on a device.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const INDEX_HTML = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

/** Parsed as `unknown`: the manifest is boundary data and is not trusted. */
const MANIFEST: unknown = JSON.parse(
  readFileSync(new URL('../../public/manifest.webmanifest', import.meta.url), 'utf8'),
);

describe('the app identity', () => {
  it('names the app in the page title', () => {
    expect(INDEX_HTML).toContain('<title>Infina</title>');
  });

  it('names the app in the iOS Home Screen title', () => {
    expect(INDEX_HTML).toMatch(/<meta\s+name="apple-mobile-web-app-title"\s+content="Infina"/);
  });

  it('links the manifest through the deploy base path', () => {
    expect(INDEX_HTML).toMatch(/<link\s+rel="manifest"\s+href="\.\/manifest\.webmanifest"/);
  });

  it('carries no leftover of the old name in the shell document', () => {
    expect(INDEX_HTML).not.toContain('Sarafinity');
  });

  it('names the app and asks for standalone in the manifest', () => {
    expect(MANIFEST).toMatchObject({
      name: 'Infina',
      short_name: 'Infina',
      display: 'standalone',
    });
  });

  it('paints the manifest chrome in the document paper colour', () => {
    expect(MANIFEST).toMatchObject({
      background_color: '#FFFFFF',
      theme_color: '#FFFFFF',
    });
  });

  it('scopes the manifest to the directory it is served from', () => {
    expect(MANIFEST).toMatchObject({ start_url: '.', scope: '.' });
  });
});
