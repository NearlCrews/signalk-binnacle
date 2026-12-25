// Require an explicit offset. A date alone or a local wall time is ambiguous at the helm.
export function trackInstant(value: unknown): number | undefined {
  if (
    typeof value !== 'string' ||
    value.length > 64 ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
      value,
    )
  )
    return undefined;
  const ms = Date.parse(value);
  // Date.parse can silently move a nonexistent day into the following month.
  if (
    !Number.isFinite(ms) ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)
  )
    return undefined;
  return ms;
}

// Current providers stamp the import time. Earlier providers sent a boolean.
export function isImportedTrack(value: unknown): boolean {
  return value === true || trackInstant(value) !== undefined;
}
