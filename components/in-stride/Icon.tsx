const paths = {
  inbox: "M3 13 6 4h12l3 9v6H3z M3 13h5l2 3h4l2-3h5",
  board: "M3 4h18v16H3z M9 4v16 M15 4v16",
  archive: "M3 4h18v4H3z M5 8v12h14V8 M10 12h4",
  alert: "M12 3 2 20h20z M12 9v4 M12 16v.3",
  group: "M12 3 2 8l10 5 10-5z M2 12l10 5 10-5 M2 16l10 5 10-5",
  link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  mail: "M3 5h18v14H3z M3 6l9 7 9-7",
  right: "m9 6 6 6-6 6",
  up: "m5 15 7-7 7 7",
  search: "M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  filter: "M3 6h18 M6 12h12 M9 18h6",
  menu: "M3 6h18 M3 12h18 M3 18h18",
  back: "M20 12H4m6-6-6 6 6 6",
} as const;
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
