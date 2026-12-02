/**
 * Backstop against runaway automatic failover loops:
 * - At most one concurrent switch per agent
 * - At most one automatic switch per turn
 * - At most `maxPerWindow` switches per agent in a rolling window (default: 3 per hour)
 * - Never returns to an account the agent already left during that rolling window
 */
export class FailoverGuard {
  private readonly history = new Map<string, Array<{ at: number; leftAccountId: string; turnId: string | null }>>();
  private readonly inFlight = new Set<string>();

  constructor(
    readonly maxPerWindow = 3,
    readonly windowMs = 60 * 60_000,
  ) {}

  claim(agentId: string): boolean {
    if (this.inFlight.has(agentId)) return false;
    this.inFlight.add(agentId);
    return true;
  }

  release(agentId: string): void {
    this.inFlight.delete(agentId);
  }

  isSwitching(agentId: string): boolean {
    return this.inFlight.has(agentId);
  }

  allows(agentId: string, targetAccountId: string, turnId: string | null, now: number = Date.now()): boolean {
    const recent = this.recent(agentId, now);
    if (recent.length >= this.maxPerWindow) return false;
    if (turnId !== null && recent.some((entry) => entry.turnId === turnId)) return false;
    if (recent.some((entry) => entry.leftAccountId === targetAccountId)) return false;
    return true;
  }

  note(agentId: string, leftAccountId: string, turnId: string | null, now: number = Date.now()): void {
    const recent = this.recent(agentId, now);
    this.history.set(agentId, [...recent, { at: now, leftAccountId, turnId }]);
  }

  forget(agentId: string): void {
    this.history.delete(agentId);
    this.inFlight.delete(agentId);
  }

  private recent(agentId: string, now: number) {
    return (this.history.get(agentId) ?? []).filter((entry) => now - entry.at < this.windowMs);
  }
}
