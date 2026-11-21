#!/usr/bin/env python3
"""Pruebas de server/install-proxy.sh y server/proxy-probe.py: el backend de
/proxy solo se queda puesto si pasa la sonda; si no, se vuelve al anterior, y
si tampoco hay uno que pase, el servicio se para.

El backend nuevo pasa además la sonda de /proxy/feedback (--feedback); para
volver al anterior basta la de /proxy, porque el que hay hoy en el servidor no
tiene /proxy/feedback (aquí, un envoltorio que lo quita).

Con un backend con /proxy/feedback en marcha, el install-proxy.sh de cualquier
rama de Claw de antes (tests/fixtures/install-proxy-before-feedback.sh, byte a
byte) no puede cambiarlo por uno sin esa ruta; volver a uno así es a propósito,
con --sin-feedback.

Sin red ni systemd: el «servicio» es un proceso local en un puerto libre, y
ELFFUSS_PROXY_RESTART/STOP lo reinician y lo paran. Las peticiones de la sonda
las rechaza el proxy endurecido antes de conectar a nada, y la de
/proxy/feedback no escribe nada.

    python3 tests/test_install_proxy.py
"""
import hashlib
import http.client
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVE = ROOT / 'server' / 'serve.py'
PROBE = ROOT / 'server' / 'proxy-probe.py'
INSTALL = ROOT / 'server' / 'install-proxy.sh'
# El install-proxy.sh de 4acd2aa, el mismo en todas las ramas de Claw sin
# feat/feedback-endpoint: lo que correría el deploy.sh de cualquiera de ellas.
OLD_INSTALL = ROOT / 'tests' / 'fixtures' / 'install-proxy-before-feedback.sh'
OLD_INSTALL_SHA256 = 'ba71cae7aa62d7bb301481b14a49d2c04ae694142d711febc36ff970345a4108'
AS_ROOT = hasattr(os, 'geteuid') and os.geteuid() == 0   # root escribe aunque el fichero sea de solo lectura

# El relé abierto de antes, en pequeño: intenta traer la url y, como
# 127.0.0.1:1 no contesta, responde 502. Es lo que la sonda tiene que parar.
OPEN_RELAY = textwrap.dedent('''\
    import http.server, socketserver, sys
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_error(502, 'proxy: connection refused')
        def log_message(self, *a):
            pass
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(('127.0.0.1', int(sys.argv[1])), H) as s:
        s.serve_forever()
''')

# El backend de hoy en producción, en pequeño: el serve.py endurecido entero
# pero sin /proxy/feedback, que da 404 como antes de existir.
NO_FEEDBACK = textwrap.dedent('''\
    import importlib.util, sys
    from pathlib import Path
    spec = importlib.util.spec_from_file_location('serve_full', str(Path(__file__).resolve().parent / 'serve_full.py'))
    serve = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(serve)
    del serve.Handler.feedback
    full_post = serve.Handler.do_POST
    def do_POST(self):
        if self.path == '/proxy/feedback':
            return self.send_error(404)
        return full_post(self)
    serve.Handler.do_POST = do_POST
    serve.main(sys.argv)
''')

# ELFFUSS_TEST_FEEDBACK: para la prueba de una carpeta en la que no se puede escribir.
RESTART = textwrap.dedent('''\
    cd "$(dirname "$0")"
    if [ -f pid ]; then
      p=$(cat pid); kill "$p" 2>/dev/null || true
      for _ in $(seq 200); do kill -0 "$p" 2>/dev/null || break; sleep 0.05; done
      rm -f pid
    fi
    PYTHONDONTWRITEBYTECODE=1 ELFFUSS_BIND=127.0.0.1 ELFFUSS_REPORTS="$PWD/reports.jsonl" \\
      ELFFUSS_FEEDBACK="${{ELFFUSS_TEST_FEEDBACK:-$PWD/feedback.jsonl}}" \\
      nohup python3 serve.py {port} </dev/null >>service.log 2>&1 &
    echo $! > pid
''')

STOP = textwrap.dedent('''\
    cd "$(dirname "$0")"
    if [ -f pid ]; then
      p=$(cat pid); kill "$p" 2>/dev/null || true
      for _ in $(seq 200); do kill -0 "$p" 2>/dev/null || break; sleep 0.05; done
      rm -f pid
    fi
''')


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class InstallProxy(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix='elffuss-proxy-'))
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.port = free_port()
        (self.dir / 'restart.sh').write_text(RESTART.format(port=self.port), encoding='utf-8')
        (self.dir / 'stop.sh').write_text(STOP, encoding='utf-8')
        shutil.copy(PROBE, self.dir / 'proxy-probe.py')
        self.addCleanup(self.stop)   # nada de lo que arranca la prueba sigue vivo al acabar
        self.env = dict(os.environ, ELFFUSS_PROXYDIR=str(self.dir), ELFFUSS_PROXY_PORT=str(self.port),
                        ELFFUSS_PROXY_RESTART='bash %s' % (self.dir / 'restart.sh'),
                        ELFFUSS_PROXY_STOP='bash %s' % (self.dir / 'stop.sh'),
                        PYTHONDONTWRITEBYTECODE='1')

    def stop(self):
        subprocess.run(['bash', str(self.dir / 'stop.sh')], check=False)

    def put(self, name, hardened):
        if hardened:
            shutil.copy(SERVE, self.dir / name)
        else:
            (self.dir / name).write_text(OPEN_RELAY, encoding='utf-8')

    def put_without_feedback(self, name):
        """El backend de hoy en producción: endurecido, pero sin /proxy/feedback."""
        shutil.copy(SERVE, self.dir / 'serve_full.py')
        (self.dir / name).write_text(NO_FEEDBACK, encoding='utf-8')

    def install(self, *args):
        return subprocess.run(['bash', str(INSTALL), *args], env=self.env, capture_output=True, text=True,
                              timeout=120)

    def old_install(self):
        """El instalador de una rama de antes de /proxy/feedback, con lo que le da deploy.sh."""
        return subprocess.run(['bash', str(OLD_INSTALL)], env=self.env, capture_output=True, text=True, timeout=120)

    def locked(self):
        """¿Está echado el cerrojo contra los instaladores de antes (serve.py.prev de solo lectura)?"""
        prev = self.dir / 'serve.py.prev'
        return prev.exists() and not os.access(prev, os.W_OK)

    def pid(self):
        return (self.dir / 'pid').read_text(encoding='utf-8')

    def answer(self):
        """Lo que contesta ahora el «servicio» a la petición de la sonda, o None."""
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        try:
            conn.request('GET', '/proxy?url=http%3A%2F%2F127.0.0.1%3A1%2F')
            resp = conn.getresponse()
            resp.read()
            return resp.status, resp.getheader('X-Proxy-Error')
        except OSError:
            return None
        finally:
            conn.close()

    def feedback_answer(self):
        """Lo que contesta el «servicio» a un POST de otro origen a /proxy/feedback, o None."""
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        try:
            conn.request('POST', '/proxy/feedback', body=b'{}',
                         headers={'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site'})
            resp = conn.getresponse()
            resp.read()
            return resp.status, resp.getheader('X-Feedback-Error')
        except OSError:
            return None
        finally:
            conn.close()

    def test_a_backend_that_passes_the_probe_is_installed(self):
        self.put('serve.py.new', hardened=True)
        run = self.install()
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn('✓ sonda', run.stdout)
        self.assertIn('✓ sonda: /proxy/feedback rechaza otros orígenes', run.stdout)
        self.assertIn('✓ sonda: /proxy/feedback lo comprueba todo', run.stdout)
        self.assertEqual((self.dir / 'serve.py').read_bytes(), SERVE.read_bytes())
        self.assertFalse((self.dir / 'serve.py.new').exists())
        self.assertEqual(self.answer(), (403, 'forbidden-port'))
        self.assertEqual(self.feedback_answer(), (403, 'cross-site'))
        self.assertFalse((self.dir / 'feedback.jsonl').exists(), 'la sonda no escribe nada')

    def test_the_open_relay_is_rolled_back_to_the_previous_backend(self):
        self.put('serve.py', hardened=True)
        subprocess.run(['bash', str(self.dir / 'restart.sh')], check=True)   # el servicio, en marcha
        self.put('serve.py.new', hardened=False)
        run = self.install()
        self.assertEqual(run.returncode, 1, 'un backend que no pasa es un despliegue fallido')
        self.assertIn('NO pasa la sonda', run.stderr)
        self.assertIn('vuelto al backend anterior', run.stderr)
        self.assertEqual((self.dir / 'serve.py').read_bytes(), SERVE.read_bytes())
        self.assertEqual(self.answer(), (403, 'forbidden-port'), 'lo que queda escuchando es el endurecido')

    def test_with_nothing_that_passes_the_service_is_stopped_and_the_file_set_aside(self):
        self.put('serve.py.new', hardened=False)
        run = self.install()
        self.assertEqual(run.returncode, 1)
        self.assertIn('PARADO', run.stderr)
        self.assertFalse((self.dir / 'serve.py').exists(), 'un reinicio no puede levantar el relé abierto')
        self.assertTrue((self.dir / 'serve.py.rechazado').exists())
        self.assertIsNone(self.answer(), 'no queda nada escuchando')

    def test_a_previous_backend_that_also_fails_is_not_kept_running(self):
        self.put('serve.py', hardened=False)
        self.put('serve.py.new', hardened=False)
        run = self.install()
        self.assertEqual(run.returncode, 1)
        self.assertIn('PARADO', run.stderr)
        self.assertIsNone(self.answer())

    def test_nothing_is_touched_without_a_new_file_or_the_probe(self):
        self.put('serve.py', hardened=True)
        run = self.install()
        self.assertEqual(run.returncode, 1)
        self.assertIn('serve.py.new', run.stderr)
        self.put('serve.py.new', hardened=False)
        (self.dir / 'proxy-probe.py').unlink()
        run = self.install()
        self.assertEqual(run.returncode, 1)
        self.assertIn('sin sonda no se instala', run.stderr)
        self.assertEqual((self.dir / 'serve.py').read_bytes(), SERVE.read_bytes())
        self.assertTrue((self.dir / 'serve.py.new').exists())
        self.assertIsNone(self.answer(), 'no se reinició nada')

    def test_a_new_backend_without_feedback_is_rolled_back(self):
        self.put('serve.py', hardened=True)
        subprocess.run(['bash', str(self.dir / 'restart.sh')], check=True)   # el servicio, en marcha
        self.put_without_feedback('serve.py.new')
        run = self.install()
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn('✗ sonda: /proxy/feedback desde otro origen da 404', run.stdout)
        self.assertIn('vuelto al backend anterior', run.stderr)
        self.assertEqual((self.dir / 'serve.py').read_bytes(), SERVE.read_bytes())
        self.assertEqual(self.answer(), (403, 'forbidden-port'))
        self.assertEqual(self.feedback_answer(), (403, 'cross-site'), 'sigue el que tiene /proxy/feedback')

    def test_first_rollout_over_a_backend_without_feedback(self):
        # Como hoy en producción: el anterior no tiene /proxy/feedback.
        self.put_without_feedback('serve.py')
        self.put('serve.py.new', hardened=True)
        run = self.install()
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual((self.dir / 'serve.py').read_bytes(), SERVE.read_bytes())
        self.assertEqual((self.dir / 'serve.py.prev').read_text(encoding='utf-8'), NO_FEEDBACK)
        self.assertEqual(self.feedback_answer(), (403, 'cross-site'))

    def test_first_rollout_failure_falls_back_without_stopping_the_service(self):
        # Si la vuelta atrás pidiera también /proxy/feedback, el anterior (sin
        # esa ruta) no pasaría y se pararía el servicio entero, /proxy incluido.
        self.put_without_feedback('serve.py')
        self.put('serve.py.new', hardened=False)
        run = self.install()
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn('vuelto al backend anterior', run.stderr)
        self.assertNotIn('PARADO', run.stderr)
        self.assertEqual((self.dir / 'serve.py').read_text(encoding='utf-8'), NO_FEEDBACK)
        self.assertEqual(self.answer(), (403, 'forbidden-port'), 'el servicio sigue en marcha')
        self.assertEqual(self.feedback_answer(), (404, None))
        # Lo que corre no tiene /proxy/feedback: nada que proteger, sin cerrojo.
        self.assertFalse(self.locked())
        self.assertFalse((self.dir / 'serve.py.prev.LEEME').exists())

    def test_a_feedback_folder_the_service_cannot_write_fails_the_probe(self):
        (self.dir / 'bloqueo').write_text('un fichero, no una carpeta', encoding='utf-8')
        self.env['ELFFUSS_TEST_FEEDBACK'] = str(self.dir / 'bloqueo' / 'feedback.jsonl')
        self.put_without_feedback('serve.py')
        self.put('serve.py.new', hardened=True)
        run = self.install()
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn('✗ sonda: /proxy/feedback de sonda da 500 storage', run.stdout)
        self.assertIn('vuelto al backend anterior', run.stderr)
        self.assertEqual((self.dir / 'serve.py').read_text(encoding='utf-8'), NO_FEEDBACK)
        self.assertEqual(self.answer(), (403, 'forbidden-port'))

    def first_rollout(self):
        """Como el primer despliegue de /proxy/feedback: sobre el backend de hoy, sin esa ruta."""
        self.put_without_feedback('serve.py')
        subprocess.run(['bash', str(self.dir / 'restart.sh')], check=True)   # el servicio, en marcha
        self.put('serve.py.new', hardened=True)
        run = self.install()
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(self.feedback_answer(), (403, 'cross-site'))

    def test_the_old_installer_is_the_one_every_branch_before_feedback_has(self):
        self.assertEqual(hashlib.sha256(OLD_INSTALL.read_bytes()).hexdigest(), OLD_INSTALL_SHA256)

    @unittest.skipIf(AS_ROOT, 'root escribe aunque el fichero sea de solo lectura')
    def test_an_installer_from_before_feedback_cannot_drop_the_route(self):
        # deploy.sh desde cualquier otra rama de Claw sube su serve.py, sin
        # /proxy/feedback, y su install-proxy.sh, que solo pide la sonda de
        # /proxy: sin el cerrojo lo instalaba, decía que todo bien, y el chat
        # se quedaba sin valoraciones sin que nadie se enterase.
        self.first_rollout()
        self.assertTrue(self.locked())
        running, pid = (self.dir / 'serve.py').read_bytes(), self.pid()
        self.put_without_feedback('serve.py.new')
        old = self.old_install()
        self.assertNotEqual(old.returncode, 0, 'deploy.sh avisa: «el backend de /proxy NO» se ha desplegado')
        self.assertIn('serve.py.prev', old.stderr)
        self.assertEqual((self.dir / 'serve.py').read_bytes(), running, 'ni lo toca')
        self.assertEqual(self.pid(), pid, 'ni reinicia')
        self.assertEqual(self.feedback_answer(), (403, 'cross-site'), '/proxy/feedback sigue ahí')
        self.assertEqual(self.answer(), (403, 'forbidden-port'))
        self.assertIn('feat/feedback-endpoint', (self.dir / 'serve.py.prev.LEEME').read_text(encoding='utf-8'))
        # El instalador de esta rama sí sigue instalando, y vuelve a echar el cerrojo.
        self.put('serve.py.new', hardened=True)
        run = self.install()
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertTrue(self.locked())

    @unittest.skipIf(AS_ROOT, 'root escribe aunque el fichero sea de solo lectura')
    def test_a_failed_deploy_keeps_the_lock(self):
        self.first_rollout()
        self.put('serve.py.new', hardened=False)   # el relé abierto
        run = self.install()
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn('vuelto al backend anterior', run.stderr)
        self.assertEqual(self.feedback_answer(), (403, 'cross-site'))
        self.assertTrue(self.locked(), 'lo que corre sigue teniendo /proxy/feedback')
        self.put_without_feedback('serve.py.new')
        self.assertNotEqual(self.old_install().returncode, 0)
        self.assertEqual(self.feedback_answer(), (403, 'cross-site'))

    def test_the_backend_from_before_feedback_is_kept_under_its_own_name(self):
        # serve.py.prev cambia en cada despliegue; la vuelta atrás necesita el de antes de /proxy/feedback.
        self.first_rollout()
        kept = self.dir / 'serve.py.sin-feedback'
        self.assertEqual(kept.read_text(encoding='utf-8'), NO_FEEDBACK)
        self.put('serve.py.new', hardened=True)
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(kept.read_text(encoding='utf-8'), NO_FEEDBACK, 'otro despliegue no lo pisa')

    def test_a_deliberate_rollback_installs_the_backend_without_feedback_and_lifts_the_lock(self):
        # La vuelta atrás de la cabecera de install-proxy.sh, paso 4.
        self.first_rollout()
        shutil.copy2(self.dir / 'serve.py.sin-feedback', self.dir / 'serve.py.new')
        run = self.install('--sin-feedback')
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertNotIn('sonda: /proxy/feedback', run.stdout, 'solo la sonda de /proxy')
        self.assertEqual((self.dir / 'serve.py').read_text(encoding='utf-8'), NO_FEEDBACK)
        self.assertEqual(self.answer(), (403, 'forbidden-port'))
        self.assertEqual(self.feedback_answer(), (404, None))
        self.assertFalse(self.locked())
        self.assertFalse((self.dir / 'serve.py.prev.LEEME').exists())
        # Sin /proxy/feedback en marcha, un instalador de antes vuelve a poder.
        self.put_without_feedback('serve.py.new')
        old = self.old_install()
        self.assertEqual(old.returncode, 0, old.stdout + old.stderr)

    def test_a_deliberate_rollback_that_fails_goes_back_to_feedback_and_keeps_the_lock(self):
        self.first_rollout()
        self.put('serve.py.new', hardened=False)
        run = self.install('--sin-feedback')
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn('vuelto al backend anterior', run.stderr)
        self.assertEqual(self.feedback_answer(), (403, 'cross-site'))
        if not AS_ROOT:
            self.assertTrue(self.locked())

    def test_an_unknown_option_touches_nothing(self):
        self.put('serve.py', hardened=True)
        self.put('serve.py.new', hardened=False)
        run = self.install('--sin-feedbak')
        self.assertEqual(run.returncode, 2)
        self.assertIn('--sin-feedbak', run.stderr)
        self.assertTrue((self.dir / 'serve.py.new').exists())
        self.assertIsNone(self.answer(), 'no se reinició nada')


if __name__ == '__main__':
    unittest.main()
