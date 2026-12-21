"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { MAX_TAG_NAME_CHARS, sameTagName, tidyTagName } from "@/lib/tags/view";

/** What choosing an option does. */
export type TagChoice =
  /** Apply a saved tag (one AI suggested is thereby approved). */
  | { kind: "existing"; tagId: string }
  /** Save a new tag under this name and apply it. */
  | { kind: "create"; label: string };

type Option = { key: string; label: string; hint?: string; choice: TagChoice };

/**
 * The tag picker: type to search the saved tags, or to name a new one. The
 * Down arrow lists every tag that can be added. Arrow keys move through the
 * matches and Enter applies the one marked. "Create"
 * is offered only when no saved tag has that name, whatever its case or
 * spacing, so the same tag is never saved twice.
 */
export function TagPicker({
  available,
  suggested,
  applied,
  disabled,
  onChoose,
}: {
  /** Saved tags not on the report and not suggested for it. */
  available: { id: string; label: string; description: string }[];
  /** Tags AI suggested and nobody has decided: choosing one approves it. */
  suggested: { tagId: string; label: string }[];
  /** Tags already on the report: they cannot be added again. */
  applied: { id: string; label: string }[];
  disabled: boolean;
  onChoose: (choice: TagChoice) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputId = useId();
  const listId = useId();

  const name = tidyTagName(query);
  const wanted = name.toLowerCase();
  const matches = (label: string) => label.toLowerCase().includes(wanted);
  const options: Option[] = [
    ...suggested
      .filter((tag) => matches(tag.label))
      .map((tag) => ({
        key: tag.tagId,
        label: tag.label,
        hint: "Suggested",
        choice: { kind: "existing", tagId: tag.tagId } as const,
      })),
    ...available
      .filter((tag) => matches(tag.label))
      .map((tag) => ({
        key: tag.id,
        label: tag.label,
        choice: { kind: "existing", tagId: tag.id } as const,
      })),
  ];
  const onReport = applied.find((tag) => sameTagName(tag.label, name));
  const saved = [...available, ...suggested, ...applied].some((tag) => sameTagName(tag.label, name));
  if (name !== "" && !saved && name.length <= MAX_TAG_NAME_CHARS) {
    options.push({ key: "create", label: `Create “${name}”`, choice: { kind: "create", label: name } });
  }
  const marked = Math.min(active, options.length - 1);
  const typed = options.find((option) => option.key === "create" || sameTagName(option.label, name));

  function choose(option: Option | undefined) {
    if (!option || disabled) return;
    setQuery("");
    setActive(0);
    setOpen(false);
    onChoose(option.choice);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) return setOpen(true);
      if (options.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((marked + step + options.length) % options.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (open) choose(options[marked]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div className="bar">
      <div className="report-picker">
        <label htmlFor={inputId} className="visually-hidden">
          Add a tag
        </label>
        <input
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          placeholder="Add a tag"
          maxLength={MAX_TAG_NAME_CHARS + 20}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && options[marked] ? `${listId}-${options[marked].key}` : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            // The list shows while there is something typed, so it never sits
            // over the controls below a field that is only focused.
            setOpen(event.target.value.trim() !== "");
          }}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        <ul id={listId} role="listbox" aria-label="Tags" hidden={!open}>
          {options.map((option, index) => (
            <li
              key={option.key}
              id={`${listId}-${option.key}`}
              role="option"
              aria-selected={index === marked}
              aria-label={option.label}
              // Keeps the field focused, so choosing does not close the list first.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option)}
            >
              {option.label}
              {option.hint && <small> · {option.hint}</small>}
            </li>
          ))}
          {options.length === 0 && (
            <li role="presentation" className="dim">
              {onReport
                ? `“${onReport.label}” is already on this report`
                : name.length > MAX_TAG_NAME_CHARS
                  ? `A tag name is at most ${MAX_TAG_NAME_CHARS} characters`
                  : "No tags to add"}
            </li>
          )}
        </ul>
      </div>
      <button
        type="button"
        data-a="addtag"
        disabled={disabled || !name || !typed}
        onClick={() => choose(typed)}
      >
        Add
      </button>
    </div>
  );
}
