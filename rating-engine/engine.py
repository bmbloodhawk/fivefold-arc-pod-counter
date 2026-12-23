"""Local-only deck analysis. No account identifiers, deck persistence or outbound requests."""
from collections import OrderedDict
from copy import deepcopy
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import unicodedata

import model

VERSION = '2.1.0'


class Unrated(ValueError):
    pass


def key(name):
    return unicodedata.normalize('NFC', name).casefold().replace('’', "'")


def names_for(cards):
    names = {key(name): name for name in cards}
    for name in cards:
        if ' // ' in name:
            names[key(name.split(' // ')[0])] = name
    return names


def parse(text, names, cards):
    if len(text.encode()) > 16384:
        raise Unrated('size')
    lines = text.split('\n')
    if lines[0] != 'Commander':
        raise Unrated('commander')
    entries = []
    main = False
    seen = {}
    for row in lines[1:]:
        if not main and row == 'Deck':
            main = True
            continue
        match = re.fullmatch(r'([1-9]\d{0,2}) ([^\r\n]{1,160})', row)
        if not match:
            raise Unrated('unsupported')
        count = int(match[1])
        name = names.get(key(match[2]))
        if not name:
            raise Unrated('unknown')
        if not main and (count != 1 or len(entries) >= 2):
            raise Unrated('commander')
        typ,_,_,rules,_ = cards[name][:5]
        # Edge of Eternities allows legendary Vehicles and Spacecraft with a P/T box.
        vehicle = ('Vehicle' in typ or 'Spacecraft' in typ) and cards[name][5]
        if not main and not ('Legendary' in typ and ('Creature' in typ or 'Background' in typ or vehicle)
                             or 'can be your commander' in rules):
            raise Unrated('unsupported')
        if name in seen or count > 1:
            if 'Basic' not in typ.split() and 'any number of cards named' not in rules:
                raise Unrated('unsupported')
            if name in seen:
                seen[name]['quantity'] += count
                continue
        seen[name] = dict(name=name, quantity=count, commander=not main)
        entries.append(seen[name])
    if not main or not entries or not entries[0]['commander']:
        raise Unrated('commander')
    if sum(c['quantity'] for c in entries)!=100:
        raise Unrated('size')
    identity = set(''.join(cards[c['name']][4] for c in entries if c['commander']))
    if any(not identity.issuperset(cards[c['name']][4]) for c in entries):
        raise Unrated('unsupported')
    return {'cards': entries}


class Worker:
    STARTUP_SECONDS = 15
    SCORE_SECONDS = 2
    STOP_SECONDS = 0.5
    BACKOFF_SECONDS = 1

    def __init__(self, data, binary):
        self.data = data
        self.binary = binary.resolve()
        self.closed = threading.Event()
        self.guard = threading.Lock()
        self.proc = self.restart = None
        self.delay = self.BACKOFF_SECONDS
        self._start()

    def _start(self):
        env = {k:v for k,v in os.environ.items() if k in ('SYSTEMROOT','SystemRoot','WINDIR','PATH')}
        env['GOMEMLIMIT'] = '260MiB'
        self.proc = subprocess.Popen([str(self.binary)], cwd=self.data, env=env,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL)
        try:
            if self.closed.is_set() or self.read() != 'ready':
                raise RuntimeError('Worker initialization failed')
        except BaseException:
            self._stop()
            raise

    def read(self):
        return self._exchange(None, self.STARTUP_SECONDS)

    def _exchange(self, payload, seconds):
        # Cover a blocked pipe write as well as a missing or partial reply.
        # The watchdog owns this exact process and cannot kill its replacement.
        proc = self.proc
        timeout = threading.Timer(seconds, proc.kill)
        timeout.start()
        try:
            if payload is not None:
                proc.stdin.write(payload)
                proc.stdin.flush()
            line = proc.stdout.readline(8192)
            if not line.endswith(b'\n'):
                raise RuntimeError('Freya offline')
            return json.loads(line)
        finally:
            timeout.cancel()
            timeout.join()

    def _stop(self):
        proc = self.proc
        if proc is None:
            return
        try:
            proc.stdin.close()  # Freya exits on EOF.
        except OSError:
            pass
        try:
            proc.wait(timeout=self.STOP_SECONDS)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=self.STOP_SECONDS)
        proc.stdout.close()
        self.proc = None

    def _recover(self):
        # At most one cold start per failure. Retry failed starts only on
        # later demand. A crash just after ready also increases the backoff.
        delay = self.delay
        self.delay = min(30, delay * 2)
        if self.closed.wait(delay):
            return
        with self.guard:
            if not self.closed.is_set():
                try:
                    self._start()
                except Exception:
                    pass  # Keep subprocess errors and data out of logs.

    def evaluate(self, deck):
        if not self.guard.acquire(blocking=False):
            raise RuntimeError('Freya offline')
        try:
            if self.closed.is_set() or self.restart and self.restart.is_alive():
                raise RuntimeError('Freya offline')
            first = next(c for c in deck['cards'] if c['commander'])
            rows = ['COMMANDER: '+first['name']] + [str(c['quantity'])+' '+c['name'] for c in deck['cards'] if c is not first]
            payload = json.dumps('\n'.join(rows)+'\n',ensure_ascii=False).encode()+b'\n'
            try:
                if self.proc is None:
                    raise RuntimeError('Freya offline')
                result = self._exchange(payload, self.SCORE_SECONDS)
            except Exception:
                self._stop()
                self.restart = threading.Thread(target=self._recover, daemon=True)
                self.restart.start()
                raise RuntimeError('Freya offline') from None
            self.delay = self.BACKOFF_SECONDS
            return result
        finally:
            self.guard.release()

    def close(self):
        self.closed.set()
        # Interrupt a cold start without waiting for its entire deadline.
        # A ready, idle child still gets a clean EOF via _stop.
        if not self.guard.acquire(blocking=False):
            proc = self.proc
            if proc is not None:
                proc.kill()
            self.guard.acquire()
        try:
            self._stop()
        finally:
            self.guard.release()
        if self.restart:
            self.restart.join()


class Engine:
    def __init__(self, data, worker):
        self.worker = worker
        self.cards = model.oracle(data/'oracle.jsonl.gz')
        self.names = names_for(self.cards)
        self.lines = json.loads((data/'lines.json').read_bytes())
        self.cache = OrderedDict()

    def rate(self, text):
        # Content and engine version only. RAM cache holds summaries and opaque keys.
        digest = hashlib.sha256((VERSION+'\0'+text).encode()).digest()
        if digest in self.cache:
            self.cache.move_to_end(digest)
            value = self.cache[digest]
            deck = parse(text,self.names,self.cards) if 'explanation' in value else None
            return self.response(value,deck)
        try:
            deck = parse(text,self.names,self.cards)
            base = self.worker.evaluate(deck)
            if not base:
                raise Unrated('unsupported')
            sim = model.simulate(deck,self.cards,self.lines)
            result = model.score(base,sim)
            value = dict(schema=1,engine=VERSION,power=round(result['power']),
                         interaction=result['interaction'],modeled=result['modeled'],
                         by5=round(100*result['by5']),by8=round(100*result['by8']),
                         confidence='partial' if result['modeled'] else 'limited',
                         explanation=model.explanation(base,result))
        except Unrated as exc:
            deck = None
            value = dict(schema=1, reason=str(exc))
        self.cache[digest] = value
        if len(self.cache)>256:
            self.cache.popitem(last=False)
        return self.response(value,deck)

    @staticmethod
    def response(summary, deck):
        # Names live only in the response. Keep mutable arrays separate from the cache.
        value = deepcopy(summary)
        if deck is not None:
            names = sorted(c['name'] for c in deck['cards'])
            why = value['explanation']
            why['pairs'] = [[names[i],names[j]] for i,j in why['pairs']]
        return value


class Handler(BaseHTTPRequestHandler):
    # Single request at a time. Freya's per-deck state is never shared concurrently.
    timeout = 3

    def log_message(self, *args):
        pass

    def send_json(self, status, result=None):
        data = json.dumps(result).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path != '/v1/rate':
            return self.send_json(404)
        length = self.headers.get('Content-Length','')
        if (not re.fullmatch('[1-9][0-9]{0,4}',length)
                or self.headers.get_content_type()!='application/json' or 'Transfer-Encoding' in self.headers):
            return self.send_json(400)
        # Read the bounded frame before rejecting to avoid a Windows connection reset.
        frame = self.rfile.read(int(length))
        supplied = self.headers.get('Authorization','').encode()
        if not hmac.compare_digest(self.server.auth,supplied):
            return self.send_json(403)
        if len(frame)>35000 or len(frame)!=int(length):
            return self.send_json(400)
        try:
            obj = json.loads(frame.decode('utf8'))
            if (type(obj) is not dict or set(obj)!={'schema','text'} or type(obj['schema']) is not int
                    or obj['schema']!=1 or not isinstance(obj['text'],str)):
                return self.send_json(400)
            obj['text'].encode('utf8')
        except (UnicodeError,ValueError,RecursionError):
            return self.send_json(400)
        try:
            result = self.server.engine.rate(obj['text'])
        except Exception:
            return self.send_json(503)
        self.send_json(200,result)


class LocalServer(HTTPServer):
    def handle_error(self, request, client_address):
        # Never log request bodies or headers.
        pass


def serve():
    token = os.environ.pop('FIVEFOLD_RATING_TOKEN','')
    port = int(os.environ['FIVEFOLD_RATING_PORT'])
    if not re.fullmatch(r'[A-Za-z0-9._~+/=-]{32,512}',token) or not 1<=port<=65535:
        raise ValueError('Invalid local engine settings')
    data = Path(os.environ['FIVEFOLD_RATING_DATA'])
    worker = Worker(data, Path(os.environ['FIVEFOLD_RATING_BINARY']))
    try:
        engine = Engine(data,worker)
        with LocalServer(('127.0.0.1',port),Handler) as server:
            server.engine = engine
            server.auth = ('Bearer '+token).encode()
            print('Fivefold rating',VERSION,'ready',flush=True)
            server.serve_forever()
    finally:
        worker.close()


if __name__=='__main__':
    serve()
