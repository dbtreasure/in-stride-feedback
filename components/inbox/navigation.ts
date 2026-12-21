import { reportInPath } from "@/lib/inbox/last-report";

type Query = Pick<URLSearchParams, "get">;

export function readView(query: Query) {
  return {
    archived: query.get("archived") === "1",
    groupsOnly: query.get("groups") === "1",
    folded: query.get("fold") === "1",
    search: query.get("q") ?? "",
    filter: query.get("filter") || "All reports",
    sort: query.get("sort") || "Newest",
  };
}

export type InboxView = ReturnType<typeof readView>;

export function inboxUrl(view: InboxView, scroll = 0) {
  const params = new URLSearchParams();
  if (view.archived) params.set("archived", "1");
  if (view.groupsOnly) params.set("groups", "1");
  if (view.folded) params.set("fold", "1");
  if (view.search) params.set("q", view.search);
  if (view.filter !== "All reports") params.set("filter", view.filter);
  if (view.sort !== "Newest") params.set("sort", view.sort);
  if (scroll > 0) params.set("scroll", String(Math.round(scroll)));
  return params.size ? `/inbox?${params}` : "/inbox";
}

export function groupUrl(id: string, back: string, archived: boolean) {
  const params = new URLSearchParams({ group: id, back });
  if (archived) params.set("archived", "1");
  return `/inbox?${params}`;
}

export function reportUrl(reference: string, back: string) {
  return `/inbox/${encodeURIComponent(reference)}?back=${encodeURIComponent(back)}`;
}

// Group links can originate in either staff workspace, or in a member report.
export function groupOrigin(query: Query, archived: boolean) {
  const back = query.get("back") ?? "";
  if (/^\/kanban(?:\?|$)/.test(back)) return { href: back, label: "Kanban" };
  if (reportInPath(back.split("?", 1)[0] ?? "")) return { href: back, label: "report" };
  return {
    href: /^\/inbox(?:\?|$)/.test(back) ? back : archived ? "/inbox?archived=1" : "/inbox",
    label: archived ? "Archived reports" : "Inbox",
  };
}
