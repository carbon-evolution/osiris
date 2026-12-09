# Governance

This page describes how OSIRIS (this fork, `carbon-evolution/osiris`) is run today. It is written to be accurate,
not aspirational: the project currently has **one maintainer**.

OSIRIS is a fork of [simplifaisoul/osiris](https://github.com/simplifaisoul/osiris). The upstream project has its
own maintainers and decisions; this document covers this repository only.

## Roles and responsibilities

### Maintainer

- **Arthur Lin** (GitHub [`carbon-evolution`](https://github.com/carbon-evolution)), the only maintainer and the
  owner of the repository.

The maintainer:

- triages issues and pull requests, and decides what is merged;
- keeps `main` releasable: branch protection, required CI checks, signed commits;
- handles vulnerability reports privately and publishes advisories ([SECURITY.md](SECURITY.md));
- enforces the [Code of Conduct](CODE_OF_CONDUCT.md);
- cuts releases (signed container images, see [DOCKER.md](DOCKER.md)) and manages repository secrets and settings.

### Contributor

Anyone who opens an issue, reviews a pull request or submits a change. Contributors:

- follow [CONTRIBUTING.md](CONTRIBUTING.md) (tests with every behaviour change, lint and type check clean) and the
  [Code of Conduct](CODE_OF_CONDUCT.md);
- report vulnerabilities privately, never in public issues;
- license their contributions under the project's [MIT License](LICENSE).

## How decisions are made

1. **Issues first.** Any non-trivial change starts as a GitHub issue that says what is wrong, the evidence, and
   what "done" means. Discussion happens there, in public.
2. **Pull requests into `main` only.** Nobody pushes to `main` directly, the maintainer included. Every change
   arrives as a pull request that links its issue (`Fixes #N`) and is squash-merged.
3. **CI must pass.** Branch protection on `main` requires the test, build, audit, lint and CodeQL checks
   ([`.github/workflows/ci.yml`](.github/workflows/ci.yml), [`.github/workflows/codeql.yml`](.github/workflows/codeql.yml))
   before a merge. Force-pushes and branch deletion are blocked.
4. **Signed commits.** `main` accepts only commits with a verified signature.
5. **The maintainer decides.** With one maintainer, the maintainer has the final say after the discussion on the
   issue or pull request. Contributor pull requests get a submitted review that says what was checked before
   they are merged. Disagreements are settled in the open on the issue; a contributor who disagrees can always
   keep their change in their own fork under the MIT License.

Security fixes may be developed in a private advisory fork first and disclosed with the fix, as described in
[SECURITY.md](SECURITY.md).

## Becoming a maintainer

A contributor can be invited to become a maintainer after a sustained record of good contributions, typically
several merged pull requests and useful reviews over a few months, plus agreement with this document and the
Code of Conduct. The current maintainer makes the invitation. A new maintainer:

- gets write (later admin) access to the repository;
- must enable two-factor authentication on GitHub and sign their commits;
- is added to this file.

With two or more maintainers, the maintainers will agree on a decision rule (for example lazy consensus with a
review by a second maintainer) and record it here.

## Access continuity

The GitHub account `carbon-evolution` is the **single point of control**: it owns the repository, its settings,
branch protection, Actions secrets, the container registry packages and the release-signing identity (releases
are signed keylessly with Sigstore through GitHub Actions OIDC, so there is no long-lived signing key to hand over).

The **bus factor is 1 today.** If the maintainer becomes unavailable, nobody else can merge pull requests,
change settings or publish releases. What mitigates this now:

- the code, history, issues and releases are public, and the MIT License lets anyone fork and continue the work;
- the build, tests and release process are fully defined in the repository (`.github/workflows/`), so a fork can
  reproduce them without any private knowledge;
- no project secret is needed to build or test: CI runs keyless, and optional API keys only enable extra feeds.

What would change it: adding a second maintainer with admin rights on the repository (or moving the repository
to a GitHub organisation with at least two owners), so that a second person can merge, manage secrets and cut
releases. That is an open goal; the README's OpenSSF table tracks it.
