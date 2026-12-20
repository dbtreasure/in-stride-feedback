/** Shown instead of an In Stride page to anyone who is not staff. */
export function Refused({ acting }: { acting: string | null }) {
  return (
    <div className="notice notice-setup" role="alert">
      <p>
        <strong>In Stride is for triage and product staff.</strong>{" "}
        {acting
          ? `You are acting as the ${acting}, so this page is closed to you.`
          : "You are not acting as a demo persona, so this page is closed to you."}
      </p>
      <p>Choose the triager or the product owner in the top bar to open it.</p>
    </div>
  );
}
