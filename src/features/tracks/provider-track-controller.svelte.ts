import { fetchAdminSessionState } from '$shared/signalk';
import {
  importProviderTrack,
  listProviderTracks,
  type TrackSummary,
  trimProviderTrack,
  validTrim,
} from './provider-tracks';
import type { createTrackController } from './track-controller.svelte';
import type { TrackImport } from './track-gpx';

export type ProviderTrackServices = ReturnType<typeof createTrackController>['providerTracks'];

// Lives in the lazy panel. The app-owned busy gate and toast outlive this disclosure so that a
// second write cannot race a pending request and its outcome is still visible after closing it.
export function createProviderTrackController(
  services: ProviderTrackServices,
  writeBlocked: () => boolean,
  unsecured: () => boolean,
) {
  let listing = $state.raw<Awaited<ReturnType<typeof listProviderTracks>>>();
  let loading = $state(false);
  let importUnsupported = $state(false);
  let trimUnsupported = $state(false);
  let generation = 0;
  let disposed = false;
  const session = services.session;
  const token = services.getToken();
  const current = () => !disposed && services.session === session && services.getToken() === token;

  async function refresh() {
    if (!current()) return;
    const request = ++generation;
    loading = true;
    const result = await listProviderTracks(services.origin, token, services.getSelfContext?.());
    if (!current() || request !== generation) return;
    loading = false;
    listing = result;
    importUnsupported = false;
    trimUnsupported = false;
  }

  const upload = services.withBusy(async (track: TrackImport) => {
    if (!current() || loading || writeBlocked() || importUnsupported || typeof listing !== 'object')
      return false;
    const result = await importProviderTrack(services.origin, token, listing.provider, track);
    if (result === 'denied') {
      if (services.getToken() !== token) return false;
      services.toast.show('Signal K refused the import. Requesting read and write access.');
      void services.requestWriteAccess();
      return false;
    }
    if (result === 'unsupported') {
      importUnsupported = true;
      services.toast.show('This provider cannot import tracks.');
      return false;
    }
    if (result === 'rejected') {
      services.toast.show('The server rejected the track. Check its size and point times.');
      return false;
    }
    services.toast.show(
      result === 'ok'
        ? 'Signal K accepted the track import.'
        : 'Import not confirmed. Check server tracks before importing again.',
    );
    await refresh();
    return true;
  }, false);

  const trim = services.withBusy(async (track: TrackSummary, start: number, end: number) => {
    if (
      !current() ||
      loading ||
      writeBlocked() ||
      trimUnsupported ||
      typeof listing !== 'object' ||
      !listing.tracks.includes(track) ||
      !validTrim(track, start, end)
    )
      return false;
    if (!unsecured()) {
      const request = generation;
      const access = await fetchAdminSessionState(services.origin);
      if (!current() || request !== generation || writeBlocked()) return false;
      if (access !== 'admin') {
        services.toast.show(
          access === 'unknown'
            ? 'Could not verify administrator access.'
            : 'Sign in to Signal K as an administrator to trim a track.',
        );
        return false;
      }
    }
    const result = await trimProviderTrack(services.origin, track, start, end);
    if (result === 'unsupported') {
      trimUnsupported = true;
      services.toast.show('This provider cannot trim part of a track.');
      return false;
    }
    if (result === 'denied') {
      services.toast.show('Signal K refused the trim. Check administrator access.');
      return false;
    }
    services.toast.show(
      result === 'ok'
        ? 'Signal K accepted the trim.'
        : result === 'invalid'
          ? 'Signal K could not trim that span.'
          : 'Trim not confirmed. Check server tracks before trying again.',
    );
    await refresh();
    return true;
  }, false);

  return {
    refresh,
    upload,
    trim,
    destroy() {
      disposed = true;
    },
    get listing() {
      return current() ? listing : undefined;
    },
    get loading() {
      return current() && loading;
    },
    get importUnsupported() {
      return importUnsupported;
    },
    get trimUnsupported() {
      return trimUnsupported;
    },
  };
}
