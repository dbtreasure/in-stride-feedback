// The controllable stand-in for Linear. It is only ever used in fake provider
// mode (see lib/ai/provider-mode.ts) or by a test. It makes no network call
// and creates nothing anywhere: it keeps the issues it was asked to create.
import {
  LinearRejectedError,
  type LinearIssue,
  type LinearPort,
  type LinearPriority,
  type LinearStateType,
  type NewLinearIssue,
} from "./port";

/** One scripted answer to `createIssue`. Steps are used in order, one per call. */
export interface FakeLinearStep {
  /** Refuse, as Linear answering with an error would: a definite rejection, nothing created. */
  fail?: boolean;
  /** Create the issue, then throw as a request that timed out would: the caller never sees the issue. */
  timeoutAfterSuccess?: boolean;
}

/** An issue the fake holds, with exactly what it was sent. */
export interface FakeLinearIssue extends LinearIssue {
  received: NewLinearIssue;
}

// Kept on globalThis so every route in the server process shares one fake.
const state = globalThis as typeof globalThis & {
  __fakeLinear?: {
    script: FakeLinearStep[];
    fallback: FakeLinearStep;
    issues: FakeLinearIssue[];
    comments: { id: string; issueId: string; reference: string }[];
    /** Every payload `createIssue` was called with, whatever became of it. */
    received: NewLinearIssue[];
    lookups: string[][];
    /** Every call made to the port, by method name, oldest first. */
    calls: string[];
    unavailable: boolean;
    counter: number;
  };
};

function current() {
  state.__fakeLinear ??= {
    script: [],
    fallback: {},
    issues: [],
    comments: [],
    received: [],
    lookups: [],
    calls: [],
    unavailable: false,
    counter: 140,
  };
  return state.__fakeLinear;
}

const STATE_NAME: Record<LinearStateType, string> = {
  triage: "Triage",
  backlog: "Backlog",
  unstarted: "Todo",
  started: "In Progress",
  completed: "Done",
  canceled: "Canceled",
  duplicate: "Duplicate",
};

const strip = (issue: FakeLinearIssue): LinearIssue => ({
  id: issue.id,
  identifier: issue.identifier,
  url: issue.url,
  title: issue.title,
  description: issue.description,
  priority: issue.priority,
  stateName: issue.stateName,
  stateType: issue.stateType,
});

export const fakeLinearControl = {
  /**
   * Replaces the script for `createIssue`, and what every call answers once
   * the script is used up. With neither, every call creates its issue.
   */
  setScript(steps: FakeLinearStep[], fallback: FakeLinearStep = {}): void {
    const fake = current();
    fake.script = [...steps];
    fake.fallback = fallback;
  },
  /** While true every call throws, lookups included, as when Linear cannot be reached. */
  setUnavailable(unavailable: boolean): void {
    current().unavailable = unavailable;
  },
  /** Moves an issue to a status of this type, as work in Linear would. False when there is no such issue. */
  setState(idOrIdentifier: string, stateType: LinearStateType): boolean {
    const issue = current().issues.find(
      (candidate) => candidate.id === idOrIdentifier || candidate.identifier === idOrIdentifier,
    );
    if (!issue) return false;
    issue.stateType = stateType;
    issue.stateName = STATE_NAME[stateType];
    return true;
  },
  /** Changes an issue's own fields, as someone editing it in Linear would. False when there is no such issue. */
  edit(idOrIdentifier: string, fields: { title?: string; description?: string; priority?: LinearPriority }): boolean {
    const issue = current().issues.find(
      (candidate) => candidate.id === idOrIdentifier || candidate.identifier === idOrIdentifier,
    );
    if (!issue) return false;
    Object.assign(issue, fields);
    return true;
  },
  /** Every call made to the port, by method name, oldest first. It has no method that updates an issue. */
  calls(): string[] {
    return [...current().calls];
  },
  comments() {
    return current().comments.map((comment) => ({ ...comment }));
  },
  /** Every issue the fake holds, oldest first. */
  issues(): FakeLinearIssue[] {
    return current().issues.map((issue) => ({ ...issue, received: { ...issue.received } }));
  },
  /** Every payload it was asked to create an issue from, including refused ones. */
  received(): NewLinearIssue[] {
    return current().received.map((payload) => ({ ...payload }));
  },
  /** The ids of each lookup made, oldest first. */
  lookups(): string[][] {
    return current().lookups.map((ids) => [...ids]);
  },
  /** Back to creating everything, holding nothing. */
  reset(): void {
    const fake = current();
    fake.script = [];
    fake.fallback = {};
    fake.issues = [];
    fake.comments = [];
    fake.received = [];
    fake.lookups = [];
    fake.calls = [];
    fake.unavailable = false;
  },
};

export const fakeLinear: LinearPort = {
  async ensureReportComment(input) {
    const fake = current();
    fake.calls.push("ensureReportComment");
    if (fake.unavailable) throw new Error("Fake Linear: unavailable.");
    if (!fake.comments.some(({ id }) => id === input.id)) fake.comments.push({ ...input });
  },

  async createIssue(input: NewLinearIssue): Promise<LinearIssue> {
    const fake = current();
    fake.calls.push("createIssue");
    fake.received.push({ ...input });
    if (fake.unavailable) throw new Error("Fake Linear: unavailable.");
    const step = fake.script.shift() ?? fake.fallback;
    if (step.fail) throw new LinearRejectedError("Fake Linear: scripted rejection.");
    // What Linear does with a repeated id is unverified, so the fake is strict:
    // the app must never depend on a repeat being accepted.
    if (fake.issues.some((issue) => issue.id === input.id)) {
      throw new LinearRejectedError("Fake Linear: an issue with this id already exists.");
    }
    fake.counter += 1;
    const stateType: LinearStateType = input.status === "to_do" ? "unstarted" : "backlog";
    const issue: FakeLinearIssue = {
      id: input.id,
      identifier: `CORE-${fake.counter}`,
      url: `https://linear.app/fake-workspace/issue/CORE-${fake.counter}`,
      title: input.title,
      description: input.description,
      priority: input.priority,
      stateName: STATE_NAME[stateType],
      stateType,
      received: { ...input },
    };
    fake.issues.push(issue);
    if (step.timeoutAfterSuccess) throw new Error("Fake Linear: timed out.");
    return strip(issue);
  },

  async findIssues(ids: readonly string[]): Promise<LinearIssue[]> {
    const fake = current();
    fake.calls.push("findIssues");
    fake.lookups.push([...ids]);
    if (fake.unavailable) throw new Error("Fake Linear: unavailable.");
    return fake.issues.filter((issue) => ids.includes(issue.id)).map(strip);
  },
};
