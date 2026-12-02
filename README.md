# Engwire

Pull requests wait on reviewers who are busy, and their authors wait on the feedback. For an eligible review request in a repository you have configured, Engwire gets feedback started: it runs your Claude Code review skill on your machine, with your GitHub account and Claude subscription. The author can work through that first pass before you switch context. No Engwire account required.

Automated PR review is the first routine, and today the only one. The wider aim is developer routines that run themselves, on your machine, from the events that already interrupt you — [Product](docs/product.md) says which parts of that exist and which are still direction.

```text
Review requested from you
          ↓
Engwire (your machine)
          ↓
  worktree at that revision
          ↓
   claude -p /engwire-review
          ↓
   your skill posts as you
```

GitHub.com is the only supported GitHub host — Engwire pins `GH_HOST` for its own `gh` calls and for the review agent, and pins `GH_REPO` for the agent, so `gh pr view` and `gh pr review` default to the repository Engwire selected. No new service receives your source code: Engwire drives the Git, `gh` and Claude Code already on your machine. The local workflow needs no Engwire-hosted service, no bot account, no GitHub Actions workflow to commit, and no additional credential to your source.

One installation belongs to one GitHub account — the one authenticated when it first ran. Point `ENGWIRE_HOME` at another *absolute* path for a second; a relative one is refused, because it would name a different installation from every directory you ran a command in. On macOS, Engwire's launchd integration supervises one installation per user: it keeps one job under a fixed label, so `engwire service install` in a second installation replaces the first one's service and says so.

## Requirements

You need [`gh`](https://cli.github.com) 2.31 or newer (authenticated), [Claude Code](https://claude.com/claude-code), and a user-level review skill — installing one is a step in [First review](#first-review) below, since Engwire ships none of its own. It invokes the configured skill as `/<skill> <repo>#<number> at <sha>`: what a review reads, says and posts remains the skill's responsibility.

`engwire doctor` reports skills that fail Engwire's preflight. The runner leaves their reviews queued instead of claiming work that Claude can already be shown not to run.

## Install

Published releases install with:

```sh
curl -fsSL https://engwire.com/install.sh | sh
```

That redirects to the latest release's installer, which is also reachable directly at `github.com/engwire/engwire/releases/latest/download/install.sh`. One binary into `~/.local/bin`.

`ENGWIRE_PREFIX` puts it elsewhere and `ENGWIRE_VERSION` pins a release — on the right of the pipe, where the installer runs, not the left, where only `curl` would see them:

```sh
curl -fsSL https://engwire.com/install.sh | ENGWIRE_VERSION=0.3.0 sh
```

macOS 13+ and Linux with glibc 2.17+, Intel and ARM. The x64 builds require AVX2 — Haswell-era Intel or newer, Excavator or newer on AMD. Those are Bun's own floors, since the binary carries its runtime; Alpine and other musl distributions are not supported yet. The installer runs what it downloaded before replacing anything, so a machine outside that range fails with nothing lost.

Upgrading is the same command; `engwire doctor` says when there is a newer release to run it for. The upgrade replaces the binary without disturbing a review in flight, and a background service picks the new binary up only when its job restarts — `engwire service install` does that on macOS; elsewhere, restart it under your own supervisor. `engwire status` names the version the runner is actually on, so you can tell when it has not.

## First review

```sh
curl -fsSL https://engwire.com/install.sh | sh
npx --yes skills add engwire/skills --skill engwire-review -g -a claude-code -y
engwire setup --repo 'acme/*'
engwire run                    # wait until it says `watching for review requests`
# then request your review on a pull request in acme
```

Install the skill before running `setup --repo`, which requires it to pass preflight. The helper needs Node; Engwire does not. [`engwire/skills`](https://github.com/engwire/skills) also documents installing by hand. The leading `--yes` is `npx`'s own: without it, the command stops to ask on a cold cache ([measured](docs/experiments.md#does-npx-ask-before-running-the-skills-helper)). The trailing `-y` is the skills CLI's.

Wait for `watching for review requests` before requesting your first review. Engwire watches from the second a runner first starts with a rule configured; older requests are excluded. To make an older request eligible, it must be removed and made again. Asking again while it is still pending creates no new event ([measured behavior](docs/experiments.md#does-asking-again-produce-a-fresh-review-request)).

## Use

```sh
engwire setup --repo 'acme/*'  # check prerequisites and write the config
engwire run --once             # one poll, at most one review, then exit
engwire service install        # keep it running in the background (macOS)
engwire status                 # what it is doing and what it last did
engwire doctor                 # diagnose the local setup
```

`setup` without `--repo` writes the same config with its rule commented out, for you to [configure](#configure) before starting the runner. Built-in service management is macOS-only; on Linux, run `engwire run` under your own supervisor — [docs/linux.md](docs/linux.md) provides a systemd user unit and explains its environment and shutdown differences from launchd.

## Configure

`~/.config/engwire/config.toml`:

```toml
[[review]]
repos = ["acme/payments"]
skill = "review-payments"

[[review]]
repos = ["acme/*"]
skill = "engwire-review"
```

The first matching rule wins, so put the specific one first — and getting that backwards is an error, not a rule that never runs. `repos` accepts `owner/name`, `owner/*` or `*`, and nothing else; a pattern Engwire cannot read is an error too.

`engwire setup --repo 'acme/*'` writes one rule using `engwire-review`; repeat `--repo` to include more patterns. It refuses to write if a pattern is invalid or covered by an earlier pattern, a config already exists, or the skill fails preflight. For an existing config, it prints the rule and placement guidance for you to add it yourself. Bare `engwire setup` writes the file with its rule commented out instead. Engwire starts an agent on a contributor's code, so which repositories that happens for is yours to choose, and `engwire run` refuses to start until you have.

A review request on a draft is held, not dropped: Engwire reviews it once the pull request is marked ready, without you having to ask again. A rule can opt in to reviewing drafts with `skip_drafts = false`.

GitHub will not let you request your own review, so a repository you work in alone never asks. A rule can name a label that does:

```toml
[[review]]
repos = ["you/notes"]
skill = "engwire-review"
self_review_label = "self-review"
```

Add that label to a pull request you opened in one of the rule's repositories, when you open it or later, and Engwire reviews it as it would a request. Both halves have to be yours: a label somebody else added is not you asking, and a label on somebody else's pull request does nothing. The label is not removed afterwards, and a new push does not ask again; to ask again, remove the label and add it back ([measured](docs/experiments.md#does-a-label-make-a-request-of-its-own)). A rule without the key reviews nothing of your own.

Pull requests from forks are always skipped, with no way to allow them. A rule names the *base* repository, and anyone can open a pull request into it; matching a rule says the change is proposed somewhere you trust, not that it came from someone you trust.

Unknown keys are an error, not a default — `skip_draft = false` will not quietly leave drafts skipped.

The poll interval, worktree retention, review timeout and checkout timeout have defaults you should not have to think about. They live under `[advanced]` for the machine where one of them is wrong. `checkout_timeout` defaults to `"10m"`; raise it if a first clone needs longer on a slow link. It covers the checkout's cancellable Git work; local cleanup can run beyond it ([details](docs/architecture.md#decisions)).

Engwire starts watching the first time a runner starts with a rule configured — at whole-second precision, since that is how GitHub timestamps a request ([measured](docs/experiments.md#does-asking-again-produce-a-fresh-review-request)) — and nothing older is reviewed. This cutoff persists across restarts. Anything it has already looked at and passed over stays passed over. It does not promise the reverse, though: a request that arrived after that point while the runner was stopped was never recorded, so adding a rule later can pick it up if it is still outstanding.

It polls, so it sees what is still asking for your review when it looks. A request made and withdrawn between two polls may never be seen at all — and a review already queued will not start once the request stops appearing, so withdrawing it, closing the pull request, or reviewing it yourself is enough to stop one that has not begun.

## How it works

Engwire polls GitHub for `review_requested` issue events naming you — and, where a rule names a `self_review_label`, for `labeled` events you made on your own pull requests. Each event has its own identity, so a fresh request gets you a second review even of an unchanged commit, because you meant it — though several unseen asks for the same pull request found in one poll are collapsed to the newest, and the rest recorded as superseded. For each accepted request it prepares a detached worktree from its own clone at the latest head seen on the successful poll immediately before the review starts, and runs Claude Code there. Your skill reads the code and posts the review through `gh`. The checkout is kept for a day by default so you can see what Claude saw, then removed.

Claude runs with `--setting-sources user`, so the review is governed by *your* configuration and *your* skill — never by a `.claude/` directory, `CLAUDE.md` or `.mcp.json` the pull request brought with it. `engwire doctor` checks that your Claude Code still validates the flag; [docs/experiments.md](docs/experiments.md) records how to verify that it still enforces the boundary.

The skill is invoked as `/engwire-review acme/api#42 at <sha>`. The checkout is pinned to that revision; if your skill asks GitHub for the diff instead, it sees whatever is current — so treat the checkout and the SHA you were given as authoritative.

Engwire never touches your own checkouts.

See [docs/architecture.md](docs/architecture.md) for the design and [SECURITY.md](SECURITY.md) for the trust model — including what it means to point an agent at a contributor's code.

## Uninstall

```sh
engwire uninstall        # what is on this machine
engwire uninstall --yes  # remove this installation's data, config and claimed service
```

The data directory holds Engwire's clones and review transcripts, so the plain command previews the exact paths and removes nothing. `--yes` removes the data, configuration and any service this installation can claim; the binary stays. The paths depend on `ENGWIRE_HOME` and the XDG variables, and a root that is itself a symlink is unlinked rather than followed. [The service-ownership spec](docs/specs/service-ownership.md) has the safety rules in full.

## Develop

```sh
bun install
bun test          # pure scheduling, real git, real SQLite, fixture gh and claude
bun typecheck
bun run build     # cross-compiled binaries in dist/
```

`bun run engwire <command>` runs any of the commands above straight from the source tree, so trying a change out does not need a build.

The scheduling logic in `src/review/reconcile.ts` is pure, with policy cases tested over plain objects in `reconcile.test.ts`. `src/store/store.test.ts` covers durable deduplication and claim transitions; `test/integration/review.test.ts` checks the path from a request to an agent invocation, including revision pinning and preflight races.

### Releases

A release is a `v*` tag on `main` whose version matches `package.json`; the workflow refuses anything else. The version is ordinary code — it moves on a branch and goes through review like everything else, and the tag comes after it has landed:

```sh
bun pm version patch --no-git-tag-version   # when the version needs to move
# commit, review, merge as usual

VERSION=X.Y.Z   # what package.json says on origin/main

git fetch --no-tags origin main &&
git tag -a "v$VERSION" -m "v$VERSION" FETCH_HEAD &&
git push origin "v$VERSION"
```

`--no-git-tag-version`, always, and the tag goes on `FETCH_HEAD` rather than on your local `main`: left to itself `bun pm version` tags whichever branch you happen to be on, and a local `main` that has drifted ahead survives `git pull --ff-only` without a word. The `&&` is load-bearing too — `git tag` refuses a name that already exists, and a pasted block that carried on regardless would push the old tag instead of the new one. Once pushed, a `v*` tag can be neither moved nor deleted — including one the workflow then refuses for not being on `main` — so a wrong tag is answered by the next version, never by repointing.

The tag is what publishes: it rebuilds the binaries and attaches them with `install.sh`, then installs that candidate the way you would — the published installer, one runner per binary — and promotes it only once every artifact has started on its own platform. Nothing else cuts a release. [docs/specs/releases.md](docs/specs/releases.md) is the contract in full.

## Support

Bugs and feature requests belong in [GitHub issues](https://github.com/engwire/engwire/issues); anything else, <support@engwire.com>. For a vulnerability, see [SECURITY.md](SECURITY.md) — please do not open a public issue.

## License

MIT
