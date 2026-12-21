"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { WorkItem } from "@/lib/kanban/view";
import {
  PROFILES,
  PROFILE_LABEL,
  pendingChanges,
  previewProfile,
  profileSummary,
  scopeLabel,
  type Profile,
} from "@/lib/prioritization/profiles";

/**
 * The Prioritization profiles dropdown, under its button. A profile is
 * previewed only by clicking it (or pressing it from the keyboard): pointing
 * at one changes nothing. Clicking the profile being previewed stops the
 * preview. Nothing here saves anything.
 */
export function Profiles({
  items,
  visibleKeys,
  profile,
  onChoose,
}: {
  /** The board as the product owner is shown it: each profile says what it would put first. */
  items: readonly WorkItem[];
  /**
   * The keys of the work items the board's filter and search show, when it is
   * filtered. A profile orders the whole board, so each option then says how
   * many of the items it would change are hidden.
   */
  visibleKeys?: ReadonlySet<string>;
  /** The profile being previewed, if any. */
  profile: Profile | null;
  onChoose: (profile: Profile | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node | null)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="kb-profilebox" ref={box}>
      <button
        ref={button}
        type="button"
        className="kb-control"
        aria-label={profile===null?"Prioritization profiles":PROFILE_LABEL[profile]}
        aria-controls={menuId}
        aria-expanded={open}
        data-testid="profiles-button"
        onClick={() => setOpen((shown) => !shown)}
      >
        {profile === null ? "Manual" : PROFILE_LABEL[profile]} ⌄
      </button>
      <div
        className="kb-choices"
        id={menuId}
        hidden={!open}
        role="group"
        aria-label="Prioritization profiles"
        data-testid="profiles-menu"
      >
        {open &&
          PROFILES.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={profile === option}
              data-profile={option}
              onClick={() => {
                onChoose(profile === option ? null : option);
                setOpen(false);
                button.current?.focus();
              }}
            >
              <b>{PROFILE_LABEL[option]}</b>
              <small>{profileSummary(items, option)}</small>
              {visibleKeys !== undefined && (
                <small className="kb-scope" data-testid="profile-scope">
                  {scopeLabel(pendingChanges(items, previewProfile(items, option), visibleKeys))}
                </small>
              )}
            </button>
          ))}
        {open && (
          <small className="kb-choices-note">
            A preview covers the whole board and saves nothing. Work you placed by hand and work in
            delivery stay where they are.
          </small>
        )}
      </div>
    </div>
  );
}
