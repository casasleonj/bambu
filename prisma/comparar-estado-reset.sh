#!/usr/bin/env bash
# Compara el ESTADO FINAL de la base tras el reset viejo (origin/main) y el nuevo.
# Un reset más rápido que deja otra base es un bug, no una optimización.
set -u
cd /workspace/wt/fix859
export TZ=America/Bogota NEXTAUTH_SECRET=devsecret123456
P=$(grep DIRECT_URL .env | sed 's|.*://app_write:\([^@]*\)@.*|\1|')
Q="postgresql://app_write:$P@localhost:5433/bambu"

# Volcado: conteo por tabla + usuarios + un checksum del contenido de las
# tablas sembradas (para detectar cambios de VALORES, no solo de filas).
volcar() {
  local salida="$1"
  : > "$salida"
  # Conteo EXACTO por tabla. `pg_stat_user_tables.n_live_tup` es una estimación
  # que el colector actualiza de forma perezosa: tras un TRUNCATE puede seguir
  # mostrando el valor viejo y produce diferencias falsas (medido: 35 filas en
  # User donde sólo hay 5).
  local tablas
  tablas=$(psql "$Q" -tA -c "select tablename from pg_tables where schemaname='public' order by tablename;" 2>/dev/null)
  for t in $tablas; do
    local n
    n=$(psql "$Q" -tAc "select count(*) from \"$t\";" 2>/dev/null || echo "?")
    echo "count|$t|$n" >> "$salida"
  done
  psql "$Q" -tAF'|' -c "select 'user',username,rol,nombre,apellido from \"User\" order by username;" 2>/dev/null >> "$salida"
  psql "$Q" -tAF'|' -c "select 'trab',nombre,rol,\"tipoPago\",\"usaMoto\" from \"Trabajador\" order by nombre;" 2>/dev/null >> "$salida"
  psql "$Q" -tAF'|' -c "select 'cfg',clave,valor from \"Config\" order by clave;" 2>/dev/null >> "$salida"
  psql "$Q" -tAF'|' -c "select 'prod',nombre,precio from \"Producto\" order by nombre;" 2>/dev/null >> "$salida"
  psql "$Q" -tAF'|' -c "select 'barrio',nombre from \"Barrio\" order by nombre;" 2>/dev/null >> "$salida"
  psql "$Q" -tAF'|' -c "select 'insumo',nombre from \"Insumo\" order by nombre;" 2>/dev/null >> "$salida"
  psql "$Q" -tAF'|' -c "select 'prov',nombre from \"Proveedor\" order by nombre;" 2>/dev/null >> "$salida"
}

echo "=== A) reset NUEVO ==="
npx tsx prisma/reset-locked.ts test >/dev/null 2>&1; echo "  exit=$?"
volcar /tmp/estado-nuevo.txt
wc -l < /tmp/estado-nuevo.txt | xargs echo "  líneas de estado:"

echo "=== B) reset VIEJO (origin/main) ==="
mkdir -p /tmp/viejos
git show origin/main:prisma/clean.ts > /tmp/viejos/clean.ts
git show origin/main:prisma/seed-test.ts > /tmp/viejos/seed-test.ts
git show origin/main:prisma/reset-locked.ts > /tmp/viejos/reset-locked.ts
for f in clean seed-test reset-locked; do cp "prisma/$f.ts" "/tmp/nuevos-$f.ts"; cp "/tmp/viejos/$f.ts" "prisma/$f.ts"; done
npx tsx prisma/reset-locked.ts test >/dev/null 2>&1; echo "  exit=$?"
volcar /tmp/estado-viejo.txt
for f in clean seed-test reset-locked; do cp "/tmp/nuevos-$f.ts" "prisma/$f.ts"; done
echo "  (restauradas las versiones nuevas)"

echo
echo "=== DIFERENCIAS DE ESTADO (vacío = idéntico) ==="
if diff -u /tmp/estado-viejo.txt /tmp/estado-nuevo.txt > /tmp/diff-estado.txt; then
  echo "  IDENTICO: los dos resets dejan exactamente el mismo estado"
  echo "  filas comparadas: $(wc -l < /tmp/estado-viejo.txt)"
  exit 0
else
  echo "  DIFERENCIAS:"; cat /tmp/diff-estado.txt
  exit 1
fi
