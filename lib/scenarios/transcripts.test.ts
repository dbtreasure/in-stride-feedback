import { describe, expect, it } from "vitest";
import { SCENARIOS, matrixText } from "./transcripts";

const turns = Object.values(SCENARIOS).flatMap((scenario) =>
  scenario.turns.map((turn, step) => ({ name: `${scenario.id} turn ${step + 1}`, turn })),
);
const matrixTurns = turns.filter(({ turn }) => turn.matrix);

describe("scenario evidence matrices", () => {
  it("covers the first reply of each path and the correction", () => {
    expect(matrixTurns.map(({ name }) => name)).toEqual([
      "complete_review turn 1",
      "missed_files turn 1",
      "missed_files turn 3",
    ]);
  });

  it.each(matrixTurns)("$name: the stored text is written from the grid", ({ turn }) => {
    expect(turn.matrix && matrixText(turn.matrix)).toBe(turn.esquire);
  });

  it.each(matrixTurns)("$name: every cell of the grid is in the stored text", ({ turn }) => {
    const matrix = turn.matrix;
    if (!matrix) throw new Error("Expected a matrix.");
    expect(matrix.rows).toHaveLength(3);
    const cells = [
      matrix.intro,
      ...matrix.rows.flatMap((row) => [row.allegation, row.supporting, row.contrary]),
      ...matrix.notes,
    ];
    for (const cell of cells) {
      expect(cell.trim()).not.toBe("");
      expect(turn.esquire).toContain(cell);
    }
  });

  it("the first missed-files matrix says nothing of the two files it skipped", () => {
    const [first, , corrected] = SCENARIOS.missed_files.turns;
    expect(first?.esquire).not.toMatch(/Amendment No\. 2|inspection report/i);
    expect(first?.esquire).not.toContain("Files reviewed");
    expect(corrected?.esquire).toContain("Amendment No. 2");
    expect(corrected?.esquire).toContain("inspection report");
    expect(corrected?.esquire).toContain("Files reviewed: 5 of 5");
  });
});
