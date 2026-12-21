/** Keep the whole originating view, including filters and scroll, on a named staff route. */
export function reportOrigin(back: string | null, archived: boolean) {
  const fallback = archived ? "/inbox?archived=1" : "/inbox";
  const href = back && /^\/(inbox|kanban)(?:\?|$)/.test(back) ? back : fallback;
  const { pathname, searchParams } = new URL(href, "https://stride.invalid");
  const area = pathname === "/kanban" ? "Kanban"
    : searchParams.get("archived") === "1" ? "Archived reports" : "Inbox";
  const groupId = searchParams.get("group");
  // Archiving a member can dissolve the group. Return to its list in that case.
  const parent = searchParams.get("back");
  const list = groupId && parent && /^\/(inbox|kanban)(?:\?|$)/.test(parent)
    ? parent
    : groupId ? fallback : href;
  return { href, label: groupId ? "group" : area, groupId, list };
}
