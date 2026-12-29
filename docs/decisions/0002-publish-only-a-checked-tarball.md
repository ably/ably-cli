---
status: proposed
date: 2026-12-29
decision-makers: Luke Oliff
---

# Publish only a tarball that CI has checked

## Context and Problem Statement

npm packs what is on disk, not what is in git. A local file that git ignores, such as a `.env`, can end up in a published package. `.gitignore` and git secret scanning do not cover this.

## Considered Options

* Block known bad files, such as `.env`.
* Scan the package for secrets.
* Allow only files that match the commit or are build output, and scan those for secrets.

## Decision Outcome

Chosen option: allow only known files, because a block list misses the next file nobody thought of, and a secret scan misses secrets with no known shape.

* The release workflows pack a tarball, run `scripts/check-package-contents.mjs` on it, then publish that same tarball. Nothing is packed again after the check.
* `prepublishOnly` always fails, so `npm publish` from a folder is refused. Publishing a tarball does not run it.
* `examples/web-cli` is no longer in the package. It stays in the repo.

### Consequences

* A new kind of file in the package fails the check until someone allows it in the script.
* A maintainer can still get round this with `--ignore-scripts`. Only npm access settings can stop that: CI as the trusted publisher, tokens disallowed, and no write access for people.
