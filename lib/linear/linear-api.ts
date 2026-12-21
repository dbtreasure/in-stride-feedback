// Server only. The real Linear adapter: plain `fetch` against Linear's GraphQL
// API, including idempotent report comments.
//
// Automated tests stub the transport. For manual live checks, use a dedicated
// demo team with explicit Read and Write permissions for issue relations.
//
// Checked against Linear's published documentation and schema on 2026-12-20
// (linear.app/developers/graphql and packages/sdk/src/schema.graphql in
// github.com/linear/linear):
//   - the endpoint is `POST https://api.linear.app/graphql`
//   - a personal API key goes in `Authorization: <key>`, with no "Bearer"
//   - errors come back in an `errors` array, possibly with HTTP 200
//   - `issueCreate(input: IssueCreateInput!)` answers `IssuePayload`
//     (`success`, `issue`); the input takes `teamId: String!` and optional
//     `id` ("The identifier in UUID v4 format. If none is provided, the
//     backend will generate one."), `title`, `description` (Markdown),
//     `priority: Int` (0 none, 1 urgent, 2 high, 3 medium, 4 low),
//     `projectId` and `stateId`
//   - `Issue` has `id`, `identifier`, `url`, `title`, `priority` (a Float on
//     the same 0 to 4 scale) and `state: WorkflowState!`;
//     `WorkflowState.type` is one of triage, backlog, unstarted, started,
//     completed, canceled, duplicate
//   - `issues(filter: IssueFilter, first: Int, includeArchived: Boolean)` and
//     `workflowStates(filter: WorkflowStateFilter, first: Int)` exist, and
//     `IssueFilter.id` matches the issue's UUID
//
// Assumed, not found in what was read:
//   - `Issue.description` is the Markdown description, null when empty
//   - a 4xx answer, or an `errors` array on the mutation, means the issue was
//     not created (treated as a definite rejection); a network failure, a
//     timeout, a 5xx or an unreadable answer leaves that unknown
//   - `IssueFilter.id` accepts `{ in: [...] }`
//   - `WorkflowStateFilter` accepts `{ team: { id: { eq: ... } } }`, and
//     `WorkflowState` has a numeric `position` ordering statuses of one type
//   - what Linear answers when `issueCreate` repeats an id. The app does not
//     depend on it: it looks the id up before any second attempt.
import { z } from "zod";
import type { LinearConfig } from "./config";
import type { LinearOptions } from "./fields";
import {
  LinearRejectedError,
  isLinearPriority,
  isLinearStateType,
  validateLinearChoices,
  type LinearIssue,
  type LinearPort,
  type NewLinearIssue,
} from "./port";

const ENDPOINT = "https://api.linear.app/graphql";
const TIMEOUT_MS = 15_000;

const ISSUE_FIELDS = "id identifier url title description priority state { name type }";

const CREATE = `mutation InStrideIssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } }
}`;

// Team labels and workspace-wide labels are both applicable. Group headings
// cannot be assigned. Only show issues in the configured demo project, even within the same team.
const OPTIONS = `query InStrideOptions($teamId: String!, $projectId: String!, $labelTeam: ID!, $issues: IssueFilter) {
  team(id: $teamId) {
    members(first: 250, includeDisabled: false) { nodes { id name: displayName } }
    cycles(first: 250, filter: { isPast: { eq: false } }) { nodes { id name number } }
    issues(first: 250, orderBy: updatedAt, filter: $issues) { nodes { id identifier title } }
  }
  labels: issueLabels(first: 250, filter: {
    isGroup: { eq: false },
    or: [{ team: { id: { eq: $labelTeam } } }, { team: { null: true } }]
  }) { nodes { id name } }
  project(id: $projectId) { projectMilestones(first: 250) { nodes { id name } } }
}`;

const namedOptions = z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string() })) });
const optionsResponse = z.object({
  team: z.object({
    members: namedOptions,
    cycles: z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string().nullable(), number: z.number() })) }),
    issues: z.object({ nodes: z.array(z.object({ id: z.string(), identifier: z.string(), title: z.string() })) }),
  }),
  labels: namedOptions,
  project: z.object({ projectMilestones: namedOptions }),
});

// Marking a duplicate closes the source. Return that status with the new issue.
const RELATE = `mutation InStrideRelate($input: IssueRelationCreateInput!) {
  issueRelationCreate(input: $input) { success issueRelation { issue { id state { name type } } } }
}`;

const FIND = `query InStrideIssues($ids: [ID!], $first: Int!) {
  issues(filter: { id: { in: $ids } }, first: $first, includeArchived: true) { nodes { ${ISSUE_FIELDS} } }
}`;

const FIND_COMMENT = `query InStrideReportComment($id: ID!) {
  comments(filter: { id: { eq: $id } }, first: 1) { nodes { id issue { id } } }
}`;

const ADD_COMMENT = `mutation InStrideAddReport($input: CommentCreateInput!) {
  commentCreate(input: $input) { success comment { id issue { id } } }
}`;

const STATES = `query InStrideWorkflowStates($teamId: ID!) {
  workflowStates(filter: { team: { id: { eq: $teamId } } }, first: 100) { nodes { id type position } }
}`;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && name in value
    ? (value as Record<string, unknown>)[name]
    : undefined;

function toIssue(node: unknown): LinearIssue | null {
  const id = field(node, "id");
  const identifier = field(node, "identifier");
  const url = field(node, "url");
  const state = field(node, "state");
  const stateName = field(state, "name");
  const stateType = field(state, "type");
  const title = field(node, "title");
  const description = field(node, "description") ?? "";
  const priority = field(node, "priority");
  if (
    typeof id !== "string" ||
    typeof identifier !== "string" ||
    identifier === "" ||
    typeof url !== "string" ||
    !/^https:\/\//.test(url) ||
    typeof stateName !== "string" ||
    !isLinearStateType(stateType) ||
    typeof title !== "string" ||
    typeof description !== "string" ||
    !isLinearPriority(priority)
  ) {
    return null;
  }
  return { id, identifier, url, title, description, priority, stateName, stateType };
}

export function createLinearApi(
  config: Pick<LinearConfig, "apiKey" | "teamId" | "projectId"> & {
    /** For tests. The global fetch when left out. */
    fetch?: typeof fetch;
  },
): LinearPort {
  const doFetch = config.fetch ?? fetch;

  /**
   * One GraphQL call. Resolves with `data` only when Linear reported no
   * error. Throws `LinearRejectedError` when Linear answered and refused;
   * anything else thrown means the outcome is not known.
   */
  async function call(query: string, variables: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await doFetch(ENDPOINT, {
        method: "POST",
        cache: "no-store",
        headers: { Authorization: config.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      // The cause is left out: it can carry the request, and so the key.
      throw new Error("Linear could not be reached, or did not answer in time.");
    }
    const answer: unknown = await response.json().catch(() => null);
    const errors = field(answer, "errors");
    const refused = Array.isArray(errors) && errors.length > 0;
    if (refused || (response.status >= 400 && response.status < 500)) {
      throw new LinearRejectedError(`Linear refused the request (${response.status}).`);
    }
    if (!response.ok || answer === null) {
      throw new Error(`Linear did not give a usable answer (${response.status}).`);
    }
    return field(answer, "data");
  }

  /** The team's first status of the type the planned status stands for, if it has one. */
  async function stateIdFor(status: NewLinearIssue["status"]): Promise<string | null> {
    const wanted = status === "to_do" ? "unstarted" : "backlog";
    const nodes = field(field(await call(STATES, { teamId: config.teamId }), "workflowStates"), "nodes");
    if (!Array.isArray(nodes)) return null;
    const matches = nodes
      .filter((node: unknown) => field(node, "type") === wanted && typeof field(node, "id") === "string")
      .sort((a: unknown, b: unknown) => Number(field(a, "position") ?? 0) - Number(field(b, "position") ?? 0));
    return (field(matches[0], "id") as string | undefined) ?? null;
  }

  async function getOptions(selectedIssues?: string[]): Promise<LinearOptions> {
    const data = await call(OPTIONS, {
      teamId: config.teamId,
      labelTeam: config.teamId,
      projectId: config.projectId,
      // A saved selection can fall outside the picker's most recent issues.
      issues: {
        project: { id: { eq: config.projectId } },
        ...(selectedIssues?.length ? { id: { in: selectedIssues } } : {}),
      },
    });
    const parsed = optionsResponse.safeParse(data);
    if (!parsed.success) throw new Error("Linear did not return usable issue options.");
    const { team, labels, project } = parsed.data;
    return {
      members: team.members.nodes,
      labels: labels.nodes,
      cycles: team.cycles.nodes.map(({ id, name, number }) => ({ id, name: name || `Cycle ${number}` })),
      milestones: project.projectMilestones.nodes,
      issues: team.issues.nodes.map(({ id, identifier, title }) => ({ id, name: `${identifier} ${title}` })),
    };
  }

  return {
    getOptions,
    async ensureReportComment({ id, issueId, reference }) {
      // A previous request can time out after Linear saved the comment. Reconcile
      // by UUID, and use that same UUID even if two attempts overlap.
      const matches = (value: unknown) => field(value, "id") === id && field(field(value, "issue"), "id") === issueId;
      const nodes = field(field(await call(FIND_COMMENT, { id }), "comments"), "nodes");
      if (!Array.isArray(nodes)) throw new Error("Linear did not return the comment lookup.");
      if (nodes.some(matches)) return;
      if (nodes.length) throw new Error("The comment belongs to a different issue.");
      const result = await call(ADD_COMMENT, {
        input: { id, issueId, body: `Additional In Stride report: \`${reference}\``, doNotSubscribeToIssue: true },
      });
      const payload = field(result, "commentCreate");
      if (field(payload, "success") !== true || !matches(field(payload, "comment"))) {
        throw new Error("Linear did not confirm the report comment.");
      }
    },

    async createIssue(issue: NewLinearIssue): Promise<LinearIssue> {
      // Read before anything is created: a failure here created nothing.
      const fields = issue.fields ?? {};
      await validateLinearChoices(fields, () =>
        getOptions([fields.parentId, fields.relatedId].filter((id): id is string => !!id)),
      );
      let stateId: string | null;
      try {
        stateId = await stateIdFor(issue.status);
      } catch {
        throw new LinearRejectedError("Linear's statuses could not be read, so no issue was sent.");
      }
      const data = await call(CREATE, {
        input: {
          id: issue.id,
          teamId: config.teamId,
          // Omission would inherit a parent's project. Null explicitly opts out.
          projectId: fields.noProject ? null : config.projectId,
          assigneeId: fields.assigneeId,
          labelIds: fields.labelIds,
          cycleId: fields.cycleId,
          estimate: fields.estimate,
          dueDate: fields.dueDate,
          projectMilestoneId: fields.projectMilestoneId,
          parentId: fields.parentId,
          subscriberIds: fields.subscriberIds,
          title: issue.title,
          description: issue.description,
          priority: issue.priority,
          // Without a matching status Linear places the issue itself.
          ...(stateId ? { stateId } : {}),
        },
      });
      const payload = field(data, "issueCreate");
      const created = toIssue(field(payload, "issue"));
      if (field(payload, "success") !== true || !created) {
        throw new Error("Linear's answer carried no issue.");
      }
      if (created.id !== issue.id) {
        throw new Error("Linear returned an issue with a different id from the one sent.");
      }
      if (!fields.relation || !fields.relatedId) return created;

      // Linear has no relation field on IssueCreateInput. From this point the
      // issue is confirmed, even if the next mutation fails or times out.
      const reverse = fields.relation === "blocked_by";
      try {
        const result = await call(RELATE, {
          input: {
            type: reverse ? "blocks" : fields.relation,
            issueId: reverse ? fields.relatedId : created.id,
            relatedIssueId: reverse ? created.id : fields.relatedId,
          },
        });
        const relation = field(result, "issueRelationCreate");
        if (field(relation, "success") !== true) return { ...created, relationUnconfirmed: true };
        if (fields.relation === "duplicate") {
          const source = field(field(relation, "issueRelation"), "issue");
          const state = field(source, "state");
          const stateName = field(state, "name");
          const stateType = field(state, "type");
          if (field(source, "id") === created.id && typeof stateName === "string" && isLinearStateType(stateType)) {
            return { ...created, stateName, stateType };
          }
        }
        return created;
      } catch {
        return { ...created, relationUnconfirmed: true };
      }
    },

    async findIssues(ids: readonly string[]): Promise<LinearIssue[]> {
      if (ids.length === 0) return [];
      const data = await call(FIND, { ids: [...ids], first: Math.min(ids.length, 250) });
      const nodes = field(field(data, "issues"), "nodes");
      if (!Array.isArray(nodes)) throw new Error("Linear's answer carried no list of issues.");
      return nodes.flatMap((node: unknown) => {
        const issue = toIssue(node);
        return issue && ids.includes(issue.id) ? [issue] : [];
      });
    },
  };
}
