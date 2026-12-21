"use client";

import { createContext, useContext } from "react";
import type { OwnerLane } from "@/lib/kanban/view";

/** What the board lets the product owner do. Null for anyone else. */
export interface BoardActions {
  /** Places a work item; closes an open report when it succeeds. */
  move: (key: string, lane: OwnerLane) => Promise<void>;
  busy: boolean;
}

export const BoardActionsContext = createContext<BoardActions | null>(null);

export function useBoardActions(): BoardActions | null {
  return useContext(BoardActionsContext);
}
