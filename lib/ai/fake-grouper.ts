// The controllable stand-in for the grouping model. It is only ever
// constructed in fake provider mode (see provider-mode.ts) or by a test, and
// makes no network call. What it answers is scripted, so nothing it does is
// evidence of how the real model groups reports.
import type { Grouper, GrouperInput, GrouperResult } from "./grouper";

/** One scripted answer. */
export interface FakeGrouperStep {
  /**
   * The title of the group to propose: the listed group with this title if
   * there is one, otherwise a new group. Left out, the report stands alone.
   */
  group?: string;
  reason?: string;
  /** Flag the report as a likely duplicate of this reference. */
  duplicateOf?: string;
  /**
   * Flag the report as a likely duplicate of the first report from the same
   * firm in the proposed group, if there is one.
   */
  duplicateOfSameFirm?: boolean;
  /** Throw instead of answering, as a provider outage would. */
  fail?: boolean;
  /** Do not answer until released; then answer or fail as the step says. */
  hold?: boolean;
}

/** Answers every report whose comment contains one of the phrases, whatever the order of calls. */
export interface FakeGrouperRule {
  commentIncludes: string[];
  step: FakeGrouperStep;
}

// Kept on globalThis so every route in the server process shares one script.
const state = globalThis as typeof globalThis & {
  __fakeGrouper?: {
    script: FakeGrouperStep[];
    rules: FakeGrouperRule[];
    fallback: FakeGrouperStep;
    held: Set<() => void>;
  };
};

function current() {
  state.__fakeGrouper ??= { script: [], rules: [], fallback: {}, held: new Set() };
  return state.__fakeGrouper;
}

export const fakeGrouperControl = {
  /**
   * Replaces the script. `steps` answer the next calls in order; after them a
   * call is answered by the first rule its report's comment matches, and
   * otherwise by `fallback`. With none of these every report stands alone.
   */
  setScript(
    steps: FakeGrouperStep[],
    rest: { rules?: FakeGrouperRule[]; fallback?: FakeGrouperStep } = {},
  ): void {
    const fake = current();
    fake.script = [...steps];
    fake.rules = [...(rest.rules ?? [])];
    fake.fallback = rest.fallback ?? {};
  },
  /** Lets every held call go on to its answer. Returns how many there were. */
  release(): number {
    const held = [...current().held];
    for (const letGo of held) letGo();
    return held.length;
  },
  holding(): number {
    return current().held.size;
  },
  remaining(): number {
    return current().script.length;
  },
  /** Back to every report standing alone; anything held is released first. */
  reset(): void {
    this.release();
    this.setScript([]);
  },
};

function stepFor(input: GrouperInput): FakeGrouperStep {
  const fake = current();
  const scripted = fake.script.shift();
  if (scripted) return scripted;
  const comment = input.report.comment?.toLowerCase() ?? "";
  const rule = fake.rules.find((candidate) =>
    candidate.commentIncludes.some((phrase) => comment.includes(phrase.toLowerCase())),
  );
  return rule?.step ?? fake.fallback;
}

export const fakeGrouper: Grouper = {
  async proposeGroup(input: GrouperInput): Promise<GrouperResult> {
    const fake = current();
    const step = stepFor(input);
    if (step.hold) {
      await new Promise<void>((resolve) => {
        const letGo = () => {
          fake.held.delete(letGo);
          resolve();
        };
        fake.held.add(letGo);
      });
    }
    if (step.fail) throw new Error("Fake grouper: scripted failure.");

    const listed = step.group
      ? input.groups.find((group) => group.title.toLowerCase() === step.group?.toLowerCase())
      : undefined;
    const sameFirm =
      step.duplicateOfSameFirm && input.report.firmName !== null
        ? listed?.reports.find((report) => report.firmName === input.report.firmName)
        : undefined;
    const duplicate = step.duplicateOf ?? sameFirm?.reference;
    return {
      placement: !step.group
        ? { kind: "stand_alone" }
        : listed
          ? { kind: "existing", groupId: listed.id }
          : { kind: "new", title: step.group },
      reason: step.reason ?? `Fake grouper: scripted ${step.group ?? "stand alone"}.`,
      duplicateOf: duplicate
        ? { reference: duplicate, reason: "Fake grouper: scripted likely duplicate." }
        : null,
    };
  },
};
