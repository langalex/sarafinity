import { describe, expect, it } from 'vite-plus/test';
import {
  INSTALL_HINT_BODY,
  INSTALL_HINT_TITLE,
  shouldShowInstallHint,
  type InstallHintEnvironment,
} from './install-hint.ts';

/**
 * The hint exists to replace a missing install prompt on iPad (plan §11.5), so
 * the only thing worth testing is *when* it appears: iOS Safari, and never when
 * the app was already launched from the Home Screen. Everything else is copy.
 */

const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const MAC_SAFARI_UA = IPAD_DESKTOP_SAFARI_UA;
const ANDROID_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

function environment(overrides: Partial<InstallHintEnvironment> = {}): InstallHintEnvironment {
  return {
    userAgent: IPHONE_SAFARI_UA,
    maxTouchPoints: 5,
    navigatorStandalone: false,
    displayModeStandalone: false,
    ...overrides,
  };
}

describe('shouldShowInstallHint', () => {
  it('shows on an iPhone in Safari', () => {
    expect(shouldShowInstallHint(environment())).toBe(true);
  });

  it('shows on an iPad reporting the desktop user agent, which iOS 13 chose to avoid mobile sites', () => {
    expect(
      shouldShowInstallHint(environment({ userAgent: IPAD_DESKTOP_SAFARI_UA, maxTouchPoints: 5 })),
    ).toBe(true);
  });

  it('hides when Safari launched the app from the Home Screen', () => {
    expect(shouldShowInstallHint(environment({ navigatorStandalone: true }))).toBe(false);
  });

  it('hides when the browser reports standalone display mode', () => {
    expect(shouldShowInstallHint(environment({ displayModeStandalone: true }))).toBe(false);
  });

  it('hides in other iOS browsers, which cannot add a site to the Home Screen', () => {
    const offenders = [
      'CriOS/126.0',
      'FxiOS/127.0',
      'EdgiOS/126.0',
      'OPiOS/2.2',
      'GSA/300.0',
    ].filter((token) => {
      const userAgent = IPHONE_SAFARI_UA.replace('Safari/604.1', `${token} Safari/604.1`);
      return shouldShowInstallHint(environment({ userAgent }));
    });
    expect(offenders).toEqual([]);
  });

  it('hides in an in-app browser that omits Safari from its user agent', () => {
    const userAgent =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
      '(KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0';
    expect(shouldShowInstallHint(environment({ userAgent }))).toBe(false);
  });

  it('hides on desktop Safari, where the address-bar install flow is different', () => {
    expect(
      shouldShowInstallHint(environment({ userAgent: MAC_SAFARI_UA, maxTouchPoints: 0 })),
    ).toBe(false);
  });

  it('hides on Android Chrome', () => {
    expect(
      shouldShowInstallHint(environment({ userAgent: ANDROID_CHROME_UA, maxTouchPoints: 5 })),
    ).toBe(false);
  });
});

describe('the hint copy', () => {
  it('names the app in the heading and the instruction', () => {
    expect(INSTALL_HINT_TITLE).toBe('Add Infina to your Home Screen');
    expect(INSTALL_HINT_BODY).toContain('Infina');
  });

  it('promises nothing about offline, which the app cannot do until the service worker is M5-11', () => {
    expect(INSTALL_HINT_BODY).not.toMatch(/offline|without signal/i);
  });
});
