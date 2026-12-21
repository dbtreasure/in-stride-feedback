/** The small brand marks on the context actions, as the approved walkthrough draws them. */
export type Brand = "PostHog" | "Logfire" | "HubSpot";

export function BrandMark({ brand }: { brand: Brand }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {brand === "PostHog" && (
        <>
          <path fill="#f5af34" d="M1 18V4l14 14Z" />
          <path fill="#ed5b32" d="M7 18V4l14 14Z" />
          <path fill="#4885dd" d="M13 18V4l10 10v4Z" />
          <circle cx="19" cy="14" r="1.4" fill="currentColor" />
        </>
      )}
      {brand === "Logfire" && (
        <>
          <path d="M12 1C12 8 3 10 5 17S20 25 20 14C20 10 17 7 16 6L15 12Z" fill="#e65642" />
          <path fill="#ffbe57" d="M12 12q-8 10 0 10t0-10" />
        </>
      )}
      {brand === "HubSpot" && (
        <>
          <g fill="none" stroke="#f57943" strokeWidth="2.6">
            <circle cx="15" cy="13" r="5" />
            <path d="m11 10-7-6m11 4V3m-4 14-5 5" />
          </g>
          <g fill="#f57943">
            <circle cx="4" cy="4" r="2.5" />
            <circle cx="15" cy="3" r="2.5" />
          </g>
        </>
      )}
    </svg>
  );
}
