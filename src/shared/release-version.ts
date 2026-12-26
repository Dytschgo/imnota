// Match only the two version formats Imnota publishes; no loose coercion.
export const releaseVersionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-nightly\.(\d{8})\.([1-9]\d*)(?:\.([1-9]\d*))?)?$/;
export function parseReleaseVersion(version: string) {
  const match = releaseVersionPattern.exec(version);
  if (!match) throw new Error('The release has an unsupported version.');
  const parts = match.slice(1).map((part) => (part === undefined ? undefined : Number(part)));
  if (parts.some((part) => part !== undefined && !Number.isSafeInteger(part)))
    throw new Error('The release version is out of range.');
  return parts;
}
export function compareReleaseVersions(left: string, right: string): number {
  const a = parseReleaseVersion(left),
    b = parseReleaseVersion(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]! ? 1 : -1;
  if (a[3] === undefined || b[3] === undefined) return a[3] === b[3] ? 0 : a[3] === undefined ? 1 : -1;
  for (let i = 3; i < 6; i++) {
    if (a[i] === b[i]) continue;
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    return a[i]! > b[i]! ? 1 : -1;
  }
  return 0;
}
