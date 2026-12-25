// Browser privacy policies can throw SecurityError on property access itself, before a
// getItem, open, or transaction handler has any opportunity to fall back to memory.
// An erase passes null as the failure marker to distinguish a blocked API from an absent one.
export function readStorageApi<T, F = undefined>(read: () => T, blocked?: F): T | F | undefined {
  try {
    return read();
  } catch {
    return blocked;
  }
}
