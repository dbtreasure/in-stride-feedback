import { afterEach, describe, expect, it } from "vitest";
import { fakeTagger, fakeTaggerControl } from "./fake-tagger";
import { buildTaggerInput } from "./openai-tagger";
import type { TaggerInput } from "./tagger";

const input: TaggerInput = {
  source: "prompt",
  emailSubject: null,
  rating: "not_good",
  comment: "Two files were skipped.",
  commentAuthorship: "edited",
  trigger: { outcome: "correction_begun", reason: "Esquire acknowledged the omission." },
  excerpt: [
    { role: "user", content: "Why were two files skipped?" },
    { role: "assistant", content: "I'm correcting that now." },
  ],
  tags: [
    { id: "incomplete_work", label: "Incomplete work", description: "Esquire left out parts." },
    { id: "praise", label: "Praise", description: "The attorney is pleased." },
  ],
};

describe("what the tagging model is shown", () => {
  it("lists the tags by id, the report's evidence with the comment's authorship, and the excerpt", () => {
    expect(buildTaggerInput(input)).toBe(
      [
        "TAG LIST",
        "- id: incomplete_work | Incomplete work: Esquire left out parts.",
        "- id: praise | Praise: The attorney is pleased.",
        "",
        "REPORT",
        "source: prompt",
        "rating: not_good",
        "comment: Two files were skipped.",
        "(wording: suggested by Esquire, edited by the attorney)",
        "",
        "WHY ESQUIRE ASKED (a model's note)",
        "correction_begun: Esquire acknowledged the omission.",
        "",
        "CONVERSATION EXCERPT (oldest first)",
        "[1] ATTORNEY:",
        "Why were two files skipped?",
        "",
        "[2] ESQUIRE:",
        "I'm correcting that now.",
      ].join("\n"),
    );
  });

  it("says plainly what a bare, unprompted rating lacks", () => {
    const bare = buildTaggerInput({
      ...input,
      source: "email",
      rating: null,
      comment: null,
      commentAuthorship: null,
      trigger: null,
      excerpt: [],
    });
    expect(bare).toContain("rating: (none)\ncomment: (none)");
    expect(bare).toContain("(Esquire did not ask; the attorney sent this unprompted)");
    expect(bare).toContain("CONVERSATION EXCERPT (oldest first)\n(none)");
  });
});

describe("the fake tagging model", () => {
  afterEach(() => fakeTaggerControl.reset());

  it("proposes nothing until scripted", async () => {
    expect(await fakeTagger.proposeTags(input)).toEqual({ tags: [] });
  });

  it("answers its script in order, then its fallback", async () => {
    fakeTaggerControl.setScript(
      [{ tags: [{ tagId: "praise", reason: "She said so." }] }, { fail: true }],
      { tags: [{ tagId: "slow" }] },
    );
    expect(await fakeTagger.proposeTags(input)).toEqual({
      tags: [{ tagId: "praise", reason: "She said so." }],
    });
    await expect(fakeTagger.proposeTags(input)).rejects.toThrow("Fake tagger: scripted failure.");
    expect(await fakeTagger.proposeTags(input)).toEqual({
      tags: [{ tagId: "slow", reason: "Fake tagger: scripted slow." }],
    });
    expect(await fakeTagger.proposeTags(input)).toEqual({
      tags: [{ tagId: "slow", reason: "Fake tagger: scripted slow." }],
    });
  });

  it("holds an answer until released", async () => {
    fakeTaggerControl.setScript([{ hold: true, tags: [{ tagId: "praise" }] }]);
    let answered = false;
    const pending = fakeTagger.proposeTags(input).then((result) => {
      answered = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    expect(fakeTaggerControl.holding()).toBe(1);

    expect(fakeTaggerControl.release()).toBe(1);
    expect((await pending).tags.map((tag) => tag.tagId)).toEqual(["praise"]);
    expect(fakeTaggerControl.holding()).toBe(0);
  });
});
