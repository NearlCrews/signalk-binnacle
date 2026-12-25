import { describe, expect, it } from 'vitest';
import { parseLocalMinute, toLocalInputValue } from './local-minute';

describe('local minute fields', () => {
  it('round-trips the displayed minute in the local zone', () => {
    const instant = new Date(2028, 1, 29, 7, 4).getTime();
    expect(toLocalInputValue(instant)).toBe('2028-02-29T07:04');
    expect(parseLocalMinute('2028-02-29T07:04')).toBe(instant);
  });

  it.each(['', '2027-02-29T07:04', '2028-02-29T24:00', '2028-02-29T07:04Z'])(
    'rejects a missing, shifted, or nonlocal minute "%s"',
    (value) => expect(parseLocalMinute(value)).toBeUndefined(),
  );
});
