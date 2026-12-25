import { type AisTargetKind, type AisTargetView, shortVesselId, vesselLabel } from '$entities/ais';
import type {
  DangerContact,
  Severity,
  UnassessedContact,
  UnassessedReason,
} from '$entities/collision';
import type { LatLon } from '$shared/geo';
import { compareOptionalNumber } from '$shared/lib';
import { haversineMeters, rhumbBearingRad, SEARCH_COLLATOR } from '$shared/nav';

export type AisSort = 'range' | 'cpa' | 'name';
export type AisRiskFilter = 'all' | 'danger' | 'warning';
export const MAX_AIS_LIST_ROWS = 500;

// The tag copy for a non-vessel target, spelled once for the row badge and the detail view.
export function aisKindLabel(kind: AisTargetKind): string | undefined {
  if (kind === 'aton') return 'Navigation aid';
  if (kind === 'sar') return 'SAR';
  return undefined;
}

export const assessmentGaps: Record<UnassessedReason, string> = {
  'course-unavailable': 'The target course is missing or stale.',
  'motion-unknown': 'No fresh motion data has arrived from this target.',
  'own-fix-lost': 'This boat needs fresh position, speed, and course data.',
};

export interface AisListRow {
  id: string;
  identifier: string;
  // The display name: the vessel's reported name, or its MMSI from the context id.
  label: string;
  kind: AisTargetKind;
  position: LatLon;
  rangeMeters?: number;
  bearingRad?: number;
  sogMps?: number;
  cogRad?: number;
  headingRad?: number;
  shipTypeId?: number;
  cpaMeters?: number;
  tcpaSeconds?: number;
  // Static and voyage data, straight off the entity view: transponder class, declared overall
  // dimensions in meters, and the reported destination with its arrival estimate.
  aisClass?: 'A' | 'B';
  lengthMeters?: number;
  beamMeters?: number;
  destination?: string;
  destinationEtaMs?: number;
  // AtoN detail: the aid type's name, and whether it is virtual or off its charted position.
  atonType?: string;
  virtual?: boolean;
  offPosition?: boolean;
  // Signal K's navigation.state enum (underway, anchored, moored, and similar); undefined when the
  // target has never reported it.
  navigationState?: string;
  // The lookout's grading for this contact, when it considers it a risk.
  severity?: Severity;
  // The contact passed its closest approach and is held briefly at its grade; displays must say
  // so instead of formatting its zero-or-negative TCPA as time to go.
  receding?: boolean;
  // Set when the lookout cannot assess this target (moving with no fresh course, or no fresh
  // motion data at all), so a degraded contact never reads as clear.
  unassessedReason?: UnassessedReason;
}

export function buildAisRows(
  targets: readonly AisTargetView[],
  own: LatLon | undefined,
  contacts: readonly DangerContact[],
  sort: AisSort,
  query = '',
  riskFilter: AisRiskFilter = 'all',
  unassessed: readonly UnassessedContact[] = [],
): AisListRow[] {
  const risks = new Map<string, DangerContact>();
  for (const contact of contacts) risks.set(contact.id, contact);
  const unassessedById = new Map<string, UnassessedReason>();
  for (const contact of unassessed) unassessedById.set(contact.id, contact.reason);
  let rows = targets.map<AisListRow>((target) => {
    const risk = risks.get(target.id);
    const unassessedReason = unassessedById.get(target.id);
    // The list samples targets once a second. Use the live alarm's entire pass, even for a
    // provider assessment, so its grade can never appear beside an older pair of values.
    const pass = unassessedReason ? undefined : (risk ?? target);
    return {
      id: target.id,
      identifier: shortVesselId(target.id),
      label: vesselLabel(target.name, target.id),
      kind: target.kind,
      position: target.position,
      rangeMeters: own
        ? haversineMeters(
            own.latitude,
            own.longitude,
            target.position.latitude,
            target.position.longitude,
          )
        : undefined,
      bearingRad: own ? rhumbBearingRad(own, target.position) : undefined,
      sogMps: target.sogMps,
      cogRad: target.cogRad,
      headingRad: target.headingRad,
      shipTypeId: target.shipTypeId,
      cpaMeters: pass?.cpaMeters,
      tcpaSeconds: pass?.tcpaSeconds,
      aisClass: target.aisClass,
      lengthMeters: target.lengthMeters,
      beamMeters: target.beamMeters,
      destination: target.destination,
      destinationEtaMs: target.destinationEtaMs,
      atonType: target.atonType,
      virtual: target.virtual,
      offPosition: target.offPosition,
      navigationState: target.navigationState,
      severity: risk?.severity,
      receding: risk?.receding ?? (pass?.tcpaSeconds !== undefined && pass.tcpaSeconds <= 0),
      unassessedReason,
    };
  });
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (normalizedQuery) {
    rows = rows.filter((row) =>
      `${row.label}\n${row.identifier}\n${row.id}`.toLocaleLowerCase().includes(normalizedQuery),
    );
  }
  if (riskFilter !== 'all') {
    // An unassessed target stays visible under a risk filter: it might be exactly the risk the
    // filter is looking for, and hiding it would make degraded assessment look like clear water.
    rows = rows.filter((row) => row.severity === riskFilter || row.unassessedReason !== undefined);
  }
  const byIdentity = (a: AisListRow, b: AisListRow): number =>
    SEARCH_COLLATOR.compare(a.label, b.label) || a.id.localeCompare(b.id);
  if (sort === 'name') rows.sort(byIdentity);
  else if (sort === 'cpa') {
    rows.sort((a, b) => compareOptionalNumber(a.cpaMeters, b.cpaMeters) || byIdentity(a, b));
  } else {
    rows.sort((a, b) => compareOptionalNumber(a.rangeMeters, b.rangeMeters) || byIdentity(a, b));
  }
  return rows;
}
