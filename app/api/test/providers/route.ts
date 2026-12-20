import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
} from "@/lib/access/gate";
import type { FakeClassifierStep } from "@/lib/ai/fake-classifier";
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
  const steps =
    typeof body === "object" && body !== null && "classifier" in body
      ? body.classifier
      : null;
  if (
    !Array.isArray(steps) ||
    !steps.every(
      (step: unknown) =>
        typeof step === "object" &&
        step !== null &&
        "outcome" in step &&
        TRIGGER_OUTCOMES.includes(step.outcome as never),
    )
  ) {
    return Response.json({ error: "Send { classifier: [...] }." }, { status: 400 });
  }

  const { fakeClassifierControl } = await import("@/lib/ai/fake-classifier");
  fakeClassifierControl.setScript(steps as FakeClassifierStep[]);
  return Response.json({ classifier: fakeClassifierControl.remaining() });
}
