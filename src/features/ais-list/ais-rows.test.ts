import { describe, expect, it } from 'vitest';
import type { AisTargetView } from '$entities/ais';
import type { DangerContact } from '$entities/collision';
import { aisKindLabel, buildAisRows, MAX_AIS_LIST_ROWS } from './ais-rows';

const OWN = { latitude: 0, longitude: 0 };

function target(partial: Partial<AisTargetView> & { id: string }): AisTargetView {
  return { kind: 'vessel', position: { latitude: 0.001, longitude: 0 }, ...partial };
}

describe('buildAisRows', () => {
  it('labels by name when reported, otherwise by MMSI', () => {
    const rows = buildAisRows(
      [
        target({ id: 'vessels.urn:mrn:imo:mmsi:111111111', name: 'WANDERER' }),
        target({ id: 'vessels.urn:mrn:imo:mmsi:222222222' }),
      ],
      OWN,
      [],
      'name',
    );
    expect(rows.map((r) => r.label)).toEqual(['222222222', 'WANDERER']);
  });

  it('computes range and bearing from own position, absent without a fix', () => {
    const [row] = buildAisRows([target({ id: 'a' })], OWN, [], 'range');
    expect(row.rangeMeters).toBeCloseTo(111.19, 0);
    expect(((row.bearingRad ?? -1) * 180) / Math.PI).toBeCloseTo(0, 5);
    const [noFix] = buildAisRows([target({ id: 'a' })], undefined, [], 'range');
    expect(noFix.rangeMeters).toBeUndefined();
    expect(noFix.bearingRad).toBeUndefined();
  });

  it('sorts by range with unknowns last', () => {
    const rows = buildAisRows(
      [
        target({ id: 'far', position: { latitude: 0.01, longitude: 0 } }),
        target({ id: 'near', position: { latitude: 0.001, longitude: 0 } }),
      ],
      OWN,
      [],
      'range',
    );
    expect(rows.map((r) => r.id)).toEqual(['near', 'far']);
    const noFix = buildAisRows([target({ id: 'a' }), target({ id: 'b' })], undefined, [], 'range');
    expect(noFix).toHaveLength(2);
  });

  it('sorts by CPA with no-CPA targets last', () => {
    const rows = buildAisRows(
      [
        target({ id: 'none' }),
        target({ id: 'wide', cpaMeters: 1800 }),
        target({ id: 'close', cpaMeters: 200 }),
      ],
      OWN,
      [],
      'cpa',
    );
    expect(rows.map((r) => r.id)).toEqual(['close', 'wide', 'none']);
  });

  it('carries the lookout severity for the row accent', () => {
    const contact = { id: 'a', severity: 'danger' } as DangerContact;
    const [row] = buildAisRows([target({ id: 'a' })], OWN, [contact], 'range');
    expect(row.severity).toBe('danger');
  });

  it('fills CPA and TCPA from the lookout contact when the provider publishes none', () => {
    const contact = {
      id: 'a',
      severity: 'danger',
      cpaMeters: 250,
      tcpaSeconds: 90,
    } as DangerContact;
    const [row] = buildAisRows([target({ id: 'a' })], OWN, [contact], 'range');
    expect(row.cpaMeters).toBe(250);
    expect(row.tcpaSeconds).toBe(90);
  });

  it('keeps a live provider alarm together when the list still holds a past approach', () => {
    const contact: DangerContact = {
      id: 'a',
      position: OWN,
      severity: 'danger',
      source: 'provider',
      cpaMeters: 35,
      tcpaSeconds: 90,
      receding: false,
    };
    const [row] = buildAisRows(
      [target({ id: 'a', cpaMeters: 900, tcpaSeconds: -5 })],
      OWN,
      [contact],
      'range',
    );
    expect(row).toMatchObject({
      severity: 'danger',
      cpaMeters: 35,
      tcpaSeconds: 90,
      receding: false,
    });
  });

  it('keeps the computed pass together when only one provider field arrives', () => {
    const contact = {
      id: 'a',
      severity: 'danger',
      source: 'computed',
      cpaMeters: 35,
      tcpaSeconds: 90,
    } as DangerContact;
    const [row] = buildAisRows([target({ id: 'a', cpaMeters: 900 })], OWN, [contact], 'range');
    expect(row).toMatchObject({ cpaMeters: 35, tcpaSeconds: 90 });
  });

  it('does not present a partial pass as assessed or a past approach as a countdown', () => {
    const [unassessed, passed] = buildAisRows(
      [target({ id: 'a', cpaMeters: 900 }), target({ id: 'b', cpaMeters: 35, tcpaSeconds: -5 })],
      OWN,
      [],
      'name',
      '',
      'all',
      [{ id: 'a', position: OWN, reason: 'own-fix-lost' }],
    );
    expect(unassessed.cpaMeters).toBeUndefined();
    expect(passed.receding).toBe(true);
  });

  it('carries heading and navigation state through from the target', () => {
    const [row] = buildAisRows(
      [target({ id: 'a', headingRad: 1.2, navigationState: 'anchored' })],
      OWN,
      [],
      'range',
    );
    expect(row.headingRad).toBe(1.2);
    expect(row.navigationState).toBe('anchored');
  });

  it('searches reported names and MMSIs before applying the render cap', () => {
    const targets = Array.from({ length: MAX_AIS_LIST_ROWS + 2 }, (_, index) =>
      target({
        id: `vessels.urn:mrn:imo:mmsi:${100_000_000 + index}`,
        name: index === MAX_AIS_LIST_ROWS + 1 ? 'BEYOND THE CAP' : `VESSEL ${index}`,
      }),
    );

    const byName = buildAisRows(targets, OWN, [], 'name', 'beyond the cap');
    const byMmsi = buildAisRows(targets, OWN, [], 'name', '100000501');

    expect(byName.map((row) => row.label)).toEqual(['BEYOND THE CAP']);
    expect(byMmsi.map((row) => row.identifier)).toEqual(['100000501']);
  });

  it('filters collision risks and getting-close targets before sorting', () => {
    const contacts = [
      { id: 'danger', severity: 'danger', cpaMeters: 50, tcpaSeconds: 30 },
      { id: 'warning', severity: 'warning', cpaMeters: 200, tcpaSeconds: 120 },
    ] as DangerContact[];
    const targets = [
      target({ id: 'clear', name: 'CLEAR' }),
      target({ id: 'warning', name: 'WARNING' }),
      target({ id: 'danger', name: 'DANGER' }),
    ];

    expect(buildAisRows(targets, OWN, contacts, 'name', '', 'danger').map((row) => row.id)).toEqual(
      ['danger'],
    );
    expect(
      buildAisRows(targets, OWN, contacts, 'name', '', 'warning').map((row) => row.id),
    ).toEqual(['warning']);
  });

  it('carries the static and voyage fields through to the row', () => {
    const [row] = buildAisRows(
      [
        target({
          id: 'a',
          aisClass: 'B',
          lengthMeters: 12,
          beamMeters: 4,
          destination: 'ROTTERDAM',
          destinationEtaMs: 1_756_800_000_000,
        }),
      ],
      OWN,
      [],
      'range',
    );
    expect(row.kind).toBe('vessel');
    expect(row.aisClass).toBe('B');
    expect(row.lengthMeters).toBe(12);
    expect(row.beamMeters).toBe(4);
    expect(row.destination).toBe('ROTTERDAM');
    expect(row.destinationEtaMs).toBe(1_756_800_000_000);
  });

  it('carries the aton kind and detail fields through to the row', () => {
    const [row] = buildAisRows(
      [
        target({
          id: 'atons.x',
          kind: 'aton',
          atonType: 'Beacon, Cardinal N',
          virtual: true,
          offPosition: true,
        }),
      ],
      OWN,
      [],
      'range',
    );
    expect(row.kind).toBe('aton');
    expect(row.atonType).toBe('Beacon, Cardinal N');
    expect(row.virtual).toBe(true);
    expect(row.offPosition).toBe(true);
  });

  it('uses target identity as a deterministic tie-breaker', () => {
    const rows = buildAisRows(
      [target({ id: 'vessels.b', name: 'SAME' }), target({ id: 'vessels.a', name: 'SAME' })],
      undefined,
      [],
      'range',
    );

    expect(rows.map((row) => row.id)).toEqual(['vessels.a', 'vessels.b']);
  });
});

describe('aisKindLabel', () => {
  it('tags only the non-vessel kinds', () => {
    expect(aisKindLabel('vessel')).toBeUndefined();
    expect(aisKindLabel('aton')).toBe('Navigation aid');
    expect(aisKindLabel('sar')).toBe('SAR');
  });
});
