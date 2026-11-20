#!/usr/bin/env python3
"""Sonda del backend de /proxy: ¿lo que escucha en 127.0.0.1:<puerto> es el
proxy endurecido, o el relé abierto de antes?

    python3 proxy-probe.py [--feedback] [puerto]        (por defecto 8643)
    → sale con 0 si pasa y con 1 si no

install-proxy.sh la corre EN el servidor nada más reiniciar elffuss-proxy, y
si no pasa vuelve al backend anterior o para el servicio. Sin dependencias,
solo pide cosas que el proxy endurecido rechaza ANTES de conectar a nada, no
escribe nada en el servidor y nunca imprime direcciones.

1. /proxy?url=http://127.0.0.1:1/ → 403 con X-Proxy-Error: forbidden-port.
   El proxy abierto de antes intenta conectar, falla y contesta 502.
2. La dirección pública con la que la máquina sale a internet → 403 con
   X-Proxy-Error: forbidden-destination. Si no, /proxy entra por el nginx de
   esta misma máquina a los demás vhosts. Sin dirección pública propia (detrás
   de NAT) no hay nada que comprobar aquí: esa dirección va a mano en
   ELFFUSS_PROXY_DENY.

Con --feedback (lo que se le pide al backend NUEVO), además:
3. POST /proxy/feedback desde otro origen → 403 con X-Feedback-Error:
   cross-site. Un backend sin esa ruta contesta 404 y no pasa.
4. POST /proxy/feedback de sonda (X-Feedback-Probe: 1, desde loopback y sin
   X-Forwarded-For) → 204 con X-Feedback-Probe: ok. El backend lo comprueba
   todo como con un envío de verdad y mira que podría guardarlo, pero no
   guarda nada; así sale también una carpeta en la que el servicio no puede
   escribir.
"""
import http.client
import ipaddress
import socket
import sys
import time
import urllib.parse

ARRANQUE_S = 15   # lo que se espera a que el servicio recién reiniciado escuche
# Un aviso válido y sin datos: con X-Feedback-Probe pasa todas las
# comprobaciones de /proxy/feedback y no se guarda.
FEEDBACK_SONDA = (b'{"v":1,"action":"report","rated":null,"app":"chat","build":"probe","model":null,"lang":"en",'
                  b'"anonymizer":"0.0.0","cut":{"dropped":0,"shortened":0},"messages":[{"role":"user","text":"probe"}]}')


def pedir(port, url):
    """GET /proxy?url=… al backend → (estado, X-Proxy-Error). Mientras el
    servicio arranca la conexión se rechaza: se reintenta un rato."""
    path = '/proxy?url=' + urllib.parse.quote(url, safe='')
    hasta = time.monotonic() + ARRANQUE_S
    while True:
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=40)
        try:
            conn.request('GET', path)
            resp = conn.getresponse()
            resp.read()
            return resp.status, resp.getheader('X-Proxy-Error') or ''
        except ConnectionRefusedError:
            if time.monotonic() > hasta:
                raise
            time.sleep(0.5)
        finally:
            conn.close()


def enviar(port, headers, body):
    """POST /proxy/feedback al backend → (estado, X-Feedback-Error, X-Feedback-Probe)."""
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=40)
    try:
        conn.request('POST', '/proxy/feedback', body=body, headers=headers)
        resp = conn.getresponse()
        resp.read()
        return resp.status, resp.getheader('X-Feedback-Error') or '', resp.getheader('X-Feedback-Probe') or ''
    finally:
        conn.close()


def sonda_feedback(port):
    """Las comprobaciones 3 y 4 del principio. → True si pasan."""
    try:
        status, code, _ = enviar(port, {'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site',
                                        'Origin': 'https://probe.invalid'}, b'{}')
    except (OSError, http.client.HTTPException) as e:
        print('✗ sonda: /proxy/feedback no contesta (%s)' % type(e).__name__)
        return False
    if (status, code) != (403, 'cross-site'):
        print('✗ sonda: /proxy/feedback desde otro origen da %d %s y tenía que dar 403 cross-site:'
              ' el backend no tiene /proxy/feedback, o no mira quién llama' % (status, code or '(sin X-Feedback-Error)'))
        return False
    print('✓ sonda: /proxy/feedback rechaza otros orígenes (403 cross-site)')
    try:
        status, code, probe = enviar(port, {'Content-Type': 'application/json', 'X-Feedback-Probe': '1'},
                                     FEEDBACK_SONDA)
    except (OSError, http.client.HTTPException) as e:
        print('✗ sonda: /proxy/feedback no contesta a la sonda (%s)' % type(e).__name__)
        return False
    if (status, probe) != (204, 'ok'):
        print('✗ sonda: /proxy/feedback de sonda da %d %s y tenía que dar 204: el backend no puede guardar'
              ' (500 storage: la carpeta de ELFFUSS_FEEDBACK) o no tiene el modo sonda'
              % (status, code or '(sin X-Feedback-Error)'))
        return False
    print('✓ sonda: /proxy/feedback lo comprueba todo y podría guardar (204, sin escribir nada)')
    return True


def salidas_publicas():
    """La dirección de salida a internet de cada familia, si es pública. Un
    connect() UDP elige ruta y origen sin mandar ningún paquete."""
    found = []
    for family, probe, fmt in ((socket.AF_INET, ('192.0.2.1', 9), 'http://%s/'),
                               (socket.AF_INET6, ('2001:db8::1', 9, 0, 0), 'http://[%s]/')):
        try:
            with socket.socket(family, socket.SOCK_DGRAM) as s:
                s.connect(probe)
                ip = ipaddress.ip_address(s.getsockname()[0].split('%', 1)[0])
        except (OSError, ValueError):
            continue
        if ip.is_global:
            found.append(('IPv%d' % ip.version, fmt % ip))
    return found


def main(argv):
    args = list(argv[1:])
    feedback = '--feedback' in args
    if feedback:
        args.remove('--feedback')
    port = int(args[0]) if args else 8643
    try:
        status, code = pedir(port, 'http://127.0.0.1:1/')
    except OSError as e:
        print('✗ sonda: no contesta nada en 127.0.0.1:%d (%s)' % (port, type(e).__name__))
        return 1
    if (status, code) != (403, 'forbidden-port'):
        # Lo de abajo haría que un relé abierto pidiera la IP propia: no se sigue.
        print('✗ sonda: /proxy hacia 127.0.0.1:1 da %d %s y tenía que dar 403 forbidden-port:'
              ' el backend NO es el proxy endurecido' % (status, code or '(sin X-Proxy-Error)'))
        return 1
    print('✓ sonda: puertos y loopback rechazados (403 forbidden-port)')
    ok = True
    propias = salidas_publicas()
    for familia, url in propias:
        status, code = pedir(port, url)
        if (status, code) == (403, 'forbidden-destination'):
            print('✓ sonda: la dirección pública propia (%s) se rechaza' % familia)
        else:
            print('✗ sonda: la dirección pública propia (%s) da %d %s y tenía que dar 403 forbidden-destination'
                  % (familia, status, code or '(sin X-Proxy-Error)'))
            ok = False
    if not propias:
        print('· sonda: la máquina no sale a internet con una dirección pública propia; si tiene una por NAT,'
              ' va en ELFFUSS_PROXY_DENY')
    if feedback and not sonda_feedback(port):
        ok = False
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv))
