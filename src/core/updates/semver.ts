const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const PACKAGE_NAME_RE = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const DIGITS_RE = /^\d+$/;

export const MAX_VERSION_LENGTH = 64;
export const MAX_PACKAGE_NAME_LENGTH = 214;

type ParsedSemver = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
};

const parseSemver = (value: unknown): ParsedSemver | null => {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_VERSION_LENGTH) {
    return null;
  }
  const match = SEMVER_RE.exec(value);
  if (match === null) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const rawPre = match[4];
  const prerelease = rawPre === undefined ? [] : rawPre.split('.');
  return { major, minor, patch, prerelease };
};

const compareIdentifiers = (left: string, right: string): number => {
  const leftNumeric = DIGITS_RE.test(left);
  const rightNumeric = DIGITS_RE.test(right);
  if (leftNumeric && rightNumeric) {
    const leftNum = BigInt(left);
    const rightNum = BigInt(right);
    return leftNum === rightNum ? 0 : leftNum > rightNum ? 1 : -1;
  }
  if (leftNumeric !== rightNumeric) {
    return leftNumeric ? -1 : 1;
  }
  return left === right ? 0 : left > right ? 1 : -1;
};

/** Validates a strict SemVer 2.0.0 string to block terminal/ANSI injection. */
export const isValidSemver = (value: unknown): value is string => {
  return parseSemver(value) !== null;
};

/** Validates an npm package name (unscoped or @scope/name) before URL construction. */
export const isValidPackageName = (value: unknown): value is string => {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PACKAGE_NAME_LENGTH &&
    PACKAGE_NAME_RE.test(value)
  );
};

/** Compares two valid SemVer 2.0.0 strings (-1, 0, or 1). */
export const compareSemver = (left: string, right: string): number => {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (a === null || b === null) {
    return 0;
  }
  if (a.major !== b.major) {
    return a.major > b.major ? 1 : -1;
  }
  if (a.minor !== b.minor) {
    return a.minor > b.minor ? 1 : -1;
  }
  if (a.patch !== b.patch) {
    return a.patch > b.patch ? 1 : -1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) {
    return 0;
  }
  if (a.prerelease.length === 0) {
    return 1;
  }
  if (b.prerelease.length === 0) {
    return -1;
  }

  const limit = Math.min(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < limit; i += 1) {
    const leftId = a.prerelease[i];
    const rightId = b.prerelease[i];
    if (leftId === undefined || rightId === undefined) {
      break;
    }
    const cmp = compareIdentifiers(leftId, rightId);
    if (cmp !== 0) {
      return cmp;
    }
  }
  if (a.prerelease.length === b.prerelease.length) {
    return 0;
  }
  return a.prerelease.length > b.prerelease.length ? 1 : -1;
};

/** Returns true only when both inputs are valid SemVer strings and latest > current. */
export const isNewerVersion = (latest: string, current: string): boolean => {
  if (!isValidSemver(latest) || !isValidSemver(current)) {
    return false;
  }
  return compareSemver(latest, current) > 0;
};
