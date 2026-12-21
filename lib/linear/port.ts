/**
 * The types of a workflow status in Linear. Every team names its own
 * statuses; each one has one of these types.
 */
export const LINEAR_STATE_TYPES = [
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
] as const;
export type LinearStateType = (typeof LINEAR_STATE_TYPES)[number];

export function isLinearStateType(value: unknown): value is LinearStateType {
  return LINEAR_STATE_TYPES.some((type) => type === value);
}

/** Linear's priority scale: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export const LINEAR_PRIORITIES = [0, 1, 2, 3, 4] as const;
export type LinearPriority = (typeof LINEAR_PRIORITIES)[number];

export const PRIORITY_LABEL: Record<LinearPriority, string> = {
  0: "No priority",
  1: "Urgent",
  2: "High",
  3: "Medium",
  4: "Low",
};

export function isLinearPriority(value: unknown): value is LinearPriority {
  return LINEAR_PRIORITIES.some((priority) => priority === value);
}

/** Everything the app sends when creating an issue. Nothing else leaves In Stride. */
export interface NewLinearIssue {
  /** The draft's identifier (a UUID v4), fixed before the first attempt and sent as the issue's id. */
  id: string;
  title: string;
  description: string;
  priority: LinearPriority;
  /** The planned status the product owner chose for it. */
  status: "backlog" | "to_do";
}

/**
 * An issue as Linear returned it. Every field is Linear's own: what the app
 * stores and shows about a linked issue comes from here, never from a draft.
 */
export interface LinearIssue {
  /** The issue's id: the one the app sent. */
  id: string;
  /** Human-readable, such as CORE-141. */
  identifier: string;
  /** Opens the issue in Linear. */
  url: string;
  title: string;
  description: string;
  priority: LinearPriority;
  stateName: string;
  stateType: LinearStateType;
}

/**
 * Thrown by `createIssue` only when it is certain that no issue was created:
 * Linear answered and refused, or the request was never sent. Any other throw
 * leaves the outcome unknown.
 */
export class LinearRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinearRejectedError";
  }
}

/**
 * The seam for Linear. The app has a real adapter (Linear's GraphQL API) and
 * a controllable fake.
 *
 * `createIssue` resolves only when Linear returned the issue. It throws
 * `LinearRejectedError` when certainly nothing was created. Any other throw
 * means no issue was returned, which is not the same as none being created:
 * a request can time out after Linear acted on it. So the app never retries
 * blind; it first asks `findIssues` for the id it sent.
 *
 * There is deliberately no way to update an issue: the app never changes one
 * after it exists.
 */
export interface LinearPort {
  /** Ensure a reference-only comment exists, using its persistent UUID on every attempt. */
  ensureReportComment(input: { id: string; issueId: string; reference: string }): Promise<void>;
  createIssue(issue: NewLinearIssue): Promise<LinearIssue>;
  /** The issues with these ids that exist. An id that names none is simply left out. */
  findIssues(ids: readonly string[]): Promise<LinearIssue[]>;
}
