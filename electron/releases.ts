import { z } from 'zod';
import { compareReleaseVersions, parseReleaseVersion } from '../src/shared/release-version.js';
import type { UpdateChannel } from '../src/shared/types.js';

const repository = 'https://github.com/Dytschgo/imnota';
export const RELEASES_API_URL = 'https://api.github.com/repos/Dytschgo/imnota/releases';
export { compareReleaseVersions, parseReleaseVersion } from '../src/shared/release-version.js';

const releaseSchema = z.object({
  tag_name: z.string().max(120),
  draft: z.boolean(),
  prerelease: z.boolean(),
  body: z.string().max(200_000).nullable().optional(),
  assets: z
    .array(
      z.object({
        name: z.string().max(255),
        size: z.number().positive(),
        browser_download_url: z.string().url(),
      }),
    )
    .max(100),
});
export interface ReleaseCandidate {
  version: string;
  url: string;
  feedUrl: string;
  assetUrls: string[];
  checksumUrl?: string;
  sourceChannel?: UpdateChannel;
  releaseNotes?: string;
}
export function selectRelease(
  value: unknown,
  channel: UpdateChannel,
  platform: string,
): ReleaseCandidate | null {
  const parsed = releaseSchema.safeParse(value);
  if (!parsed.success) return null;
  const release = parsed.data;
  if (release.draft || release.prerelease !== (channel === 'nightly') || !release.tag_name.startsWith('v'))
    return null;
  const version = release.tag_name.slice(1);
  try {
    if ((parseReleaseVersion(version)[3] !== undefined) !== (channel === 'nightly')) return null;
  } catch {
    return null;
  }
  const feedUrl = `${repository}/releases/download/${release.tag_name}/`;
  const manifest = `${channel === 'stable' ? 'latest' : 'nightly'}${platform === 'darwin' ? '-mac' : platform === 'linux' ? '-linux' : ''}.yml`;
  const hasAsset = (test: (name: string) => boolean) =>
    release.assets.some(
      (asset) =>
        test(asset.name) &&
        !/[\\/]/.test(asset.name) &&
        asset.browser_download_url === feedUrl + encodeURIComponent(asset.name),
    );
  if (
    !hasAsset((name) => name === manifest) ||
    !hasAsset((name) =>
      platform === 'darwin'
        ? name.endsWith('-mac.zip')
        : platform === 'win32'
          ? name.endsWith('.exe')
          : name.endsWith('.AppImage'),
    )
  )
    return null;
  const assetUrls = release.assets
    .filter(
      (asset) =>
        !/[\\/]/.test(asset.name) &&
        asset.browser_download_url === feedUrl + encodeURIComponent(asset.name) &&
        (platform === 'darwin'
          ? asset.name.endsWith('-mac.zip') || asset.name.endsWith('.dmg')
          : platform === 'win32'
            ? asset.name.endsWith('.exe')
            : asset.name.endsWith('.AppImage') || asset.name.endsWith('.deb')),
    )
    .map((asset) => asset.browser_download_url);
  return {
    version,
    url: `${repository}/releases/tag/${release.tag_name}`,
    feedUrl,
    assetUrls,
    checksumUrl: hasAsset((name) => name === 'SHA256SUMS.txt') ? `${feedUrl}SHA256SUMS.txt` : undefined,
    sourceChannel: channel,
    releaseNotes: release.body ?? '',
  };
}

export async function discoverRelease(
  channel: UpdateChannel,
  platform: string,
  request = fetch,
): Promise<ReleaseCandidate | null> {
  async function read(url: string, allowNotFound = false) {
    const response = await request(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Imnota' },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404 && allowNotFound) return null;
    if (!response.ok) throw new Error('GitHub release information is unavailable. Try again later.');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Release information is empty.');
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 4_000_000) {
          await reader.cancel();
          throw new Error('Release information is too large.');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as unknown;
  }
  async function discoverStable() {
    const value = await read(`${RELEASES_API_URL}/latest`, true);
    if (value === null) return null;
    const candidate = selectRelease(value, 'stable', platform);
    if (!candidate) throw new Error('The stable release is incomplete for this platform. Try again later.');
    return candidate;
  }

  if (channel === 'stable') return discoverStable();

  const stable = await discoverStable();
  let nightly: ReleaseCandidate | null = null;
  let reachedEnd = false;
  // Bound pagination, and fail rather than reporting a false up-to-date result.
  for (let page = 1; page <= 10; page++) {
    const value = await read(`${RELEASES_API_URL}?per_page=100&page=${page}`);
    if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid release listing.');
    for (const item of value) {
      const candidate = selectRelease(item, 'nightly', platform);
      if (candidate) {
        nightly = candidate;
        break;
      }
      const release = releaseSchema.safeParse(item);
      if (
        release.success &&
        !release.data.draft &&
        release.data.prerelease &&
        /^v\d+\.\d+\.\d+-nightly\./.test(release.data.tag_name)
      ) {
        const incompleteVersion = release.data.tag_name.slice(1);
        if (stable) {
          try {
            if (compareReleaseVersions(stable.version, incompleteVersion) > 0) return stable;
          } catch {
            // The recognizable nightly tag is malformed, so fail closed below.
          }
        }
        throw new Error('The newest nightly is incomplete for this platform. Try again later.');
      }
    }
    if (nightly) break;
    if (value.length < 100) {
      reachedEnd = true;
      break;
    }
  }
  if (!nightly && !reachedEnd)
    throw new Error(
      'No compatible nightly was found in recent releases. Open GitHub releases or try again later.',
    );
  if (!nightly) return stable;
  if (!stable) return nightly;
  return compareReleaseVersions(stable.version, nightly.version) >= 0 ? stable : nightly;
}
