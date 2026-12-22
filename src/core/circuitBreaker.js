/**
 * Per-backend Circuit Breaker implementing the classic 3-state machine:
 *
 *   CLOSED --(consecutiveFailures >= failureThreshold)--> OPEN
 *   OPEN   --(elapsed >= openDurationMs)-----------------> HALF_OPEN
 *   HALF_OPEN --(consecutiveSuccesses >= successThreshold)--> CLOSED
 *   HALF_OPEN --(any failure)------------------------------> OPEN
 */
export const BREAKER_STATES = Object.freeze({
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
});

export class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold ?? 3;
    this.successThreshold = options.successThreshold ?? 2;
    this.openDurationMs = options.openDurationMs ?? 8000;
    this.now = options.now || (() => Date.now());

    this.state = BREAKER_STATES.CLOSED;
    this.consecutiveFailures = 0;
    this.consecutiveSuccesses = 0;
    this.openedAt = null;
    this.halfOpenInFlight = false;
    this.transitions = [];
  }

  _transition(nextState, reason) {
    if (this.state === nextState) return;
    const prev = this.state;
    this.state = nextState;
    this.transitions.push({ from: prev, to: nextState, reason, at: this.now() });
    if (this.transitions.length > 20) this.transitions.shift();
  }

  canExecute() {
    if (this.state === BREAKER_STATES.CLOSED) {
      return true;
    }

    if (this.state === BREAKER_STATES.OPEN) {
      if (this.now() - this.openedAt >= this.openDurationMs) {
        this._transition(BREAKER_STATES.HALF_OPEN, 'cooldown elapsed');
        this.consecutiveSuccesses = 0;
        this.halfOpenInFlight = true;
        return true;
      }
      return false;
    }

    // HALF_OPEN: allow only a single probe request at a time
    if (!this.halfOpenInFlight) {
      this.halfOpenInFlight = true;
      return true;
    }
    return false;
  }

  recordSuccess() {
    if (this.state === BREAKER_STATES.HALF_OPEN) {
      this.halfOpenInFlight = false;
      this.consecutiveSuccesses += 1;
      if (this.consecutiveSuccesses >= this.successThreshold) {
        this.consecutiveFailures = 0;
        this.consecutiveSuccesses = 0;
        this.openedAt = null;
        this._transition(BREAKER_STATES.CLOSED, 'probe threshold met');
      }
      return;
    }

    if (this.state === BREAKER_STATES.CLOSED) {
      this.consecutiveFailures = 0;
    }
  }

  recordFailure() {
    if (this.state === BREAKER_STATES.HALF_OPEN) {
      this.halfOpenInFlight = false;
      this.consecutiveSuccesses = 0;
      this.openedAt = this.now();
      this._transition(BREAKER_STATES.OPEN, 'half-open probe failed');
      return;
    }

    this.consecutiveFailures += 1;
    if (this.state === BREAKER_STATES.CLOSED && this.consecutiveFailures >= this.failureThreshold) {
      this.openedAt = this.now();
      this._transition(BREAKER_STATES.OPEN, `${this.consecutiveFailures} consecutive failures`);
    }
  }

  reset() {
    this.state = BREAKER_STATES.CLOSED;
    this.consecutiveFailures = 0;
    this.consecutiveSuccesses = 0;
    this.openedAt = null;
    this.halfOpenInFlight = false;
  }

  snapshot() {
    const remainingOpenMs =
      this.state === BREAKER_STATES.OPEN && this.openedAt !== null
        ? Math.max(0, this.openDurationMs - (this.now() - this.openedAt))
        : 0;

    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      consecutiveSuccesses: this.consecutiveSuccesses,
      remainingOpenMs,
      transitions: this.transitions.slice(-5),
    };
  }
}
