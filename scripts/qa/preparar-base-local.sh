#!/usr/bin/env bash
# Prepara una base local VACÍA para QA en navegador, por el mismo camino que CI:
#   prisma db push → scripts/aplicar-migraciones-sql-crudas.sh → semilla (prisma/seed.ts).
#
# Por qué no `prisma migrate deploy`: el historial tiene dos migraciones iniciales (0_init y
# 20260430061138_init) que crean el mismo esquema, así que sobre una base vacía la segunda falla.
# Ese historial es el de PRODUCCIÓN y no se toca; este script es solo para bases locales nuevas.
#
# Uso (DATABASE_URL y DIRECT_URL locales, en el entorno; nunca .env ni .env.production):
#   DATABASE_URL=postgresql://bambu:bambu@localhost:5433/bambu_qa1313 \
#   DIRECT_URL=postgresql://bambu:bambu@localhost:5433/bambu_qa1313 \
#   bash scripts/qa/preparar-base-local.sh
#
# Se niega a correr si alguna URL no es localhost/127.0.0.1, si apunta a Supabase o a un pooler,
# o si la base ya tiene tablas (no borra nada: crea la base nueva antes con createdb).
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$RAIZ"

for nombre in DATABASE_URL DIRECT_URL; do
  valor="${!nombre:-}"
  if [ -z "$valor" ]; then
    echo "ERROR: define $nombre en el entorno (local). No se lee .env." >&2
    exit 1
  fi
  case "$valor" in
    *supabase*|*pooler*)
      echo "ERROR: $nombre apunta a Supabase o a un pooler (producción). Solo bases locales." >&2
      exit 1
      ;;
  esac
  host="$(printf '%s' "$valor" | sed -E 's#^[a-z]+://([^@/]*@)?([^:/?]+).*#\2#')"
  case "$host" in
    localhost|127.0.0.1) ;;
    *)
      echo "ERROR: $nombre usa el host «$host»; solo localhost o 127.0.0.1." >&2
      exit 1
      ;;
  esac
done

command -v psql >/dev/null 2>&1 || { echo "ERROR: falta psql en el PATH." >&2; exit 1; }
URL="${DIRECT_URL%%\?*}"
tablas="$(psql "$URL" -tAq -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")"
if [ "$tablas" != "0" ]; then
  echo "ERROR: la base ya tiene $tablas tablas. Usa una base nueva (createdb); este script no borra nada." >&2
  exit 1
fi

echo "1/3 prisma db push"
npx prisma db push --skip-generate
echo "2/3 migraciones SQL crudas (secuencias, CHECK, triggers, pg_trgm)"
bash scripts/aplicar-migraciones-sql-crudas.sh
echo "3/3 semilla"
npx tsx prisma/seed.ts
echo "Base local lista: ${URL##*/}"
