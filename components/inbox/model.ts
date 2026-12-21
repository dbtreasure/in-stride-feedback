import type { ReviewRow } from "@/lib/groups/view";
import type { StaffData, StaffFacts, StaffGroup, StaffReport } from "@/lib/staff/types";
import type { InboxView } from "./navigation";

export type Item = StaffReport | StaffGroup;
export type Candidate = {
  report: StaffReport;
  reason: string | null;
  duplicateOf?: ReviewRow["duplicateOf"];
  held?: boolean;
  destination?: StaffGroup;
};
export type Review = {
  kind: "manual" | "suggested" | "existing";
  title: string;
  id?: string;
  candidates: Candidate[];
};

export function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export function urgency(item: StaffFacts) {
  return item.escalated ? 2 : item.aiFlagged ? 1 : 0;
}

export function groupSummary(members: StaffReport[]) {
  const unread = members.filter((r) => !r.acknowledgedBy).length;
  const firms = new Set(members.map((r) => r.firmName).filter(Boolean));
  return `${count(members.length, "report")} · ${count(firms.size, "firm")}${unread ? ` · ${unread} unread` : ""}`;
}

export function received(iso: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

// A new group needs a compatible pair. An unlinked report can join any issue.
function groupable(candidates: Candidate[]) {
  if (candidates.length < 2) return [];
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { report } of candidates) {
    if (!report.linear) return candidates;
    const issue = report.linear.identifier;
    if (seen.has(issue)) shared.add(issue);
    seen.add(issue);
  }
  return candidates.filter(({ report }) => shared.has(report.linear!.identifier));
}

export function inboxModel(data: StaffData, view: InboxView) {
  const reports = new Map(data.reports.map((r) => [r.reference, r]));
  const groups = new Map(data.groups.map((g) => [g.id, g]));
  const children = new Map(data.groups.map((g) => [
    g.id, g.references.flatMap((ref) => reports.get(ref) ?? []),
  ]));
  function members(item: Item) {
    return "references" in item ? children.get(item.id) ?? [] : [item];
  }

  // A proposal is never a placement. Keep separate AI proposals separate,
  // even when the attention tile summarizes several groups at once.
  const suggestions: Review[] = [];
  const matches: Candidate[] = [];
  for (const group of data.review.groups) {
    const destination = groups.get(group.id);
    if (group.status === "approved" && (!destination || destination.archived)) continue;
    const candidates: Candidate[] = [];
    for (const row of group.rows) {
      const report = reports.get(row.reference);
      if (!report || report.archived || report.groupId || row.state === "member") continue;
      if (destination?.linear && report.linear && destination.linear.identifier !== report.linear.identifier) continue;
      candidates.push({
        report, reason: row.reason, duplicateOf: row.duplicateOf, held: row.state === "held", destination,
      });
    }
    if (group.status === "approved") matches.push(...candidates);
    else {
      const eligible = groupable(candidates);
      if (eligible.length) suggestions.push({ kind: "suggested", title: group.title, id: group.id, candidates: eligible });
    }
  }
  const live = data.reports.filter((r) => !r.archived);
  const queues = [
    { label: "Potentially urgent", filter: "AI flagged", icon: "alert", reports: live.filter((r) => urgency(r) === 1) },
    { label: "May belong together", filter: "Suggested group", icon: "group", reports: suggestions.flatMap((s) => s.candidates.map((c) => c.report)) },
    { label: "May match existing work", filter: "Existing work", icon: "link", reports: matches.map((c) => c.report) },
    { label: "Unread reports", filter: "Unread", icon: "mail", reports: live.filter((r) => !r.acknowledgedBy) },
  ] as const;

  const filters = [
    "All reports", ...queues.map((q) => q.filter), "Acknowledged", "Urgent", "Standalone", "Grouped",
    "Linked to Linear", "No Linear issue",
    ...Array.from(new Set([...live, ...data.groups].flatMap((r) => r.linear?.stateName ?? []))).sort().map((s) => `Linear · ${s}`),
    ...Array.from(new Set(live.flatMap((r) => r.tags))).sort().map((tag) => `Tag · ${tag}`),
  ];

  const { filter, sort, archived, groupsOnly } = view;
  const queue = queues.find((q) => q.filter === filter);
  // The ordinary view rolls each group up once. Attention filters expose
  // individual matching members with group context, including unread children.
  const items: Item[] = !archived && queue ? queue.reports : [
    ...data.groups,
    ...data.reports.filter((r) => !r.groupId || !groups.has(r.groupId) || filter === "Grouped"),
  ];
  const query = view.search.trim().toLowerCase().replace(/^#/, "");
  const rows = items.filter((item) => {
    if (item.archived !== archived || (groupsOnly && !("references" in item))) return false;
    if (filter === "Grouped" && !("groupId" in item && item.groupId)) return false;
    if (filter === "Standalone" && !("groupId" in item && !item.groupId)) return false;
    if (filter === "Acknowledged" && members(item).some((r) => !r.acknowledgedBy)) return false;
    if (filter === "Urgent" && !urgency(item)) return false;
    if (filter === "Linked to Linear" && !item.linear) return false;
    if (filter === "No Linear issue" && item.linear) return false;
    if (filter.startsWith("Linear · ") && item.linear?.stateName !== filter.slice(9)) return false;
    if (filter.startsWith("Tag · ") && !members(item).some((r) => r.tags.includes(filter.slice(6)))) return false;
    return !query || [
      item.title, item.linear?.identifier, item.linear?.title,
      ...members(item).flatMap((r) => [
        r.reference, r.comment, r.title, r.customerName, r.firmName, r.groupId && groups.get(r.groupId)?.title,
      ]),
    ].join(" ").toLowerCase().includes(query);
  }).map((item) => {
    const reports = members(item);
    const latest = reports.reduce((a, r) => r.createdAt > a ? r.createdAt : a, "");
    return { item, reports, latest, unread: reports.some((r) => !r.acknowledgedBy) };
  }).sort((a, b) => {
    const rank = sort === "Most votes" ? b.item.voters.length - a.item.voters.length
      : sort === "Urgency" ? urgency(b.item) - urgency(a.item) : 0;
    return rank || b.latest.localeCompare(a.latest);
  });
  // Attention cards switch to the entire queue. Review suggestions acts only
  // on the current rows, so a search miss can never become a staff exclusion.
  const visibleReviews: Review[] = [];
  if (!archived && (filter === "Suggested group" || filter === "Existing work")) {
    const shown = new Set(rows.map(({ item }) => item.key));
    const visible = ({ report }: Candidate) => shown.has(report.key);
    if (filter === "Existing work") {
      const candidates = matches.filter(visible);
      if (candidates.length) visibleReviews.push({ kind: "existing", title: "", candidates });
    } else {
      for (const review of suggestions) {
        const candidates = groupable(review.candidates.filter(visible));
        if (candidates.length) visibleReviews.push({ ...review, candidates });
      }
    }
  }
  return { groups, members, live, suggestions, matches, queues, filters, rows, visibleReviews };
}
