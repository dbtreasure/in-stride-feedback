// The controllable stand-in for the tagging model. It is only ever
// constructed in fake provider mode (see provider-mode.ts) or by a test, and
// makes no network call.
import type { Tagger, TaggerResult } from "./tagger";

/** One scripted answer. Steps are used in order, one per call. */
export interface FakeTaggerStep {
  potentialUrgency?: boolean;
  /** The tags to propose. Left out, nothing is proposed. */
  tags?: { tagId: string; reason?: string }[];
  /** Throw instead of answering, as a provider outage would. */
  fail?: boolean;
  /** Do not answer until released; then answer or fail as the step says. */
  hold?: boolean;
}

// Kept on globalThis so every route in the server process shares one script.
const state = globalThis as typeof globalThis & {
  __fakeTagger?: {
    script: FakeTaggerStep[];
    fallback: FakeTaggerStep;
    held: Set<() => void>;
  };
};

function current() {
  state.__fakeTagger ??= { script: [], fallback: {}, held: new Set() };
  return state.__fakeTagger;
}

export const fakeTaggerControl = {
  /**
   * Replaces the script, and what every call answers once the script is used
   * up. With neither, every call proposes nothing.
   */
  setScript(steps: FakeTaggerStep[], fallback: FakeTaggerStep = {}): void {
    const fake = current();
    fake.script = [...steps];
    fake.fallback = fallback;
  },
  /** Lets every held call go on to its answer. Returns how many there were. */
  release(): number {
    const held = [...current().held];
    for (const letGo of held) letGo();
    return held.length;
  },
  /** How many calls are being held right now. */
  holding(): number {
    return current().held.size;
  },
  remaining(): number {
    return current().script.length;
  },
  /** Back to proposing nothing; anything held is released first. */
  reset(): void {
    this.release();
    this.setScript([]);
  },
};

export const fakeTagger: Tagger = {
  async proposeTags(): Promise<TaggerResult> {
    const fake = current();
    const step = fake.script.shift() ?? fake.fallback;
    if (step.hold) {
      await new Promise<void>((resolve) => {
        const letGo = () => {
          fake.held.delete(letGo);
          resolve();
        };
        fake.held.add(letGo);
      });
    }
    if (step.fail) throw new Error("Fake tagger: scripted failure.");
    return {
      ...(step.potentialUrgency !== undefined ? {potentialUrgency: step.potentialUrgency} : {}),
      tags: (step.tags ?? []).map((tag) => ({
        tagId: tag.tagId,
        reason: tag.reason ?? `Fake tagger: scripted ${tag.tagId}.`,
      })),
    };
  },
};
