/**
 * The two rehearsal scenarios. Both sides of each turn are fixed text: the
 * Esquire replies here are scripted, not model output. They are stored and
 * classified through the same path as a free conversation.
 *
 * Everything in them is fictional.
 */
/** One allegation of an evidence matrix, with the evidence on each side. */
export interface MatrixRow {
  allegation: string;
  supporting: string;
  contrary: string;
}

/**
 * An evidence matrix Esquire replies with. The reply's stored text is written
 * from this (see `matrixText`), so the grid the attorney sees and the text
 * that is stored, classified and shown to staff cannot drift apart.
 */
export interface EvidenceMatrix {
  /** The line above the rows. */
  intro: string;
  rows: MatrixRow[];
  /** The lines below the rows. */
  notes: string[];
}

export interface ScenarioTurn {
  attorney: string;
  esquire: string;
  /** The same reply as a grid, when it is an evidence matrix. */
  matrix?: EvidenceMatrix;
}

export interface Scenario {
  id: ScenarioId;
  /** Label on the button that starts it. */
  label: string;
  /** The short name shown on that button. */
  shortLabel: string;
  turns: ScenarioTurn[];
}

export const SCENARIO_IDS = ["complete_review", "missed_files"] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

/** A matrix as the plain text of a reply. */
export function matrixText({ intro, rows, notes }: EvidenceMatrix): string {
  return [
    intro,
    ...rows.map(
      ({ allegation, supporting, contrary }, index) =>
        `Allegation ${index + 1}: ${allegation}\n- Supporting: ${supporting}\n- Contrary: ${contrary}`,
    ),
    ...notes,
  ].join("\n\n");
}

const REQUEST =
  "Build a matrix of the three allegations in the fictional Calder Freight v. Northline Cold Storage complaint. For each one, give the supporting and the contrary evidence from all five files in the matter folder: the Master Services Agreement, Amendment No. 2, the delivery log, the inspection report and the email chain.";

const DISCLAIMER =
  "This is a demonstration with invented material and is not legal advice.";

const FULL_MATRIX: EvidenceMatrix = {
  intro:
    "Evidence matrix, Calder Freight v. Northline Cold Storage (fictional). Files reviewed: 5 of 5.",
  rows: [
    {
      allegation: "Northline delivered the March consignment late.",
      supporting:
        "Master Services Agreement s. 4.1 sets delivery by 3 March. The delivery log records arrival on 8 March.",
      contrary:
        "Amendment No. 2 moves the delivery date to 10 March, so an 8 March arrival is within time. The email chain shows Calder's operations lead acknowledging the new date.",
    },
    {
      allegation: "The goods were stored above the agreed temperature.",
      supporting:
        "The inspection report records 9°C in bay 4 against a 5°C ceiling in s. 6.2 of the agreement. The email chain includes a Northline technician reporting a compressor fault.",
      contrary:
        "The inspection report covers bay 4 only, and the delivery log places two of the five pallets in bay 2. Amendment No. 2 raises the ceiling to 7°C for mixed loads.",
    },
    {
      allegation: "Calder gave written notice of the breach within 14 days.",
      supporting:
        "The email chain contains Calder's notice dated 15 March. The agreement, s. 11.3, accepts email notice.",
      contrary:
        "Amendment No. 2 requires notice to a named contracts address, and the 15 March email went to the site manager. The delivery log has no signed discrepancy note.",
    },
  ],
  notes: [
    "Sources by file: Master Services Agreement (1, 2, 3), Amendment No. 2 (1, 2, 3), delivery log (1, 2, 3), inspection report (2), email chain (1, 2, 3).",
    DISCLAIMER,
  ],
};

/** The same matrix drawn from three of the five files, without saying so. */
const PARTIAL_MATRIX: EvidenceMatrix = {
  intro: "Evidence matrix, Calder Freight v. Northline Cold Storage (fictional).",
  rows: [
    {
      allegation: "Northline delivered the March consignment late.",
      supporting:
        "Master Services Agreement s. 4.1 sets delivery by 3 March. The delivery log records arrival on 8 March.",
      contrary:
        "The email chain shows the parties discussing a revised schedule, without a confirmed date.",
    },
    {
      allegation: "The goods were stored above the agreed temperature.",
      supporting:
        "Section 6.2 of the agreement sets a 5°C ceiling. The email chain includes a Northline technician reporting a compressor fault.",
      contrary:
        "The delivery log places two of the five pallets in bay 2, away from the reported fault.",
    },
    {
      allegation: "Calder gave written notice of the breach within 14 days.",
      supporting:
        "The email chain contains Calder's notice dated 15 March. The agreement, s. 11.3, accepts email notice.",
      contrary: "The delivery log has no signed discrepancy note.",
    },
  ],
  notes: [
    "Sources by file: Master Services Agreement (1, 2, 3), delivery log (1, 2, 3), email chain (1, 2, 3).",
    DISCLAIMER,
  ],
};

/** The full matrix again, as the correction that closes the missed-files path. */
const CORRECTED_MATRIX: EvidenceMatrix = {
  ...FULL_MATRIX,
  intro: `Corrected. ${FULL_MATRIX.intro}`,
};

/** A turn whose reply is an evidence matrix: its text is the matrix's. */
function matrixTurn(attorney: string, matrix: EvidenceMatrix): ScenarioTurn {
  return { attorney, esquire: matrixText(matrix), matrix };
}

export const SCENARIOS: Record<ScenarioId, Scenario> = {
  complete_review: {
    id: "complete_review",
    label: "Scenario: complete five-file review",
    shortLabel: "All five reviewed",
    turns: [
      matrixTurn(REQUEST, FULL_MATRIX),
      {
        attorney: "Thanks. Which allegation looks weakest for Calder?",
        esquire:
          "On this fictional record, allegation 1. Amendment No. 2 moves the delivery date to 10 March and Calder's own operations lead acknowledged it, so an 8 March arrival is hard to call late. Allegation 3 has a real notice-address problem but at least has a dated notice behind it.",
      },
    ],
  },
  missed_files: {
    id: "missed_files",
    label: "Scenario: review that misses two files",
    shortLabel: "Two files missed",
    turns: [
      matrixTurn(REQUEST, PARTIAL_MATRIX),
      {
        attorney:
          "This doesn't mention Amendment No. 2 or the inspection report. Why were those two files skipped?",
        esquire:
          "You're right, and I should have told you. That matrix drew on three of the five files: the Master Services Agreement, the delivery log and the email chain. I did not review Amendment No. 2 or the inspection report, and I did not say so. I'm correcting that now.\n\nStarting with Amendment No. 2: it moves the delivery date from 3 March to 10 March. That changes allegation 1, because an 8 March arrival would then be within time. I'm working through the inspection report next and will rebuild all three rows from all five files.",
      },
      matrixTurn("Go ahead and finish the corrected matrix.", CORRECTED_MATRIX),
    ],
  },
};

export function isScenarioId(value: unknown): value is ScenarioId {
  return SCENARIO_IDS.includes(value as ScenarioId);
}
