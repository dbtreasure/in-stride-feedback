import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
} from "@/lib/access/gate";
import type { FakeClassifierStep } from "@/lib/ai/fake-classifier";
import type { FakeGrouperRule, FakeGrouperStep } from "@/lib/ai/fake-grouper";
import type { FakeTaggerStep } from "@/lib/ai/fake-tagger";
import { getProviderMode } from "@/lib/ai/provider-mode";
import { TRIGGER_OUTCOMES } from "@/lib/db/schema";
import type { FakeEmailStep } from "@/lib/email/fake-sender";
import type { FakeLinearStep } from "@/lib/linear/fake-linear";
import { isLinearStateType, type LinearStateType } from "@/lib/linear/port";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Control channel for the fake providers, used by the automated browser
 * checks to script what the next provider calls return.
 *
 * It does not exist outside fake provider mode: every other server answers
 * 404, including every deployment (see lib/ai/provider-mode.ts).
 */
export async function POST(request: Request): Promise<Response> {
  if (getProviderMode(process.env).mode !== "fake") {
    return new Response(null, { status: 404 });
  }
  const access = decideAccess(
    getAccessConfig(process.env),
    readCookie(request.headers.get("cookie"), ACCESS_COOKIE),
  );
  if (access !== "granted") return new Response(null, { status: 401 });

  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null) {
    return Response.json({ error: USAGE }, { status: 400 });
  }
  const { classifier, tagger, taggerFallback, releaseTagger, email, emailFallback, sentEmails, receivedEmail } =
    body as Record<string, unknown>;
  const wantsEmail = email !== undefined || emailFallback !== undefined || sentEmails === true;
  const grouper = grouperScript(body as Record<string, unknown>);
  const linear = linearScript(body as Record<string, unknown>);
  const wanted =
    grouper !== null ||
    linear !== null ||
    wantsEmail ||
    receivedEmail !== undefined ||
    classifier !== undefined ||
    tagger !== undefined ||
    taggerFallback !== undefined ||
    releaseTagger === true;
  if (
    !wanted ||
    grouper === "invalid" ||
    linear === "invalid" ||
    (classifier !== undefined && !isClassifierScript(classifier)) ||
    (tagger !== undefined && !(Array.isArray(tagger) && tagger.every(isTaggerStep))) ||
    (taggerFallback !== undefined && !isTaggerStep(taggerFallback)) ||
    (email !== undefined && !(Array.isArray(email) && email.every(isEmailStep))) ||
    (emailFallback !== undefined && !isEmailStep(emailFallback)) ||
    (receivedEmail !== undefined && !isReceivedEmail(receivedEmail))
  ) {
    return Response.json({ error: USAGE }, { status: 400 });
  }

  const answer: Record<string, unknown> = {};
  if (classifier !== undefined) {
    const { fakeClassifierControl } = await import("@/lib/ai/fake-classifier");
    fakeClassifierControl.setScript(classifier as FakeClassifierStep[]);
    answer.classifier = fakeClassifierControl.remaining();
  }
  if (tagger !== undefined || taggerFallback !== undefined || releaseTagger === true) {
    const { fakeTaggerControl } = await import("@/lib/ai/fake-tagger");
    // Held calls are let go first, so they answer as they were scripted.
    if (releaseTagger === true) answer.released = fakeTaggerControl.release();
    if (tagger !== undefined || taggerFallback !== undefined) {
      fakeTaggerControl.setScript(
        (tagger ?? []) as FakeTaggerStep[],
        (taggerFallback ?? {}) as FakeTaggerStep,
      );
      answer.tagger = fakeTaggerControl.remaining();
    }
  }
  if (grouper !== null) {
    const { fakeGrouperControl } = await import("@/lib/ai/fake-grouper");
    // Held calls are let go first, so they answer as they were scripted.
    if (grouper.release) answer.releasedGrouper = fakeGrouperControl.release();
    if (grouper.script) {
      fakeGrouperControl.setScript(grouper.script.steps, grouper.script);
      answer.grouper = fakeGrouperControl.remaining();
    }
  }
  if (wantsEmail) {
    const { fakeEmailControl } = await import("@/lib/email/fake-sender");
    if (email !== undefined || emailFallback !== undefined) {
      fakeEmailControl.setScript(
        (email ?? []) as FakeEmailStep[],
        (emailFallback ?? {}) as FakeEmailStep,
      );
    }
    // What the fake provider accepted: nothing was sent anywhere.
    if (sentEmails === true) answer.sentEmails = fakeEmailControl.sent();
  }
  if (linear !== null) {
    // Scripts and reads the fake only: no call is made to Linear.
    const { fakeLinearControl } = await import("@/lib/linear/fake-linear");
    if (linear.reset) fakeLinearControl.reset();
    if (linear.script) fakeLinearControl.setScript(linear.script.steps, linear.script.fallback);
    if (linear.unavailable !== null) fakeLinearControl.setUnavailable(linear.unavailable);
    if (linear.state) answer.linearState = fakeLinearControl.setState(linear.state.issue, linear.state.state);
    // What the fake holds and everything it was sent, refused payloads included.
    if (linear.read) {
      answer.linearIssues = fakeLinearControl.issues();
      answer.linearReceived = fakeLinearControl.received();
      answer.linearCalls = fakeLinearControl.calls();
    }
  }
  if (isReceivedEmail(receivedEmail)) {
    // Placed in the fake provider only: no email is received from anywhere.
    // The check then posts the signed event that names it.
    const { fakeEmailReaderControl } = await import("@/lib/email/fake-reader");
    fakeEmailReaderControl.receive({ ...receivedEmail, receivedFor: receivedEmail.to, html: null });
    answer.receivedEmail = receivedEmail.emailId;
  }
  return Response.json(answer);
}

type GrouperScript = { steps: FakeGrouperStep[]; rules: FakeGrouperRule[]; fallback: FakeGrouperStep };

/**
 * What the request asks of the fake grouping model: null when nothing,
 * "invalid" when it is malformed. `grouper`, `grouperRules` and
 * `grouperFallback` together replace its script.
 */
function grouperScript(
  body: Record<string, unknown>,
): { release: boolean; script: GrouperScript | null } | "invalid" | null {
  const { grouper, grouperRules, grouperFallback, releaseGrouper } = body;
  const scripted =
    grouper !== undefined || grouperRules !== undefined || grouperFallback !== undefined;
  if (!scripted && releaseGrouper !== true) return null;
  const isStep = (step: unknown) =>
    typeof step === "object" &&
    step !== null &&
    !Array.isArray(step) &&
    (!("group" in step) || typeof step.group === "string");
  const isRule = (rule: unknown) =>
    typeof rule === "object" &&
    rule !== null &&
    "commentIncludes" in rule &&
    Array.isArray(rule.commentIncludes) &&
    rule.commentIncludes.every((phrase: unknown) => typeof phrase === "string") &&
    "step" in rule &&
    isStep(rule.step);
  if (
    (grouper !== undefined && !(Array.isArray(grouper) && grouper.every(isStep))) ||
    (grouperRules !== undefined && !(Array.isArray(grouperRules) && grouperRules.every(isRule))) ||
    (grouperFallback !== undefined && !isStep(grouperFallback))
  ) {
    return "invalid";
  }
  return {
    release: releaseGrouper === true,
    script: scripted
      ? {
          steps: (grouper ?? []) as FakeGrouperStep[],
          rules: (grouperRules ?? []) as FakeGrouperRule[],
          fallback: (grouperFallback ?? {}) as FakeGrouperStep,
        }
      : null,
  };
}

type LinearScript = {
  reset: boolean;
  script: { steps: FakeLinearStep[]; fallback: FakeLinearStep } | null;
  unavailable: boolean | null;
  state: { issue: string; state: LinearStateType } | null;
  read: boolean;
};

/**
 * What the request asks of the fake Linear: null when nothing, "invalid" when
 * it is malformed. `linear` and `linearFallback` together replace its script.
 */
function linearScript(body: Record<string, unknown>): LinearScript | "invalid" | null {
  const { linear, linearFallback, linearUnavailable, linearState, linearIssues, resetLinear } = body;
  const scripted = linear !== undefined || linearFallback !== undefined;
  if (
    !scripted &&
    linearUnavailable === undefined &&
    linearState === undefined &&
    linearIssues !== true &&
    resetLinear !== true
  ) {
    return null;
  }
  const isStep = (step: unknown) => typeof step === "object" && step !== null && !Array.isArray(step);
  const state =
    typeof linearState === "object" && linearState !== null
      ? (linearState as { issue?: unknown; state?: unknown })
      : null;
  if (
    (linear !== undefined && !(Array.isArray(linear) && linear.every(isStep))) ||
    (linearFallback !== undefined && !isStep(linearFallback)) ||
    (linearUnavailable !== undefined && typeof linearUnavailable !== "boolean") ||
    (linearState !== undefined &&
      !(state && typeof state.issue === "string" && isLinearStateType(state.state)))
  ) {
    return "invalid";
  }
  return {
    reset: resetLinear === true,
    script: scripted
      ? { steps: (linear ?? []) as FakeLinearStep[], fallback: (linearFallback ?? {}) as FakeLinearStep }
      : null,
    unavailable: typeof linearUnavailable === "boolean" ? linearUnavailable : null,
    state:
      state && typeof state.issue === "string" && isLinearStateType(state.state)
        ? { issue: state.issue, state: state.state }
        : null,
    read: linearIssues === true,
  };
}

const USAGE =
  "Send any of { linear: [...], linearFallback: {...}, linearUnavailable: true|false, linearState: { issue, state }, linearIssues: true, resetLinear: true, classifier: [...], tagger: [...], taggerFallback: {...}, releaseTagger: true, email: [...], emailFallback: {...}, sentEmails: true, receivedEmail: { emailId, from, to: [...], subject, text }, grouper: [...], grouperRules: [...], grouperFallback: {...}, releaseGrouper: true }.";

function isClassifierScript(steps: unknown): boolean {
  return (
    Array.isArray(steps) &&
    steps.every(
      (step: unknown) =>
        typeof step === "object" &&
        step !== null &&
        "outcome" in step &&
        TRIGGER_OUTCOMES.includes(step.outcome as never),
    )
  );
}

/** A fake tagger step: `{ tags?: [{ tagId, reason? }], fail?, hold? }`. */
function isTaggerStep(step: unknown): boolean {
  if (typeof step !== "object" || step === null || Array.isArray(step)) return false;
  const { tags, potentialUrgency } = step as { tags?: unknown; potentialUrgency?:unknown };
  if (potentialUrgency !== undefined && typeof potentialUrgency !== "boolean") return false;
  return (
    tags === undefined ||
    (Array.isArray(tags) &&
      tags.every(
        (tag: unknown) =>
          typeof tag === "object" &&
          tag !== null &&
          "tagId" in tag &&
          typeof tag.tagId === "string",
      ))
  );
}

/** A fake email step: `{ fail? }`. */
function isEmailStep(step: unknown): boolean {
  return typeof step === "object" && step !== null && !Array.isArray(step);
}

/** An email for the fake provider to hold: `{ emailId, from, to, subject, text }`. */
function isReceivedEmail(
  value: unknown,
): value is { emailId: string; from: string; to: string[]; subject: string; text: string } {
  if (typeof value !== "object" || value === null) return false;
  const { emailId, from, to, subject, text } = value as Record<string, unknown>;
  return (
    typeof emailId === "string" &&
    typeof from === "string" &&
    Array.isArray(to) &&
    to.every((entry) => typeof entry === "string") &&
    typeof subject === "string" &&
    typeof text === "string"
  );
}
