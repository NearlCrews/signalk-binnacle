import type { MapView } from '$shared/geo';

// A pan can emit every frame. Save only the settled view, and hold both queued and
// incoming locations during erasure so neither can restore a location before reload.
export function createMapViewSaver(save: (view: MapView) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let paused = false;
  let pending: MapView | undefined;

  function schedule(view: MapView): void {
    pending = view;
    clearTimeout(timer);
    if (paused) return;
    timer = setTimeout(() => {
      pending = undefined;
      save(view);
    }, 400);
  }

  return {
    schedule,
    suspend() {
      paused = true;
      clearTimeout(timer);
    },
    resume() {
      paused = false;
      if (pending) schedule(pending);
    },
  };
}
