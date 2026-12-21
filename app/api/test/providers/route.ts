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
  const { classifier, tagger, taggerFallback, releaseTagger } = body as Record<string, unknown>;
  const grouper = grouperScript(body as Record<string, unknown>);
  const wanted =
    grouper !== null ||
    classifier !== undefined ||
    tagger !== undefined ||
    taggerFallback !== undefined ||
    releaseTagger === true;
  if (
    !wanted ||
    grouper === "invalid" ||
    (classifier !== undefined && !isClassifierScript(classifier)) ||
    (tagger !== undefined && !(Array.isArray(tagger) && tagger.every(isTaggerStep))) ||
    (taggerFallback !== undefined && !isTaggerStep(taggerFallback))
  ) {
    return Response.json({ error: USAGE }, { status: 400 });
  }

  const answer: Record<string, number> = {};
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

const USAGE =
  "Send any of { classifier: [...], tagger: [...], taggerFallback: {...}, releaseTagger: true, grouper: [...], grouperRules: [...], grouperFallback: {...}, releaseGrouper: true }.";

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
  const { tags } = step as { tags?: unknown };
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
