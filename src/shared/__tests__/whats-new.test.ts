// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  compareWhatsNewVersions,
  findWhatsNewRelease,
  releaseChannelForVersion,
  shouldShowWhatsNew,
} from '../whats-new';

describe('what’s new releases', () => {
  it('shows the 0.5 highlights for both channels while preserving older release notes', () => {
    const release = findWhatsNewRelease('0.5.0-nightly.20261114.1');
    expect(release?.channel).toBe('nightly');
    expect(release?.features.map((feature) => feature.id)).toEqual([
      'quick-capture',
      'screenshot-comparison',
      'exact-agent-handoff',
    ]);
    expect(release?.features.every((feature) => feature.imageSrc?.includes('whats-new-050-'))).toBe(true);
    expect(findWhatsNewRelease('0.4.0-nightly.20261114.1')?.features[0]?.id).toBe('capture-all-displays');
    expect(findWhatsNewRelease('0.4.0')?.features[0]?.id).toBe('capture-timing');
    const stable = findWhatsNewRelease('0.5.0');
    expect(stable?.channel).toBe('stable');
    expect(stable?.features).toEqual(release?.features);
    expect(stable?.features[0]?.action).toEqual({ kind: 'settings', category: 'Features' });
  });

  it('gates release content at the nightly boundary and preserves stable releases', () => {
    expect(findWhatsNewRelease('0.2.9-nightly.20260924.36070290089')?.features.at(-1)?.id).toBe(
      'capture-choose-display',
    );
    expect(findWhatsNewRelease('0.2.9-nightly.20260925.1')?.features[0]?.id).toBe('capture-all-displays');
    expect(findWhatsNewRelease('0.2.8')?.features.at(-1)?.id).toBe('capture-display');
    expect(findWhatsNewRelease('0.2.9')?.features[0]?.id).toBe('capture-all-displays');
    const release = findWhatsNewRelease('0.3.0');
    expect(release?.channel).toBe('stable');
    expect(release?.channel).toBe('stable');
    expect(release?.features.map((feature) => feature.id)).toEqual([
      'capture-all-displays',
      'readable-marks',
      'agent-access',
    ]);
    expect(findWhatsNewRelease('0.2.8-nightly.20260919.35412472439')?.features[0]?.id).toBe('updates');
    const next = findWhatsNewRelease('0.2.8-nightly.20260919.35412472440');
    expect(next?.features.map((feature) => feature.id)).toEqual([
      'update-hover',
      'copy-variants',
      'capture-choose-display',
    ]);
    expect(findWhatsNewRelease('0.2.8')?.features[0]?.id).toBe('updates');
  });

  it('orders Imnota stable and nightly versions without using lexical comparison', () => {
    expect(compareWhatsNewVersions('0.2.10', '0.2.9')).toBeGreaterThan(0);
    expect(compareWhatsNewVersions('0.2.7', '0.2.7-nightly.20260919.1')).toBeGreaterThan(0);
    expect(compareWhatsNewVersions('0.2.7-nightly.20260920.1', '0.2.7-nightly.20260919.9')).toBeGreaterThan(
      0,
    );
    expect(compareWhatsNewVersions('unknown', '0.2.7')).toBeNull();
    expect(compareWhatsNewVersions('9007199254740992.0.0', '0.5.0')).toBeNull();
    expect(compareWhatsNewVersions('0.5.0', '9007199254740992.0.0')).toBeNull();
    expect(releaseChannelForVersion('9007199254740992.0.0')).toBe('stable');
  });

  it('uses the installed build channel and excludes the preceding nightly', () => {
    expect(releaseChannelForVersion('0.2.8-nightly.20260918.35402081017')).toBe('nightly');
    expect(findWhatsNewRelease('0.2.8-nightly.20260918.35402081016')).toBeUndefined();
    expect(findWhatsNewRelease('0.2.8-nightly.20260918.35402081017')?.channel).toBe('nightly');
    expect(findWhatsNewRelease('0.2.8-nightly.20260918.35402081017')?.features[0]?.imageSrc).toMatch(
      /whats-new-updates\.png$/,
    );
    expect(findWhatsNewRelease('0.2.8-nightly.20260918.35402081017')?.features[1]?.imageSrc).toMatch(
      /whats-new-handoff\.png$/,
    );
    expect(findWhatsNewRelease('0.2.8-nightly.20260918.35402081017')?.features[2]?.imageSrc).toMatch(
      /whats-new-capture-chooser\.png$/,
    );
    expect(findWhatsNewRelease('0.2.7')).toBeUndefined();
    expect(findWhatsNewRelease('0.2.8')?.channel).toBe('stable');
  });

  it('shows each eligible release only when the installed version is newer than its acknowledgement', () => {
    const release = findWhatsNewRelease('0.2.8');
    expect(shouldShowWhatsNew('0.2.8', undefined, release)).toBe(true);
    expect(shouldShowWhatsNew('0.2.8', '0.2.8', release)).toBe(false);
    expect(shouldShowWhatsNew('0.2.8', '0.2.9', release)).toBe(false);
    expect(shouldShowWhatsNew('0.2.9', '0.2.8', release)).toBe(true);
    expect(shouldShowWhatsNew('0.2.8', 'not-a-version', release)).toBe(true);
    expect(shouldShowWhatsNew('0.2.8', undefined, undefined)).toBe(false);
    expect(shouldShowWhatsNew(undefined, undefined, release)).toBe(false);
  });
});
