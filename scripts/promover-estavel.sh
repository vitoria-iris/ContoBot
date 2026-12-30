#!/usr/bin/env bash
# Promotes a commit of main to the stable version (docs/adr/doug-0242-stable-and-continuous.md).
#
#   scripts/promover-estavel.sh            # says what the stable version would get, changes nothing
#   scripts/promover-estavel.sh --confirmar [commit]
#
# The branch only moves forward, to a commit main already has: no merge commit, so the image that was tried is the one
# that ships, and an app can go from one version to the other. Never forced.
set -euo pipefail
confirm=0
if [ "${1:-}" = --confirmar ]; then confirm=1; shift; fi
git fetch --quiet origin main
target="$(git rev-parse --verify "${1:-origin/main}^{commit}")"
git merge-base --is-ancestor "$target" origin/main || { echo "Esse commit não está na main." >&2; exit 1; }
if git ls-remote --exit-code origin refs/heads/estavel >/dev/null; then
  git fetch --quiet origin estavel:refs/remotes/origin/estavel
  if [ "$(git rev-parse origin/estavel)" = "$target" ]; then echo "A estável já está nesse ponto."; exit 0; fi
  git merge-base --is-ancestor origin/estavel "$target" || {
    echo "A estável tem uma correção que ainda não voltou para a main. Leve-a para a main primeiro." >&2; exit 1; }
  echo "O que entra na estável:"
  git log --no-merges --format='- %s' "origin/estavel..$target"
else
  echo "A branch estavel ainda não existe: ela nasce em $target."
fi
if [ "$confirm" = 1 ]; then
  git push origin "$target:refs/heads/estavel"
else
  echo; echo "Nada mudou. Para promover: scripts/promover-estavel.sh --confirmar $target"
fi
