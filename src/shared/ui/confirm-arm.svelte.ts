import { registerDismiss } from './dialog';

// A two-step armed confirm for a destructive one-tap strip action: the first tap arms, a second
// tap inside the window fires, and the arm times out back to safe, so a single mis-tap on a
// rolling deck can never execute.
const ARM_WINDOW_MS = 5_000;

export class ConfirmArm {
  #armed = $state(false);
  #armedAt = 0;
  #unregister?: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;

  get armed(): boolean {
    return this.#armed;
  }

  // True when this tap is the confirming second tap and the action should fire.
  tap(): boolean {
    if (this.#armed) {
      // A suspended tab can receive a queued press before the overdue timeout callback.
      const elapsed = Date.now() - this.#armedAt;
      this.disarm();
      if (elapsed >= 0 && elapsed < ARM_WINDOW_MS) return true;
    }
    this.#armedAt = Date.now();
    this.#armed = true;
    // Register at activation so Escape backs out of this step before the enclosing surface.
    if (typeof window !== 'undefined') this.#unregister = registerDismiss(() => this.disarm());
    this.#timer = setTimeout(() => this.disarm(), ARM_WINDOW_MS);
    return false;
  }

  disarm(): void {
    this.#unregister?.();
    this.#unregister = undefined;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#armed = false;
  }
}
