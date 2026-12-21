import { useEffect, useId, useState } from "react";
import { MAX_LINEAR_SELECTIONS } from "@/lib/linear/content";
import type { LinearFields, LinearOptions } from "@/lib/linear/fields";
import type { HandoffLinear } from "./HandoffDrafts";
import styles from "./LinearDraftFields.module.css";

type Choices = LinearOptions["members"];

function SelectField({
  label,
  value,
  empty,
  options,
  onChange,
}: {
  label: string;
  value?: string;
  empty: string;
  options?: Choices;
  onChange: (id?: string) => void;
}) {
  return (
    <label>
      {label}
      <select
        className="kb-control"
        value={value ?? ""}
        disabled={!options?.length && !value}
        onChange={(event) => onChange(event.target.value || undefined)}
      >
        <option value="">{empty}</option>
        {value && !options?.some(({ id }) => id === value) && (
          <option value={value}>Saved selection unavailable</option>
        )}
        {options?.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A disclosure keeps multi-selection usable without keyboard modifiers on phones. */
function MultiField({
  label,
  values = [],
  options = [],
  onChange,
}: {
  label: string;
  values?: readonly string[];
  options?: Choices;
  onChange: (ids: string[]) => void;
}) {
  const labelId = useId();
  const summaryId = useId();
  const full = values.length >= MAX_LINEAR_SELECTIONS;
  const names = new Map(options.map(({ id, name }) => [id, name]));
  for (const id of values) {
    if (!names.has(id)) names.set(id, "Saved selection unavailable");
  }
  return (
    <div className={styles.multi}>
      <span id={labelId}>{label}</span>
      {names.size ? (
        <details>
          <summary id={summaryId} aria-labelledby={`${labelId} ${summaryId}`} className="kb-control">
            {values.length ? values.map((id) => names.get(id)).join(", ") : `Choose ${label.toLowerCase()}`}
          </summary>
          {full && <small role="status">You can select up to {MAX_LINEAR_SELECTIONS} {label.toLowerCase()}.</small>}
          <div className={styles.list} role="group" aria-labelledby={labelId}>
            {Array.from(names, ([id, name]) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={values.includes(id)}
                  disabled={full && !values.includes(id)}
                  onChange={(event) =>
                    onChange(event.target.checked ? [...values, id] : values.filter((v) => v !== id))
                  }
                />
                {name}
              </label>
            ))}
          </div>
        </details>
      ) : (
        <button className="kb-control" type="button" disabled aria-labelledby={labelId}>
          No {label.toLowerCase()} available
        </button>
      )}
    </div>
  );
}

const relations = [
  ["related", "Related to"],
  ["blocks", "Blocks"],
  ["blocked_by", "Blocked by"],
  ["duplicate", "Duplicate of"],
] as const;

export function LinearDraftFields({
  linear,
  fields,
  onChange,
  draftId,
}: {
  linear: HandoffLinear;
  fields: LinearFields;
  onChange: (fields: LinearFields) => void;
  draftId: string;
}) {
  const [options, setOptions] = useState<LinearOptions>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const available = linear.availability === "available";

  // Fetch once for the whole review. Changing tabs only switches the draft's field values.
  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/kanban/handoff/options", { signal: controller.signal });
        if (!response.ok) throw new Error();
        const result = (await response.json()) as { options?: LinearOptions };
        if (!result.options) throw new Error();
        if (!controller.signal.aborted) setOptions(result.options);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [available, attempt]);

  function patch(changes: Partial<LinearFields>) {
    onChange({ ...fields, ...changes });
  }

  return (
    <>
      {available &&
        !options &&
        (failed ? (
          <div role="status" className="kb-notice">
            Couldn’t load members, labels, cycles, milestones or issues from Linear.{" "}
            <button
              type="button"
              className="kb-plain"
              onClick={() => {
                setFailed(false);
                setAttempt(attempt + 1);
              }}
            >
              Try again
            </button>
          </div>
        ) : (
          <small role="status">Loading Linear options…</small>
        ))}
      <div className={`kb-fieldgrid ${styles.grid}`}>
        <label>
          Team
          <select className="kb-control" disabled>
            <option>{linear.teamName}</option>
          </select>
        </label>
        <SelectField
          label="Assignee"
          value={fields.assigneeId}
          empty="Unassigned"
          options={options?.members}
          onChange={(assigneeId) => patch({ assigneeId })}
        />
        <label>
          Project
          <select
            className="kb-control"
            value={fields.noProject ? "none" : "project"}
            onChange={(event) =>
              patch(
                event.target.value === "none"
                  ? { noProject: true, projectMilestoneId: undefined }
                  : { noProject: undefined },
              )
            }
          >
            <option value="project">{linear.projectName}</option>
            <option value="none">No project</option>
          </select>
        </label>
        <MultiField
          key={draftId}
          label="Labels"
          values={fields.labelIds}
          options={options?.labels}
          onChange={(labelIds) => patch({ labelIds: labelIds.length ? labelIds : undefined })}
        />
      </div>
      <details className={styles.props}>
        <summary>Scheduling, estimates, relations and subscribers</summary>
        <small>Choosing a cycle moves the issue to To do. Moving it to Backlog clears the cycle.</small>
        <div className={`kb-fieldgrid ${styles.grid}`}>
          <SelectField
            label="Cycle"
            value={fields.cycleId}
            empty={options?.cycles.length === 0 ? "No cycles available" : "No cycle"}
            options={options?.cycles}
            onChange={(cycleId) => patch({ cycleId })}
          />
          <label>
            Estimate
            <select
              className="kb-control"
              value={fields.estimate ?? ""}
              onChange={(event) => patch({ estimate: event.target.value ? Number(event.target.value) : undefined })}
            >
              <option value="">No estimate</option>
              {[1, 2, 3, 5, 8].map((points) => (
                <option key={points} value={points}>
                  {points}
                </option>
              ))}
            </select>
          </label>
          <label>
            Due date
            <input
              type="date"
              className="kb-editfield"
              value={fields.dueDate ?? ""}
              max="9999-12-31"
              onChange={(event) => patch({ dueDate: event.target.value || undefined })}
            />
          </label>
          <SelectField
            label="Milestone"
            value={fields.projectMilestoneId}
            empty={
              fields.noProject
                ? "Choose a project first"
                : options?.milestones.length === 0
                  ? "No milestones available"
                  : "No milestone"
            }
            options={fields.noProject ? undefined : options?.milestones}
            onChange={(projectMilestoneId) => patch({ projectMilestoneId })}
          />
          <SelectField
            label="Parent issue"
            value={fields.parentId}
            empty={options?.issues.length === 0 ? "No issues available" : "No parent issue"}
            options={options?.issues}
            onChange={(parentId) => patch({ parentId })}
          />
          <label>
            Relation
            <select
              className="kb-control"
              value={fields.relation ?? "related"}
              disabled={!options?.issues.length && !fields.relatedId}
              onChange={(event) => patch({ relation: relations.find(([id]) => id === event.target.value)?.[0] })}
            >
              {relations.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <SelectField
            label="Related issue"
            value={fields.relatedId}
            empty={options?.issues.length === 0 ? "No issues available" : "No related issue"}
            options={options?.issues}
            onChange={(relatedId) =>
              patch({ relatedId, relation: relatedId ? (fields.relation ?? "related") : undefined })
            }
          />
          <MultiField
            key={draftId}
            label="Subscribers"
            values={fields.subscriberIds}
            options={options?.members}
            onChange={(subscriberIds) => patch({ subscriberIds: subscriberIds.length ? subscriberIds : undefined })}
          />
        </div>
        {fields.relation && !fields.relatedId && (
          <small role="status">Choose a related issue to include this relation.</small>
        )}
        {fields.relation === "duplicate" && fields.relatedId && (
          <p className="kb-notice" role="status">
            Linear will close the new issue as a duplicate of the related issue.
          </p>
        )}
      </details>
    </>
  );
}
