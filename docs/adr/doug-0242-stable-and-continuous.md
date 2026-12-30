# doug-0242: A stable version for everyone, a continuous one for who asks

Status: accepted, 29 December 2026. This instance's own. Amends docs/adr/doug-0174-contobot-daily-update.md.

## Context

Everything merged into `main` reached every install the next morning: the image `latest` was built from it once a day,
and the Mac app updated from it. Nothing stood between a change and the people using it. The owner wants two versions,
the stable one being what a person gets by default and the one with every update only on request.

## Decision

1. **Two branches.** `main` holds every finished change. `estavel` is what was tried and promoted. It only moves forward
   to a commit of `main` (`scripts/promover-estavel.sh`), never by a merge commit: the image that was tried is the one
   that ships, and the Mac app, which only installs a descendant of what it runs, can change from one to the other.
2. **The names people already use are the stable one.** `ghcr.io/vitoria-iris/contobot:latest` is now built from
   `estavel`, so installs that exist, and every default in the code, are on the stable version with nothing to change.
   `continua` is `main`, once a day. The alias `estavel` equals `latest`.
3. **Asking for the continuous one.** On a server, `CONTOBOT_IMAGE=ghcr.io/vitoria-iris/contobot:continua`: the button and
   the daily update then compare with it. On the Mac, a checkbox in the app's menu, kept in the app's own folder.
4. **Going back waits.** Whoever leaves the continuous version is usually ahead of the stable one. Neither the server nor
   the Mac offers the older version: an older version refuses a database a newer one migrated.
5. **An urgent fix** branches from `estavel`, moves `estavel` forward, and is merged into `main` before the next promotion.
   The script refuses to promote while `main` lacks it.
6. **Each promotion is numbered** `estavel-YYYY.MM.DD-N` on the Releases page. Never a `v*` tag, which starts the original
   project's release in `ci.yml`.

## Consequences

- `estavel` has to exist before an app built with this change looks for updates. It starts at `8e9853fce`, what the cloud
  ran when this was decided. `latest` stays at the last image published from `main` before it (`473eaba34`, 29 December)
  until the first promotion, which has to be at or after that commit: no server is ever offered an older version.
- Rolling the code back never rolls the database back.

## Addendum, 29 December 2026: the cloud follows each promotion

The cloud runs a fixed `sha-<commit>` image, since its host pulls a tag only once. That was changed by hand. Now the last
job of `publish-image.yml` changes it through the host's API (`deploy/cloud/update-image.sh`), waits for the deployment
and checks the version the cloud answers with. The host's key reaches the whole account, so it is kept in the GitHub
environment `nuvem`, which only the branch `estavel` can use and which waits for the owner's approval on every run. That
approval is also when the backup is looked at: a new version migrates the database as it starts.
