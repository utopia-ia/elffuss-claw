#!/usr/bin/env bash
# Corre EN el servidor (deploy.sh lo llama por ssh): pone en su sitio el backend
# de /proxy que deploy.sh acaba de subir como serve.py.new, reinicia el
# servicio elffuss-proxy y lo pasa por la sonda (proxy-probe.py).
#
#  · pasa la sonda con --feedback → listo, y el anterior queda en serve.py.prev;
#  · no la pasa                   → vuelve a serve.py.prev y lo comprueba con la
#    sonda de /proxy, sin --feedback (ver sonda_nueva más abajo);
#  · tampoco hay uno que pase     → PARA el servicio y aparta el fichero, para
#    que ni un reinicio de la máquina lo levante. /proxy, /proxy/report y
#    /proxy/feedback quedan caídos hasta arreglarlo: eso es un aviso, y un
#    proxy abierto detrás de una ruta de nginx es un SSRF.
#
# El directorio (por defecto ~/elffuss-proxy) es donde apunta el ExecStart del
# servicio, y no lo escribe ningún deploy.sh anterior a este: aquellos copian
# serve.py a ~/elffuss/ y reinician, y con el ExecStart aquí eso ya no vuelve
# a poner el proxy abierto. Las variables ELFFUSS_PROXY_RESTART/STOP existen
# para las pruebas (tests/test_install_proxy.py); en el servidor no se tocan.
#
# Cerrojo contra los install-proxy.sh de antes de /proxy/feedback. Toda rama de
# Claw sin feat/feedback-endpoint trae un serve.py sin esa ruta y un
# install-proxy.sh que solo pide la sonda de /proxy: su deploy.sh lo instalaría,
# diría que todo bien, y el chat de elffuss.com se quedaría sin valoraciones sin
# que nadie se enterase. Aquel instalador, con set -e, empieza con
# «cp -p serve.py serve.py.prev»: con serve.py.prev en solo lectura falla ahí,
# antes de tocar nada, y deploy.sh avisa de que el backend NO se ha desplegado.
# Este instalador deja serve.py.prev así (y lo explica en serve.py.prev.LEEME)
# mientras lo que corre tenga /proxy/feedback. Lo bueno es desplegar Claw desde
# una rama que contenga feat/feedback-endpoint. (Root se salta el cerrojo: el
# despliegue entra con el usuario del servicio.)
#
# Volver a propósito a un backend SIN /proxy/feedback, en este orden, el inverso
# del despliegue (docs/deploy-live.md de elffuss-home):
#  1. el chat, para que nadie mande: deploy-live.sh --rollback <release anterior>;
#  2. las páginas «cómo funciona» de antes;
#  3. nginx: el vhost de antes, sin la location ni la zona de /proxy/feedback;
#     nginx -t y reload. Con nginx aún enrutando, un backend sin la ruta
#     contesta 404 y apunta cada petición en el journal;
#  4. el backend, aquí, con este install-proxy.sh y su proxy-probe.py (un
#     deploy.sh de antes los pisa con los suyos: súbelos otra vez):
#       cp -p serve.py.sin-feedback serve.py.new
#       bash install-proxy.sh --sin-feedback
#     serve.py.sin-feedback es el backend sin /proxy/feedback al que sustituyó
#     el primero con ella; este instalador lo guarda entonces y no lo pisa
#     nunca (serve.py.prev cambia en cada despliegue). --sin-feedback pide solo
#     la sonda de /proxy y quita el cerrojo; si no pasa, vuelve al anterior
#     como siempre.
set -euo pipefail

SIN_FEEDBACK=0
for a in "$@"; do
  case "$a" in
    --sin-feedback) SIN_FEEDBACK=1 ;;
    *) echo "✗ opción desconocida: $a (la única es --sin-feedback)" >&2; exit 2 ;;
  esac
done

DIR=${ELFFUSS_PROXYDIR:-elffuss-proxy}
case "$DIR" in /*) ;; *) DIR="$HOME/$DIR" ;; esac
PORT=${ELFFUSS_PROXY_PORT:-8643}
RESTART=${ELFFUSS_PROXY_RESTART:-sudo systemctl restart elffuss-proxy}
STOP=${ELFFUSS_PROXY_STOP:-sudo systemctl stop elffuss-proxy}

cd "$DIR"
[ -f serve.py.new ] || { echo "✗ no hay $DIR/serve.py.new que instalar" >&2; exit 1; }
[ -f proxy-probe.py ] || { echo "✗ falta $DIR/proxy-probe.py: sin sonda no se instala" >&2; exit 1; }

reinicia() { bash -c "$RESTART" || echo "✗ el reinicio de elffuss-proxy falló" >&2; }
sonda() { python3 proxy-probe.py "$PORT"; }
# El backend NUEVO tiene que traer además /proxy/feedback, y poder guardar. Al
# volver al anterior basta la sonda de /proxy: el que hay hoy en el servidor no
# tiene esa ruta, y si la vuelta atrás también la pidiera, el primer despliegue
# que fallase pararía el servicio entero, /proxy incluido.
sonda_nueva() { python3 proxy-probe.py --feedback "$PORT"; }
# Solo una pista (la sonda es la que decide): el fallo más probable la primera
# vez es que el servicio siga arrancando el serve.py de ~/elffuss/.
pista() {
  command -v systemctl >/dev/null 2>&1 || return 0
  systemctl show -p ExecStart elffuss-proxy 2>/dev/null | grep -qF "$DIR/serve.py" && return 0
  echo "  pista: el ExecStart de elffuss-proxy no nombra $DIR/serve.py (systemctl cat elffuss-proxy):" >&2
  echo "  si sigue arrancando ~/elffuss/serve.py, eso es lo que ha contestado a la sonda." >&2
}

# El cerrojo (ver la cabecera). echado: estaba puesto al empezar, o sea, lo que
# corre ahora tiene /proxy/feedback (solo lo pone un backend que pasó sonda_nueva).
echado=0
if [ -e serve.py.prev ] && [ ! -w serve.py.prev ]; then echado=1; fi
# Ni echarlo ni quitarlo hace fallar un despliegue cuyo backend ya pasó la sonda.
echa_cerrojo() {
  if { [ -e serve.py.prev ] || cp -p serve.py serve.py.prev; } && chmod a-w serve.py.prev; then
    printf '%s\n' \
      'serve.py.prev está en solo lectura a propósito (lo pone install-proxy.sh).' \
      'El backend en marcha tiene /proxy/feedback, las valoraciones del chat de' \
      'elffuss.com. El install-proxy.sh de una rama de Claw sin feat/feedback-endpoint' \
      'lo cambiaría por uno sin esa ruta sin avisar; al no poder copiar en este' \
      'fichero, falla antes de tocar nada.' \
      '  · Para desplegar Claw: desde una rama que contenga feat/feedback-endpoint.' \
      '  · Para volver a propósito a un backend sin /proxy/feedback: antes el chat,' \
      '    las páginas «cómo funciona» y nginx, en ese orden; luego, con el' \
      '    install-proxy.sh y el proxy-probe.py de feat/feedback-endpoint aquí' \
      '    (un deploy.sh de antes los pisa), y lo explica su cabecera:' \
      '      cp -p serve.py.sin-feedback serve.py.new && bash install-proxy.sh --sin-feedback' \
      > serve.py.prev.LEEME || true
  else
    echo "· aviso: no se pudo dejar serve.py.prev en solo lectura: un install-proxy.sh de antes podría quitar /proxy/feedback" >&2
  fi
}
quita_cerrojo() {
  if [ -e serve.py.prev ]; then chmod u+w serve.py.prev || true; fi
  rm -f serve.py.prev.LEEME || true
}

# El anterior queda en serve.py.prev, escribible aunque serve.py no lo fuera (el
# cerrojo solo lo ponen echa_cerrojo y la vuelta atrás de abajo). Por un
# temporal y mv: si la copia falla, el serve.py.prev de antes sigue en su sitio.
if [ -f serve.py ]; then
  rm -f serve.py.prev.tmp
  cp -p serve.py serve.py.prev.tmp
  chmod u+w serve.py.prev.tmp
  mv -f serve.py.prev.tmp serve.py.prev
fi
mv -f serve.py.new serve.py
reinicia
if [ "$SIN_FEEDBACK" = 1 ]; then
  if sonda; then
    quita_cerrojo
    echo "✳ backend de /proxy instalado y comprobado, sin /proxy/feedback (vuelta atrás a propósito)"
    exit 0
  fi
elif sonda_nueva; then
  # El primero con /proxy/feedback: el anterior, sin ella, se queda con nombre propio.
  if [ "$echado" = 0 ] && [ -f serve.py.prev ] && [ ! -e serve.py.sin-feedback ]; then
    cp -p serve.py.prev serve.py.sin-feedback || echo "· aviso: no se pudo guardar serve.py.sin-feedback" >&2
  fi
  echa_cerrojo
  echo "✳ backend de /proxy instalado y comprobado"
  exit 0
fi
echo "✗ el backend nuevo NO pasa la sonda" >&2
pista
if [ -f serve.py.prev ]; then
  cp -p serve.py.prev serve.py
  if [ "$echado" = 1 ]; then chmod a-w serve.py.prev || true; fi   # vuelve el que tiene /proxy/feedback
  reinicia
  if sonda; then
    echo "↩ vuelto al backend anterior, que sí pasa la sonda. El despliegue del backend ha fallado." >&2
    exit 1
  fi
fi
mv -f serve.py serve.py.rechazado
if bash -c "$STOP"; then
  echo "✗ elffuss-proxy PARADO y serve.py apartado (serve.py.rechazado): ningún backend disponible pasa la sonda." >&2
  echo "  /proxy, /proxy/report y /proxy/feedback quedan caídos hasta instalar uno que la pase." >&2
else
  echo "✗ ningún backend disponible pasa la sonda, serve.py está apartado (serve.py.rechazado) y NO se pudo" >&2
  echo "  parar elffuss-proxy: páralo a mano (sudo systemctl stop elffuss-proxy) y mira qué sigue escuchando." >&2
fi
exit 1
