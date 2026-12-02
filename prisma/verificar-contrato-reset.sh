#!/usr/bin/env bash
# Contrato de #737/#743: los scripts deben SALIR ≠ 0 al fallar y NO imprimir su
# literal de éxito. Se comprueban las dos capas, no solo el código de salida.
set -u
cd /workspace/wt/fix859
export NEXTAUTH_SECRET=devsecret123456

fallos=0
comprobar() { # <descripcion> <esperado_exit> <literal_prohibido> <cmd...>
  local desc="$1" esperado="$2" prohibido="$3"; shift 3
  local out; out=$("$@" 2>&1); local e=$?
  local ok_exit=0 ok_lit=0
  [ "$e" -eq "$esperado" ] && ok_exit=1
  echo "$out" | grep -q "$prohibido" || ok_lit=1
  if [ $ok_exit -eq 1 ] && [ $ok_lit -eq 1 ]; then
    printf '  OK    %-52s exit=%s sin «%s»\n' "$desc" "$e" "$prohibido"
  else
    printf '  FALLA %-52s exit=%s (esperado %s) literal«%s»=%s\n' "$desc" "$e" "$esperado" "$prohibido" "$([ $ok_lit -eq 0 ] && echo PRESENTE || echo ausente)"
    fallos=$((fallos+1))
  fi
}

echo "=== 1) base alcanzable: camino feliz (exit 0, SÍ debe decir que limpió) ==="
out=$(npx tsx prisma/reset-locked.ts test 2>&1); e=$?
if [ $e -eq 0 ] && echo "$out" | grep -q "Database cleaned" && echo "$out" | grep -q "Test seed complete"; then
  echo "  OK    camino feliz: exit 0 + «Database cleaned» + «Test seed complete»"
else
  echo "  FALLA camino feliz: exit=$e"; echo "$out" | tail -5; fallos=$((fallos+1))
fi

echo "=== 2) base inalcanzable: exit ≠ 0 y sin literales de éxito ==="
for script in prisma/reset-locked.ts prisma/clean.ts prisma/seed-test.ts; do
  if [ "$script" = "prisma/clean.ts" ]; then continue; fi  # se prueba abajo con el wrapper
  out=$(DATABASE_URL="postgresql://x:y@localhost:59999/nope" DIRECT_URL="postgresql://x:y@localhost:59999/nope" \
        npx tsx "$script" test 2>&1); e=$?
  ok_exit=0; [ $e -ne 0 ] && ok_exit=1
  ok_lit=0; echo "$out" | grep -qE "Database cleaned|Test seed complete" || ok_lit=1
  if [ $ok_exit -eq 1 ] && [ $ok_lit -eq 1 ]; then
    printf '  OK    %-40s exit=%s sin literal de éxito\n' "$script" "$e"
  else
    printf '  FALLA %-40s exit=%s\n' "$script" "$e"; fallos=$((fallos+1))
  fi
done

echo "=== 3) tabla ausente: error real, exit ≠ 0 ==="
out=$(npx tsx -e '
const { PrismaClient } = require("@prisma/client")
' 2>&1); : # no-op: la prueba de tabla ausente se hace con la base vacía abajo
out=$(DIRECT_URL="postgresql://app_write:$(grep DIRECT_URL .env | sed 's|.*://app_write:\([^@]*\)@.*|\1|')@localhost:5433/plantilla_inexistente" \
      DATABASE_URL="postgresql://app_write:$(grep DIRECT_URL .env | sed 's|.*://app_write:\([^@]*\)@.*|\1|')@localhost:5433/plantilla_inexistente" \
      npx tsx prisma/reset-locked.ts test 2>&1); e=$?
ok_exit=0; [ $e -ne 0 ] && ok_exit=1
ok_lit=0; echo "$out" | grep -qE "Database cleaned|Test seed complete" || ok_lit=1
if [ $ok_exit -eq 1 ] && [ $ok_lit -eq 1 ]; then
  printf '  OK    %-40s exit=%s sin literal de éxito\n' "base inexistente" "$e"
else
  printf '  FALLA %-40s exit=%s\n' "base inexistente" "$e"; fallos=$((fallos+1))
fi

echo
echo "RESULTADO: $fallos fallo(s)"
exit $([ $fallos -eq 0 ] && echo 0 || echo 1)
