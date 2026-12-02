/**
 * @file Reading `config.toml`.
 *
 * The file describes outcomes — which repositories get reviewed, by which
 * skill — and nothing about how the runner achieves them. The poll interval,
 * worktree retention, review timeout and checkout deadline have defaults
 * good enough that nobody should have to pick them; they live under `[advanced]`
 * for the case where a default is wrong on one machine, not as part of the
 * product's surface.
 *
 * Validation is hand-written and so is the TOML shape check. A single-binary
 * OSS tool with zero runtime dependencies is worth more than the few lines a
 * schema library would save.
 */

import { isAbsolute } from "node:path";
import { paths } from "./paths.ts";

/** One rule: when these repositories request my review, run this skill. */
export type ReviewAutomation = {
  /** `owner/name`, `owner/*`, or `*`. */
  repos: string[];
  /** Claude Code skill invoked as `/<skill> owner/name#42`. */
  skill: string;
  skipDrafts: boolean;
  /**
   * A label that asks for a review of a pull request the reviewer opened, in
   * the repositories this rule names. Absent, the rule answers review requests
   * only, which is what every rule did before the key existed.
   */
  selfReviewLabel?: string;
};

export type Config = {
  reviews: ReviewAutomation[];
  advanced: {
    pollIntervalMs: number;
    /** How long a terminal run's worktree stays on disk for inspection. */
    worktreeTtlMs: number;
    /** How long one review may take before Engwire terminates Claude. */
    runTimeoutMs: number;
    /**
     * One deadline for all checkout preparation's cancellable git work.
     * Local removal may start or finish after expiry; worktree pruning has its
     * own deadline, and stopped git processes get an additional kill grace.
     * This is not an absolute wall-clock maximum.
     */
    checkoutTimeoutMs: number;
    /**
     * Absolute paths matter here: launchd hands a service a minimal PATH, so a
     * `gh` in Homebrew and a `claude` in `~/.local/bin` are both invisible
     * unless named outright. `engwire setup` resolves them.
     */
    ghBin: string;
    claudeBin: string;
  };
};

export class ConfigError extends Error {}

/** The reviewer a generated rule names: the wedge has one. A hand-written rule may name any skill. */
export const REVIEW_SKILL = "engwire-review";

const PREAMBLE = `# Engwire — automatic local review of pull requests that request your review.
#
# Every rule below answers one question: when a repository asks for my review,
# which Claude Code skill should look at it?
#
# The skill is yours. Engwire ships none and writes none: \`skill\` names one
# installed in your Claude user skills, and what a review *is* — what it reads,
# what it says, whether it posts — is entirely that skill's business. There is
# one to start from at https://github.com/engwire/skills, and a reviewer you
# wrote yourself goes in the same place under a name of your own.
`;

/** How a draft is handled, offered as the edit that changes it. */
const DRAFTS = `#
# A review request on a draft waits until the pull request is marked ready,
# without you having to ask again. Set this to false to review drafts too.
# skip_drafts = true
`;

/**
 * Self review, offered as the edit that turns it on. The sample value is not a
 * default: a rule without the line reviews nothing of the reader's own.
 */
const SELF_REVIEW = `#
# GitHub will not let you request your own review, so a repository you work in
# alone never asks. Name a label here, and adding it to a pull request you
# opened asks for one. To ask again, remove the label and add it back.
# self_review_label = "self-review"
`;

/** The rule a reader edits when they named no repository themselves. */
const EXAMPLE = `#
# Nothing is reviewed until you uncomment a rule and name the repositories you
# want reviewed. Engwire starts an agent on a contributor's code, so which
# repositories that happens for is a decision worth making yourself.

# [[review]]
# repos = ["your-org/*"]
# skill = "${REVIEW_SKILL}"
${DRAFTS}${SELF_REVIEW}`;

/**
 * One `[[review]]` rule, for the two places that render patterns somebody typed
 * — the config `setup --repo` writes, and the block it prints to paste into a
 * config it will not edit. Serialized rather than interpolated, for the reason
 * `setting` gives.
 */
export function reviewRule(repos: string[]): string {
  return `[[review]]\n${Bun.TOML.stringify({ repos, skill: REVIEW_SKILL })}`;
}

/**
 * The tuning defaults, written as the durations a config file would spell them.
 *
 * The parser and starter file share these strings so the documented values
 * cannot drift from the defaults in force.
 */
const DEFAULTS = {
  poll_interval: "60s",
  worktree_ttl: "24h",
  run_timeout: "20m",
  checkout_timeout: "10m",
} as const;

/**
 * One `key = value` line, quoted by TOML's own serializer.
 *
 * JSON leaves U+007F literal while TOML requires it escaped. Because paths may
 * contain that character, JSON quoting can create a starter TOML cannot parse.
 */
function setting(key: string, value: string): string {
  return Bun.TOML.stringify({ [key]: value })!.trimEnd();
}

/**
 * The config starter lives beside the parser that defines what it may contain.
 *
 * `repos` is what `setup --repo` was given: a rule already in force. Without it
 * the file carries the same rule commented out, because naming a repository is
 * the decision that lets an agent run on somebody's branch.
 */
export function starterConfig(options: {
  ghBin: string;
  claudeBin: string;
  repos?: string[];
}): string {
  const repos = options.repos ?? [];
  const review =
    repos.length === 0
      ? EXAMPLE
      : `#
# One rule, from \`engwire setup --repo\`. The first matching rule wins, so a
# narrower rule for the same repositories belongs above this one.

${reviewRule(repos)}${DRAFTS}${SELF_REVIEW}`;
  return `${PREAMBLE}${review}
[advanced]
# Absolute paths: a background service does not naturally inherit your shell
# environment, and which binary reviews your code should not depend on what
# happens to be on a PATH.
${setting("gh_bin", options.ghBin)}
${setting("claude_bin", options.claudeBin)}

# The rest have defaults you should not have to think about. They are here so
# that the machine where one of them is wrong has something to edit. Durations
# are a number and a unit: "500ms", "45s", "20m", "24h".

# How often GitHub is asked which pull requests want your review.
# ${setting("poll_interval", DEFAULTS.poll_interval)}

# How long a finished review's checkout is kept, so you can see what Claude saw.
# ${setting("worktree_ttl", DEFAULTS.worktree_ttl)}

# How long one review may run before Engwire stops it and everything it started.
# ${setting("run_timeout", DEFAULTS.run_timeout)}

# The deadline for the checkout's cancellable git work. Local cleanup may run
# beyond it, and pruning a worktree has a deadline of its own. The first clone
# of a large repository is the slow case; raise it on a slow link rather than
# lowering it.
# ${setting("checkout_timeout", DEFAULTS.checkout_timeout)}
`;
}

/**
 * Every key a `[[review]]` rule accepts, and every key `[advanced]` accepts.
 *
 * The starter-file test uses these lists so accepted settings remain documented.
 */
export const REVIEW_KEYS = ["repos", "skill", "skip_drafts", "self_review_label"] as const;

export const ADVANCED_KEYS = [
  "poll_interval",
  "worktree_ttl",
  "run_timeout",
  "checkout_timeout",
  "gh_bin",
  "claude_bin",
] as const;

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
const DAY = 24 * 3_600_000;

function duration(
  value: unknown,
  field: string,
  options: { min: number; max: number },
): number {
  if (typeof value !== "string") {
    throw new ConfigError(`${field}: expected a duration string like "45s"`);
  }
  const match = /^(\d+)(ms|s|m|h)$/.exec(value.trim());
  const unit = match ? UNITS[match[2] as string] : undefined;
  if (!match || unit === undefined) {
    throw new ConfigError(
      `${field}: expected a duration like "45s", "20m" or "24h", got ${JSON.stringify(value)}`,
    );
  }
  const ms = Number(match[1]) * unit;
  // Bounded at both ends. A zero poll interval is a busy loop against GitHub
  // and a zero review timeout kills every review on the spot; at the other end
  // a big enough number stops being a number a timer or a Date can hold, and
  // `new Date(Infinity).toISOString()` throws rather than misbehaving visibly.
  if (!Number.isSafeInteger(ms) || ms < options.min || ms > options.max) {
    throw new ConfigError(
      `${field}: must be between ${options.min}ms and ${options.max}ms, got ${value}`,
    );
  }
  return ms;
}

/**
 * An executable setting is either a bare command name or an absolute path.
 *
 * Never a relative path. `gh_bin = "./tools/gh"` would be resolved against
 * whatever directory the process happened to be in — and one of those is a
 * checkout of a pull request, so the setting would name a contributor's file.
 */
function executable(value: unknown, field: string, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.length === 0) {
    throw new ConfigError(`${field}: expected a command name or absolute path`);
  }
  if (value.includes("/") && !isAbsolute(value)) {
    throw new ConfigError(
      `${field}: ${JSON.stringify(value)} is a relative path; use a command name or an absolute path`,
    );
  }
  return value;
}

function boolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new ConfigError(`${field}: expected true or false, got ${JSON.stringify(value)}`);
  }
  return value;
}

function table(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError(`${field}: expected a table`);
  }
  return value as Record<string, unknown>;
}

/**
 * Refuse keys nobody reads.
 *
 * `skip_draft = false` and `poll_intervall = "10s"` both look like they work
 * and both do nothing. A config file is read once, in the dark, by a background
 * process; a typo in it should be an error at the point of the typo.
 */
function onlyKeys(t: Record<string, unknown>, allowed: readonly string[], field: string): void {
  const unknown = Object.keys(t).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new ConfigError(
      `${field}: unknown key${unknown.length > 1 ? "s" : ""} ${unknown
        .map((key) => JSON.stringify(key))
        .join(", ")}. Expected one of: ${allowed.join(", ")}`,
    );
  }
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new ConfigError(`${field}: expected an array of strings`);
  }
  if (value.length === 0) throw new ConfigError(`${field}: must not be empty`);
  return value as string[];
}

export function parseConfig(source: string): Config {
  let raw: Record<string, unknown>;
  try {
    raw = table(Bun.TOML.parse(source), "config");
  } catch (error) {
    throw new ConfigError(
      `config.toml is not valid TOML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  onlyKeys(raw, ["review", "advanced"], "config");

  const reviewEntries = raw.review === undefined ? [] : raw.review;
  if (!Array.isArray(reviewEntries)) {
    throw new ConfigError("review: expected one or more [[review]] tables");
  }

  const reviews = reviewEntries.map((entry, index): ReviewAutomation => {
    const t = table(entry, `review[${index}]`);
    onlyKeys(t, REVIEW_KEYS, `review[${index}]`);
    if (typeof t.skill !== "string" || t.skill.length === 0) {
      throw new ConfigError(`review[${index}].skill: expected a skill name`);
    }
    if (t.skill.startsWith("/")) {
      // The config names a skill; Engwire writes the slash. Accepting both
      // would mean two spellings of one value in every user's file.
      throw new ConfigError(
        `review[${index}].skill: write the skill name without a leading slash`,
      );
    }
    if (!isSkillName(t.skill)) {
      // `review pr` would be sent as `/review pr acme/api#42`, which invokes
      // `/review` with an argument nobody meant.
      throw new ConfigError(
        `review[${index}].skill: ${JSON.stringify(t.skill)} is not a skill name`,
      );
    }
    const repos = stringList(t.repos, `review[${index}].repos`);
    for (const pattern of repos) {
      if (!isRepoPattern(pattern)) {
        throw new ConfigError(
          `review[${index}].repos: ${JSON.stringify(pattern)} is not "owner/name", "owner/*" or "*"`,
        );
      }
    }
    const label = t.self_review_label;
    if (label !== undefined && (typeof label !== "string" || !isLabelName(label))) {
      throw new ConfigError(
        `review[${index}].self_review_label: expected a label name of letters, digits, ".", "_" ` +
          `and "-", at most ${LABEL_LIMIT} characters, got ${JSON.stringify(label)}`,
      );
    }
    return {
      repos,
      skill: t.skill,
      skipDrafts: boolean(t.skip_drafts, `review[${index}].skip_drafts`, true),
      // Left out rather than set to nothing, so a rule without the key is the
      // same value it always was.
      ...(label === undefined ? {} : { selfReviewLabel: label }),
    };
  });

  // First matching rule wins, so a later rule hidden by an earlier pattern
  // would silently use the earlier rule's skill. Covered patterns within one
  // rule are harmless but redundant; reject both cases instead of preserving
  // two spellings of the same configuration.
  const seen: { pattern: string; rule: number }[] = [];
  reviews.forEach((rule, index) => {
    for (const pattern of rule.repos) {
      const shadow = seen.find((earlier) => covers(earlier.pattern, pattern));
      if (shadow) {
        const duplicate = shadow.pattern.toLowerCase() === pattern.toLowerCase();
        const guidance =
          shadow.rule === index
            ? "Remove the redundant pattern."
            : duplicate
              ? "Remove the duplicate pattern or combine the rules."
              : "The first matching rule wins, so list the more specific rule first.";
        throw new ConfigError(
          `review[${index}].repos: ${JSON.stringify(pattern)} can never match, because ` +
            `${JSON.stringify(shadow.pattern)} in review[${shadow.rule}] already covers it. ` +
            guidance,
        );
      }
      seen.push({ pattern, rule: index });
    }
  });

  const advanced = raw.advanced === undefined ? {} : table(raw.advanced, "advanced");
  onlyKeys(advanced, ADVANCED_KEYS, "advanced");

  return {
    reviews,
    advanced: {
      pollIntervalMs: duration(
        advanced.poll_interval ?? DEFAULTS.poll_interval,
        "advanced.poll_interval",
        { min: 5_000, max: DAY },
      ),
      // Zero is allowed: reclaiming the checkout immediately is a choice.
      worktreeTtlMs: duration(
        advanced.worktree_ttl ?? DEFAULTS.worktree_ttl,
        "advanced.worktree_ttl",
        { min: 0, max: 365 * DAY },
      ),
      runTimeoutMs: duration(advanced.run_timeout ?? DEFAULTS.run_timeout, "advanced.run_timeout", {
        min: 1_000,
        max: DAY,
      }),
      checkoutTimeoutMs: duration(
        advanced.checkout_timeout ?? DEFAULTS.checkout_timeout,
        "advanced.checkout_timeout",
        { min: 1_000, max: DAY },
      ),
      ghBin: executable(advanced.gh_bin, "advanced.gh_bin", "gh"),
      claudeBin: executable(advanced.claude_bin, "advanced.claude_bin", "claude"),
    },
  };
}

export async function loadConfig(file = paths().configFile): Promise<Config> {
  const handle = Bun.file(file);
  if (!(await handle.exists())) {
    throw new ConfigError(`No config at ${file}. Run \`engwire setup\` first.`);
  }
  return parseConfig(await handle.text());
}

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9:_-]*$/;

/**
 * The name grammar a `[[review]]` rule accepts for its skill.
 *
 * Engwire's own, and deliberately not a claim about what Claude Code can
 * invoke: what has not been measured is refused, not described. Exported
 * because `setup` lists the skills on the machine, and a directory whose name
 * is not this cannot go in a rule — offering it would be offering a config
 * error to someone about to copy it.
 */
export function isSkillName(name: string): boolean {
  return SKILL_NAME.test(name);
}

/** GitHub's own limit on a label name. */
const LABEL_LIMIT = 50;
const LABEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The name grammar `self_review_label` accepts.
 *
 * Narrower than GitHub's, which takes spaces, commas and emoji. The name goes
 * to `gh search prs --label`, which splits its value on commas, and how the
 * rest behave there is unmeasured — so, as with skill names, what has not been
 * measured is refused, not described.
 */
function isLabelName(name: string): boolean {
  return name.length <= LABEL_LIMIT && LABEL_NAME.test(name);
}

const REPO_PATTERN = /^(\*|[A-Za-z0-9._-]+\/(\*|[A-Za-z0-9._-]+))$/;

/**
 * The whole `repos` grammar: `owner/name`, `owner/*`, or `*`.
 *
 * Checked at parse time so a near-miss like `acme/foo*` is a config error
 * rather than a rule that silently matches nothing. `setup --repo` also checks
 * each value before rendering the rule.
 */
export function isRepoPattern(value: string): boolean {
  return REPO_PATTERN.test(value);
}

/**
 * Whether every repository `later` could match is already matched by `earlier`.
 *
 * The grammar keeps this out of general containment territory: `*` covers
 * everything, `owner/*` covers concrete repositories under that owner, and
 * different owner wildcards never overlap. So `owner/*` is covered only by `*`
 * or the same wildcard, while a concrete `owner/name` is covered by anything
 * that matches it.
 *
 * The explicit guard keeps owner wildcard patterns out of the final
 * `matchesRepo` call; their containment is settled by the first two checks.
 */
function covers(earlier: string, later: string): boolean {
  const a = earlier.toLowerCase();
  const b = later.toLowerCase();
  return a === "*" || a === b || (!b.endsWith("/*") && matchesRepo(a, b));
}

/** `acme/*` matches any repository in `acme`; `*` matches every repository. */
export function matchesRepo(pattern: string, repo: string): boolean {
  const p = pattern.toLowerCase();
  const r = repo.toLowerCase();
  if (p === "*" || p === r) return true;
  if (!p.endsWith("/*")) return false;
  const owner = p.slice(0, -1); // keeps the trailing slash
  return r.startsWith(owner) && !r.slice(owner.length).includes("/");
}
