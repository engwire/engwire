import { describe, expect, test } from "bun:test";
import {
  ADVANCED_KEYS,
  ConfigError,
  isRepoPattern,
  matchesRepo,
  parseConfig,
  REVIEW_KEYS,
  REVIEW_SKILL,
  reviewRule,
  starterConfig,
} from "./config.ts";

describe("parseConfig", () => {
  test("reads review rules and applies defaults", () => {
    const config = parseConfig(`
[[review]]
repos = ["acme/*"]
skill = "review-pr"
`);
    expect(config.reviews).toEqual([
      { repos: ["acme/*"], skill: "review-pr", skipDrafts: true },
    ]);
    expect(config.advanced.pollIntervalMs).toBe(60_000);
    expect(config.advanced.worktreeTtlMs).toBe(24 * 3_600_000);
  });

  test("parses durations", () => {
    const config = parseConfig(`
[advanced]
poll_interval = "30s"
worktree_ttl = "2h"
run_timeout = "5m"
`);
    expect(config.advanced.pollIntervalMs).toBe(30_000);
    expect(config.advanced.worktreeTtlMs).toBe(7_200_000);
    expect(config.advanced.runTimeoutMs).toBe(300_000);
  });

  test("a value of the wrong type is refused by name, not as a stack trace", () => {
    // `main` prints a `ConfigError` and exits 1, and rethrows everything else —
    // so a shape that escaped as a `TypeError` would meet somebody's first
    // config as a stack trace. These are the shapes TOML makes easy to write by
    // accident: a duration without its quotes, one repository without its
    // brackets, a table written as a value. Each has to come back naming the
    // key that is wrong, because a config with a dozen settings gives the
    // reader nowhere else to look.
    // Field *and* reason. Naming the key alone would not be enough to hold
    // these: a stray number in `repos` fails the pattern grammar downstream and
    // an array read as a table fails the unknown-key check, so each shape is
    // refused either way — what the guards here actually buy is being told the
    // value is the wrong shape rather than that "0" is not a setting.
    const wrong: [string, string, string][] = [
      [
        "a duration as a number",
        `[advanced]\npoll_interval = 60\n`,
        'advanced.poll_interval: expected a duration string like "45s"',
      ],
      [
        "an executable as a number",
        `[advanced]\ngh_bin = 5\n`,
        "advanced.gh_bin: expected a command name or absolute path",
      ],
      [
        "an executable left empty",
        `[advanced]\ngh_bin = ""\n`,
        "advanced.gh_bin: expected a command name or absolute path",
      ],
      ["advanced as an array", `advanced = [1]\n`, "advanced: expected a table"],
      ["review as a string", `review = "x"\n`, "review: expected one or more [[review]] tables"],
      ["a review entry that is not a table", `review = ["x"]\n`, "review[0]: expected a table"],
      [
        "repos as a bare string",
        `[[review]]\nrepos = "acme/*"\nskill = "s"\n`,
        "review[0].repos: expected an array of strings",
      ],
      [
        "repos holding a non-string",
        `[[review]]\nrepos = ["a/b", 5]\nskill = "s"\n`,
        "review[0].repos: expected an array of strings",
      ],
      [
        "a skill as a number",
        `[[review]]\nrepos = ["a/b"]\nskill = 5\n`,
        "review[0].skill: expected a skill name",
      ],
    ];

    for (const [what, toml, says] of wrong) {
      let thrown: unknown;
      try {
        parseConfig(toml);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, what).toBeInstanceOf(ConfigError);
      expect((thrown as Error).message, what).toContain(says);
    }
  });

  test("rejects a duration it cannot read rather than guessing", () => {
    expect(() => parseConfig(`[advanced]\npoll_interval = "soon"\n`)).toThrow(ConfigError);
  });

  test("rejects durations outside the range a timer or a Date can hold", () => {
    expect(() => parseConfig(`[advanced]\npoll_interval = "0ms"\n`)).toThrow(ConfigError);
    expect(() => parseConfig(`[advanced]\nrun_timeout = "0ms"\n`)).toThrow(ConfigError);
    // Both ends, because both are a way of switching the deadline off: zero
    // aborts every checkout the instant it starts, and a year is no bound at
    // all on the stalled clone this setting exists to cut short.
    expect(() => parseConfig(`[advanced]\ncheckout_timeout = "0ms"\n`)).toThrow(ConfigError);
    expect(() => parseConfig(`[advanced]\ncheckout_timeout = "8760h"\n`)).toThrow(ConfigError);
    // `new Date(Infinity).toISOString()` throws, so an unbounded TTL would take
    // the runner down when it finished a review rather than when it read this.
    expect(() =>
      parseConfig(`[advanced]\nworktree_ttl = "999999999999999999999999h"\n`),
    ).toThrow(ConfigError);
    // Zero retention is meaningful: reclaim the checkout at once.
    expect(parseConfig(`[advanced]\nworktree_ttl = "0ms"\n`).advanced.worktreeTtlMs).toBe(0);
  });

  test("rejects a skill written as a slash command", () => {
    expect(() =>
      parseConfig(`[[review]]\nrepos = ["*"]\nskill = "/review-pr"\n`),
    ).toThrow(/without a leading slash/);
  });

  test("rejects a rule with no repositories", () => {
    expect(() => parseConfig(`[[review]]\nrepos = []\nskill = "x"\n`)).toThrow(ConfigError);
  });

  test("rejects a repository pattern outside the documented grammar", () => {
    // `acme/foo*` looks like it would work and matches nothing.
    for (const pattern of ["acme/foo*", "acme", "acme/a/b", "*/api", ""]) {
      expect(() =>
        parseConfig(`[[review]]\nrepos = [${JSON.stringify(pattern)}]\nskill = "x"\n`),
      ).toThrow(ConfigError);
    }
  });

  test("rejects a boolean written as a string rather than reading it as false", () => {
    expect(() =>
      parseConfig(`[[review]]\nrepos = ["*"]\nskill = "x"\nskip_drafts = "false"\n`),
    ).toThrow(/expected true or false/);
  });

  test("rejects a key nobody reads rather than ignoring the typo", () => {
    // `skip_draft` looks like it works and silently leaves the default in place.
    expect(() =>
      parseConfig(`[[review]]\nrepos = ["*"]\nskill = "x"\nskip_draft = false\n`),
    ).toThrow(/unknown key "skip_draft"/);
    expect(() => parseConfig(`[advanced]\npoll_intervall = "10s"\n`)).toThrow(
      /unknown key "poll_intervall"/,
    );
    expect(() => parseConfig(`[[reviews]]\nrepos = ["*"]\n`)).toThrow(/unknown key "reviews"/);
  });

  test("rejects a skill name that would not survive the slash", () => {
    // `/review pr acme/api#42` invokes `/review` with an argument nobody meant.
    expect(() =>
      parseConfig(`[[review]]\nrepos = ["*"]\nskill = "review pr"\n`),
    ).toThrow(ConfigError);
  });

  test("refuses a relative executable path", () => {
    // A relative path resolves against the working directory, and one of those
    // is a checkout of the pull request being reviewed.
    expect(() => parseConfig(`[advanced]\ngh_bin = "./gh"\n`)).toThrow(/relative path/);
    expect(() => parseConfig(`[advanced]\nclaude_bin = "tools/claude"\n`)).toThrow(
      /relative path/,
    );
    expect(parseConfig(`[advanced]\ngh_bin = "gh"\n`).advanced.ghBin).toBe("gh");
    expect(parseConfig(`[advanced]\ngh_bin = "/usr/bin/gh"\n`).advanced.ghBin).toBe(
      "/usr/bin/gh",
    );
  });

  test("an empty config is valid and reviews nothing", () => {
    expect(parseConfig("").reviews).toEqual([]);
  });

  test("rejects a rule an earlier one has already swallowed", () => {
    // Valid TOML, valid patterns, valid skills — and `review-payments` can
    // never run on the one repository the user singled out.
    expect(() =>
      parseConfig(`
        [[review]]
        repos = ["acme/*"]
        skill = "review-pr"

        [[review]]
        repos = ["acme/payments"]
        skill = "review-payments"
      `),
    ).toThrow(/"acme\/payments" can never match.*"acme\/\*" in review\[0\]/s);
  });

  test("rejects redundant patterns within a rule and shadowed later rules", () => {
    expect(() =>
      parseConfig(`
        [[review]]
        repos = ["acme/api", "acme/api"]
        skill = "review-pr"
      `),
    ).toThrow(/Remove the redundant pattern/);
    expect(() =>
      parseConfig(`
        [[review]]
        repos = ["acme/api"]
        skill = "review-pr"

        [[review]]
        repos = ["ACME/API"]
        skill = "review-other"
      `),
    ).toThrow(/Remove the duplicate pattern or combine the rules/);
    expect(() =>
      parseConfig(`
        [[review]]
        repos = ["*"]
        skill = "review-pr"

        [[review]]
        repos = ["other/thing"]
        skill = "review-other"
      `),
    ).toThrow(/"\*" in review\[0\].*list the more specific rule first/s);
  });

  test("accepts the documented ordering, specific rule first", () => {
    const config = parseConfig(`
      [[review]]
      repos = ["acme/payments"]
      skill = "review-payments"

      [[review]]
      repos = ["acme/*"]
      skill = "review-pr"

      [[review]]
      repos = ["other/*"]
      skill = "review-pr"
    `);
    expect(config.reviews.map((r) => r.skill)).toEqual([
      "review-payments",
      "review-pr",
      "review-pr",
    ]);
  });
});

describe("matchesRepo", () => {
  test.each([
    ["*", "acme/api", true],
    ["acme/*", "acme/api", true],
    ["acme/*", "acme/api/extra", false],
    ["acme/*", "other/api", false],
    ["acme/api", "acme/api", true],
    ["acme/api", "acme/apix", false],
    ["ACME/API", "acme/api", true],
  ])("%s vs %s", (pattern, repo, expected) => {
    expect(matchesRepo(pattern, repo)).toBe(expected);
  });
});

describe("isRepoPattern", () => {
  test("accepts the whole grammar and nothing beside it", () => {
    for (const value of ["*", "acme/*", "acme/api", "a.b-c_d/e.f-g_h"]) {
      expect(isRepoPattern(value)).toBe(true);
    }
    // The near-misses: a partial wildcard, a missing half, a host, a space.
    for (const value of ["acme/foo*", "acme", "acme/", "/api", "*/api", "github.com/acme/api", "acme /api", ""]) {
      expect(isRepoPattern(value)).toBe(false);
    }
  });

  test("is the rule the parser applies, not a second opinion beside it", () => {
    // CLI validation and config parsing share the pattern grammar. Setup also
    // parses the rendered rule before writing, catching redundant patterns.
    expect(() => parseConfig(reviewRule(["acme/foo*"]))).toThrow(ConfigError);
    expect(parseConfig(reviewRule(["acme/*"])).reviews).toHaveLength(1);
  });
});

describe("reviewRule", () => {
  test("renders a rule the parser reads back, naming the one reviewer it installs", () => {
    // The renderer behind both places patterns somebody typed are shown: the
    // config `setup --repo` writes, and the block it prints over a config it
    // will not edit. A second literal in either would be free to drift.
    const rendered = reviewRule(["acme/*", "other/api"]);

    expect(rendered).toBe(
      `[[review]]\nrepos = ["acme/*", "other/api"]\nskill = "${REVIEW_SKILL}"\n`,
    );
    expect(parseConfig(rendered).reviews).toEqual([
      { repos: ["acme/*", "other/api"], skill: REVIEW_SKILL, skipDrafts: true },
    ]);
  });
});

describe("starterConfig", () => {
  const starter = starterConfig({ ghBin: "/opt/homebrew/bin/gh", claudeBin: "/usr/local/bin/claude" });

  test("without patterns the rule stays commented out, for the reader to edit", () => {
    // The whole region `repos` decides, pinned: bare `setup` still writes a
    // config that authorizes nothing, and taking a parameter made silent drift
    // in the no-argument case cheap. Pinned as this region rather than as the
    // whole file, so deliberate edits to the prose around it stay free.
    const rule = starter.slice(starter.indexOf("# [[review]]"), starter.indexOf("\n[advanced]"));

    expect(rule).toBe(`# [[review]]
# repos = ["your-org/*"]
# skill = "${REVIEW_SKILL}"
#
# A review request on a draft waits until the pull request is marked ready,
# without you having to ask again. Set this to false to review drafts too.
# skip_drafts = true
#
# GitHub will not let you request your own review, so a repository you work in
# alone never asks. Name a label here, and adding it to a pull request you
# opened asks for one. To ask again, remove the label and add it back.
# self_review_label = "self-review"
`);
    expect(parseConfig(starter).reviews).toEqual([]);
  });

  test("with patterns it writes the rule instead, and only the rule changes", () => {
    const written = starterConfig({
      ghBin: "/opt/homebrew/bin/gh",
      claudeBin: "/usr/local/bin/claude",
      repos: ["acme/*"],
    });

    expect(parseConfig(written).reviews).toEqual([
      { repos: ["acme/*"], skill: REVIEW_SKILL, skipDrafts: true },
    ]);
    // No commented rule left behind for a reader to uncomment into a second,
    // shadowed one — and the `[advanced]` half is the same file either way.
    expect(written).not.toContain("your-org/*");
    expect(written.slice(written.indexOf("[advanced]"))).toBe(
      starter.slice(starter.indexOf("[advanced]")),
    );
    expect(parseConfig(written).advanced).toEqual(parseConfig(starter).advanced);
  });

  test("is a file this parser accepts", () => {
    const config = parseConfig(starter);

    expect(config.reviews).toEqual([]);
    expect(config.advanced.ghBin).toBe("/opt/homebrew/bin/gh");
    expect(config.advanced.claudeBin).toBe("/usr/local/bin/claude");
  });

  test("quotes a path the way TOML reads it, not the way JSON writes it", () => {
    // U+007F is legal in a path; JSON leaves it literal while TOML requires an
    // escape, so JSON quoting can produce a starter the parser refuses.
    const awkward = '/opt/ho\x7fme/a"b\\c/gh';

    const config = parseConfig(starterConfig({ ghBin: awkward, claudeBin: "/usr/bin/claude" }));

    expect(config.advanced.ghBin).toBe(awkward);
  });

  test("the settings it shows and the settings the parser takes are one set", () => {
    // Uncomment every example assignment, including future legal bare keys,
    // then parse it. Sections are document structure rather than settings.
    const uncommented = starter.replace(/^# (\[\[review\]\]|[A-Za-z0-9_-]+ = )/gm, "$1");

    for (const key of [...REVIEW_KEYS, ...ADVANCED_KEYS]) {
      expect(uncommented).toMatch(new RegExp(`^${key} = `, "m"));
    }

    const config = parseConfig(uncommented);

    expect(config.reviews).toEqual([
      {
        repos: ["your-org/*"],
        skill: "engwire-review",
        skipDrafts: true,
        selfReviewLabel: "self-review",
      },
    ]);
    // The sample names the reviewer the pointer above it leads to. Uncommenting
    // it literally is what a first-time reader does, so a name nothing ships
    // sends them straight to a `doctor` complaining about a missing skill.
    expect(starter).toContain("https://github.com/engwire/skills");
    // Every shown value is also the default applied when its line is absent.
    expect(config.advanced).toEqual(parseConfig(starter).advanced);
    const silent = uncommented.replace(/^skip_drafts = .*$/m, "");
    expect(parseConfig(silent).reviews).toEqual(config.reviews);
    // The one shown value that is not a default: without its line a rule
    // reviews nothing the reader opened themselves.
    const requestsOnly = uncommented.replace(/^self_review_label = .*$/m, "");
    expect(parseConfig(requestsOnly).reviews).toEqual([
      { repos: ["your-org/*"], skill: "engwire-review", skipDrafts: true },
    ]);
  });
});

describe("self_review_label", () => {
  const rule = (line: string) => `[[review]]\nrepos = ["me/notes"]\nskill = "review-pr"\n${line}\n`;

  test("names the label that asks for a self review", () => {
    expect(parseConfig(rule('self_review_label = "self-review"')).reviews).toEqual([
      { repos: ["me/notes"], skill: "review-pr", skipDrafts: true, selfReviewLabel: "self-review" },
    ]);
  });

  test("is off for a rule that does not name one", () => {
    expect(parseConfig(rule("")).reviews).toEqual([
      { repos: ["me/notes"], skill: "review-pr", skipDrafts: true },
    ]);
  });

  test("refuses what is not one label name", () => {
    // A comma is where `gh search prs --label` would split one name into two.
    for (const value of ['"needs review"', '"a,b"', '""', '"-x"', "true", `"${"x".repeat(51)}"`]) {
      expect(() => parseConfig(rule(`self_review_label = ${value}`))).toThrow(
        /review\[0\]\.self_review_label/,
      );
    }
    expect(parseConfig(rule(`self_review_label = "${"x".repeat(50)}"`)).reviews).toHaveLength(1);
  });
});
