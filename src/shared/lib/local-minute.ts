// A datetime-local field carries wall time, with no UTC offset.
export function toLocalInputValue(epochMs: number): string {
  const at = new Date(epochMs);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

export function parseLocalMinute(value: string): number | undefined {
  const parsed = new Date(value).getTime();
  // Date silently rolls over missing dates and skipped local minutes at a spring clock change.
  return Number.isFinite(parsed) && toLocalInputValue(parsed) === value ? parsed : undefined;
}
