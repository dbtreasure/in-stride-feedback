import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { fakeLinear, fakeLinearControl } from "./fake-linear";
import type { LinearFields } from "./fields";
import { createLinearApi } from "./linear-api";
import { LinearRejectedError, type NewLinearIssue } from "./port";

const config = { teamId: randomUUID(), projectId: randomUUID(), apiKey: "stub" };
const draft: NewLinearIssue = { id: randomUUID(), title: "Search", description: "Find reports", status: "to_do", priority: 2 };
const created = {
  id: draft.id, title: draft.title, description: draft.description, priority: draft.priority,
  identifier: "CORE-142", url: "https://linear.app/example/issue/CORE-142", state: { type: "unstarted", name: "Todo" },
};
const member = { id: randomUUID(), name: "Alex" };
const label = { id: randomUUID(), name: "Bug" };
const cycle = { id: randomUUID(), name: null, number: 4 };
const milestone = { id: randomUUID(), name: "Beta" };
const parent = { id: randomUUID(), identifier: "CORE-139", title: "Reports" };
const related = { id: randomUUID(), identifier: "CORE-140", title: "Review feedback" };
const state = { id: randomUUID(), type: "unstarted", position: 0 };
const options = {
  team: { members: { nodes: [member] }, cycles: { nodes: [cycle] }, issues: { nodes: [parent, related] } },
  project: { projectMilestones: { nodes: [milestone] } },
  labels: { nodes: [label] },
};
const answer = (data: unknown) => Response.json({ data });

function setup() {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(answer(options))
    .mockResolvedValueOnce(answer({ workflowStates: { nodes: [state] } }))
    .mockResolvedValueOnce(answer({ issueCreate: { success: true, issue: created } }));
  const calls = () => request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  return { request, calls, linear: createLinearApi({ ...config, fetch: request }) };
}

describe("Linear issue options and creation", () => {
  it("reads team options and project milestones, with display labels for cycles and issues", async () => {
    const { linear, calls } = setup();
    expect(await linear.getOptions!()).toEqual({
      members: [member], labels: [label], milestones: [milestone],
      cycles: [{ id: cycle.id, name: "Cycle 4" }],
      issues: [{ id: parent.id, name: "CORE-139 Reports" }, { id: related.id, name: "CORE-140 Review feedback" }],
    });
    expect(calls()[0].variables).toEqual({ teamId: config.teamId, labelTeam: config.teamId, projectId: config.projectId, issues: { project: { id: { eq: config.projectId } } } });
    expect(calls()[0].query).toContain("team(id: $teamId)");
    expect(calls()[0].query).toContain("project(id: $projectId)");
  });

  it("sends only supported issue fields and preserves estimate zero", async () => {
    const { linear, calls } = setup();
    const fields = {
      assigneeId: member.id, labelIds: [label.id], cycleId: cycle.id, projectMilestoneId: milestone.id,
      estimate: 0, dueDate: "2027-02-28", subscriberIds: [member.id], parentId: parent.id,
    };
    await linear.createIssue({ ...draft, fields });
    expect(calls()[0].variables.issues).toEqual({ project: { id: { eq: config.projectId } }, id: { in: [parent.id] } });
    expect(calls()[2].variables.input).toEqual({
      id: draft.id, title: draft.title, description: draft.description, priority: draft.priority,
      teamId: config.teamId, projectId: config.projectId, stateId: state.id, ...fields,
    });
  });

  it("explicitly clears the project so a sub-issue cannot inherit it", async () => {
    const { linear, calls } = setup();
    await linear.createIssue({ ...draft, fields: { parentId: parent.id, noProject: true } });
    expect(calls()[2].variables.input).toMatchObject({ projectId: null, parentId: parent.id });
    expect(calls()[2].variables.input).not.toHaveProperty("noProject");
  });

  it.each<LinearFields>([
    { assigneeId: label.id }, { labelIds: [member.id] }, { cycleId: randomUUID() }, { parentId: randomUUID() },
    { subscriberIds: [member.id, randomUUID()] }, { projectMilestoneId: randomUUID() },
    { noProject: true, projectMilestoneId: milestone.id }, { relation: "blocks", relatedId: randomUUID() },
    { relation: "related" }, { relatedId: related.id }, { estimate: 65 }, { dueDate: "2027-02-29" },
  ])("rejects incompatible or out-of-scope fields before a mutation %j", async (fields) => {
    const { linear, calls } = setup();
    await expect(linear.createIssue({ ...draft, fields })).rejects.toBeInstanceOf(LinearRejectedError);
    expect(calls().every(({ query }) => query.startsWith("query "))).toBe(true);
  });

  it.each(["related", "blocks", "blocked_by", "duplicate"] as const)("maps %s with the correct direction", async (relation) => {
    const { linear, calls, request } = setup();
    const reverse = relation === "blocked_by";
    const source = reverse ? related.id : draft.id;
    const sourceState = relation === "duplicate" ? { type: "duplicate", name: "Duplicate" } : created.state;
    request.mockResolvedValueOnce(answer({
      issueRelationCreate: { success: true, issueRelation: { issue: { id: source, state: sourceState } } },
    }));
    const result = await linear.createIssue({ ...draft, fields: { relation, relatedId: related.id } });
    expect(result).toMatchObject({ id: draft.id, stateName: sourceState.name, stateType: sourceState.type });
    expect(result.relationUnconfirmed).toBeUndefined();
    expect(calls()[2].variables.input).not.toHaveProperty("relatedId");
    expect(calls()[2].variables.input).not.toHaveProperty("relation");
    expect(calls()[3].variables.input).toEqual({
      issueId: source, relatedIssueId: reverse ? draft.id : related.id, type: reverse ? "blocks" : relation,
    });
  });

  it.each(["timeout", "refused", "unsuccessful"])("retains the created issue on relation %s", async (failure) => {
    const { linear, calls, request } = setup();
    if (failure === "timeout") request.mockRejectedValueOnce(new Error("timed out"));
    if (failure === "refused") request.mockResolvedValueOnce(Response.json({ errors: [{ message: "refused" }] }));
    if (failure === "unsuccessful") request.mockResolvedValueOnce(answer({ issueRelationCreate: { success: false } }));
    await expect(linear.createIssue({ ...draft, fields: { relation: "blocks", relatedId: related.id } }))
      .resolves.toMatchObject({ id: draft.id, identifier: created.identifier, relationUnconfirmed: true });
    expect(calls().filter(({ query }) => query.includes("issueCreate("))).toHaveLength(1);
  });

  it("mirrors picker validation and relation failures in fake mode", async () => {
    fakeLinearControl.reset();
    try {
      const choices = await fakeLinear.getOptions!();
      const fields = { relation: "duplicate", relatedId: choices.issues[0]!.id } as const;
      await expect(fakeLinear.createIssue({ ...draft, fields: { assigneeId: randomUUID() } }))
        .rejects.toBeInstanceOf(LinearRejectedError);
      fakeLinearControl.setScript([{ failRelation: true }]);
      await expect(fakeLinear.createIssue({ ...draft, fields })).resolves.toMatchObject({ relationUnconfirmed: true });
      expect(fakeLinearControl.issues()).toHaveLength(1);
      expect(fakeLinearControl.issues()[0]?.received.fields).toEqual(fields);
      expect((await fakeLinear.getOptions!()).issues.some(({ id }) => id === draft.id)).toBe(true);
    } finally {
      fakeLinearControl.reset();
    }
  });
});
