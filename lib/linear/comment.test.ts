import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createLinearApi } from "./linear-api";

describe("Linear report comments", () => {
  it("reconciles a timeout by persistent comment id without sending a second comment", async () => {
    const id = randomUUID();
    const issueId = randomUUID();
    const reference = "ESQ-0123ABCD";
    const saved = { id, issue: { id: issueId } };
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { comments: { nodes: [] } } }))
      .mockRejectedValueOnce(new Error("connection lost after creation"))
      .mockResolvedValueOnce(Response.json({ data: { comments: { nodes: [saved] } } }));
    const linear = createLinearApi({ teamId: randomUUID(), projectId: randomUUID(), apiKey: "stub", fetch: request });
    const send = () => linear.ensureReportComment({ id, issueId, reference });
    await expect(send()).rejects.toThrow();
    await send();
    const calls = request.mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
    expect(calls.map((call) => call.variables)).toEqual([
      { id },
      { input: { id, issueId, body: "Additional In Stride report: `ESQ-0123ABCD`", doNotSubscribeToIssue: true } },
      { id },
    ]);
  });
});
