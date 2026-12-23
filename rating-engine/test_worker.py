"""Exercise the pipe protocol with disposable local subprocesses only."""
from pathlib import Path
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

import engine

DECK = {'cards': [{'name': 'Fixture', 'quantity': 1, 'commander': True}]}
READY = 'print(\'"ready"\', flush=True)\n'
STALL = 'import time; time.sleep(60)\n'
NORMAL = READY + 'for line in sys.stdin: print(\'{"score":17}\', flush=True)\n'


class WorkerTests(unittest.TestCase):
    def fixture(self, *scripts):
        self.children = []
        popen = subprocess.Popen

        def launch(command, **opts):
            if self.children:
                self.assertIsNotNone(self.children[-1].returncode)
            child = popen([sys.executable, '-I', '-u', '-c', 'import sys\n'+scripts[len(self.children)]], **opts)
            self.children.append(child)
            return child

        for mock in [patch.object(engine.subprocess, 'Popen', launch),
                     patch.multiple(engine.Worker, STARTUP_SECONDS=0.8, SCORE_SECONDS=0.25,
                                    BACKOFF_SECONDS=0.1, STOP_SECONDS=0.2)]:
            mock.start()
            self.addCleanup(mock.stop)
        worker = engine.Worker(Path.cwd(), Path('fixture'))
        self.addCleanup(worker.close)
        return worker

    def test_boot_timeout_reaps_partial_handshake(self):
        start = time.monotonic()
        with self.assertRaisesRegex(RuntimeError, 'offline'):
            self.fixture('print("partial", end="", flush=True)\n'+STALL)
        self.assertLess(time.monotonic()-start, 3)
        self.assertIsNotNone(self.children[0].returncode)
        self.assertTrue(self.children[0].stdout.closed)

    def test_stall_restarts_once_in_background_and_shutdown_closes_stdin(self):
        worker = self.fixture(READY+'sys.stdin.readline()\n'+STALL, NORMAL)
        with self.assertRaisesRegex(RuntimeError, '^Freya offline$'):
            worker.evaluate(DECK)
        self.assertIsNotNone(self.children[0].returncode)
        worker.restart.join(3)
        self.assertFalse(worker.restart.is_alive())
        self.assertEqual(worker.evaluate(DECK), {'score':17})
        self.assertEqual(len(self.children), 2)
        self.assertEqual(worker.delay, worker.BACKOFF_SECONDS)
        worker.close()
        self.assertEqual(self.children[-1].returncode, 0)
        with self.assertRaisesRegex(RuntimeError, 'offline'):
            worker.evaluate(DECK)

    def test_failed_restart_is_bounded_and_does_not_queue_decks(self):
        worker = self.fixture(READY+'sys.stdin.readline()\n', STALL, NORMAL)
        with self.assertRaises(RuntimeError):
            worker.evaluate(DECK)
        deadline = time.monotonic()+2
        while len(self.children)<2 and time.monotonic()<deadline:
            time.sleep(.01)
        self.assertEqual(len(self.children),2)
        start = time.monotonic()
        for _ in range(10):
            with self.assertRaises(RuntimeError):
                worker.evaluate(DECK)
        self.assertLess(time.monotonic()-start, .3)
        worker.restart.join(3)
        self.assertIsNotNone(self.children[1].returncode)
        self.assertEqual(len(self.children),2)
        self.assertEqual(worker.delay, 2*worker.BACKOFF_SECONDS)
        with self.assertRaises(RuntimeError):
            worker.evaluate(DECK)
        worker.restart.join(3)
        self.assertEqual(worker.evaluate(DECK), {'score':17})

    def test_shutdown_cancels_backoff(self):
        worker = self.fixture(READY+'sys.stdin.readline()\n')
        worker.delay = 30
        with self.assertRaises(RuntimeError):
            worker.evaluate(DECK)
        worker.close()
        self.assertFalse(worker.restart.is_alive())
        self.assertEqual(len(self.children), 1)

    def test_shutdown_interrupts_stalled_cold_start(self):
        worker = self.fixture(READY+'sys.stdin.readline()\n', STALL)
        worker.STARTUP_SECONDS = 5
        with self.assertRaises(RuntimeError):
            worker.evaluate(DECK)
        deadline = time.monotonic()+2
        while worker.proc is None and time.monotonic()<deadline:
            time.sleep(.01)
        self.assertIsNotNone(worker.proc)
        start = time.monotonic()
        worker.close()
        self.assertLess(time.monotonic()-start, 2)
        self.assertFalse(worker.restart.is_alive())
        self.assertIsNotNone(self.children[-1].returncode)
