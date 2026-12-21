import type { EvidenceMatrix as Matrix } from "@/lib/scenarios/transcripts";

/**
 * A scripted evidence matrix as a compact table. Every word in it comes from
 * the scenario's own definition, which is also what the reply's stored text
 * is written from.
 */
export function EvidenceMatrix({ matrix }: { matrix: Matrix }) {
  return (
    <>
      <p>{matrix.intro}</p>
      <table className="matrix">
        <caption className="visually-hidden">Evidence matrix</caption>
        <thead>
          <tr>
            <th scope="col">Allegation</th>
            <th scope="col">Supporting</th>
            <th scope="col">Contrary</th>
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map((row, index) => (
            <tr key={row.allegation}>
              <th scope="row">
                <span className="visually-hidden">Allegation </span>
                {index + 1}. {row.allegation}
              </th>
              <td>{row.supporting}</td>
              <td>{row.contrary}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {matrix.notes.map((note) => (
        <p key={note} className="matrix-note">
          {note}
        </p>
      ))}
    </>
  );
}
