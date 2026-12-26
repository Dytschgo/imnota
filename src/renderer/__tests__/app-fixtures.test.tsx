import './app-fixtures';
import { expect, it } from 'vitest';

const inheritedPlatform = navigator.platform;
it('allows a platform override for one app test', () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'g5-platform-override' });
  expect(navigator.platform).toBe('g5-platform-override');
});
it('restores the inherited platform after the previous app test', () => {
  expect(navigator.platform).toBe(inheritedPlatform);
  expect(Object.hasOwn(navigator, 'platform')).toBe(false);
});
