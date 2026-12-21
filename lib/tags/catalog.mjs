// The small seeded list a report's tags are chosen from. Plain JavaScript so
// the database scripts can load it without a build step (types in
// catalog.d.mts). AI proposes from this list and staff add from it; the
// descriptions are shown to both.
export const REPORT_TAGS = [
  {
    id: "incomplete_work",
    label: "Incomplete work",
    description: "Esquire left out files, questions or parts the attorney asked for.",
  },
  {
    id: "wrong_answer",
    label: "Wrong answer",
    description: "Esquire stated something incorrect or cited a source that does not support it.",
  },
  {
    id: "word_export",
    label: "Word export",
    description: "Anything about exporting work to a Word document.",
  },
  {
    id: "lost_formatting",
    label: "Lost formatting",
    description: "An exported or delivered document lost headings, styles or layout.",
  },
  {
    id: "download_blocked",
    label: "Download blocked",
    description: "The attorney could not download or open a file Esquire produced.",
  },
  {
    id: "slow",
    label: "Slow",
    description: "Esquire took too long to respond or to finish the work.",
  },
  {
    id: "feature_request",
    label: "Feature request",
    description: "The attorney asks for something Esquire does not do yet.",
  },
  {
    id: "praise",
    label: "Praise",
    description: "The attorney is pleased with the work and says so.",
  },
];
