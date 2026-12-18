#!/usr/bin/env bash
# Sustituye el correo profesional del autor (metadatos de commits antiguos) por el noreply de GitHub
# en TODO el historial y las etiquetas, y publica el resultado con force-push.
# Trabaja en un clon "mirror" aparte (nunca toca el arbol de trabajo ni node_modules).
# Uso: scripts/reescribir-historial.sh [--push]     (sin --push solo prepara y verifica)
# Requiere token de gh con Contents: write. Deja una copia de seguridad en /tmp/wolfmail-antes.bundle
set -euo pipefail
# Token de este repositorio (fuera del repo); gh lo usa como credencial de git.
[ -r "$HOME/.config/wolfmail-secretos/github-token" ] && export GH_TOKEN="$(cat "$HOME/.config/wolfmail-secretos/github-token")"
OLD="cba@alzaobrasyservicios.com"
NEW="145658463+TheWolf1724@users.noreply.github.com"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
URL="https://github.com/TheWolf1724/WolfMail_Reader.git"
W="$(mktemp -d)"; M="$W/m.git"
[ -z "$(git -C "$REPO" status --porcelain)" ] || { echo "arbol sin limpiar"; exit 1; }
git -C "$REPO" bundle create /tmp/wolfmail-antes.bundle --all >/dev/null
git clone -q --mirror "$URL" "$M"          # parte del estado REAL de GitHub (ramas y etiquetas)
cd "$M"
FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --env-filter "
[ \"\$GIT_AUTHOR_EMAIL\" = \"$OLD\" ] && export GIT_AUTHOR_EMAIL=\"$NEW\"
[ \"\$GIT_COMMITTER_EMAIL\" = \"$OLD\" ] && export GIT_COMMITTER_EMAIL=\"$NEW\"
true" --tag-name-filter cat -- --all >/dev/null 2>&1
git for-each-ref --format='%(refname)' | grep -E '^refs/original/' | xargs -r -n1 git update-ref -d
LEFT=$(git log --all --format='%ae%n%ce' | grep -c "$OLD" || true)
echo "commits con el correo viejo: $LEFT (debe ser 0)"; [ "$LEFT" = 0 ]
[ "$(git rev-parse main^{tree})" = "$(git -C "$REPO" rev-parse origin/main^{tree})" ] || { echo "el arbol de main cambio: abortar"; exit 1; }
git for-each-ref --format='%(refname) %(objectname:short)' refs/heads refs/tags
if [ "${1:-}" = "--push" ]; then
  git push --force "$URL" --all
  git push --force "$URL" --tags
  git -C "$REPO" fetch -q origin && git -C "$REPO" reset -q --mixed origin/main   # mixed: no toca ficheros
  echo "publicado; GitHub puede conservar los SHA antiguos en cache un tiempo"
else
  echo "simulacion correcta (anade --push para publicar)"
fi
rm -rf "$W"
