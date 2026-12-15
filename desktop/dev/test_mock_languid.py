"""From desktop: python3 -B -m unittest discover -s dev -p test_mock_languid.py"""

import json
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPConnection
from unittest.mock import patch
from urllib.parse import urlencode

if __package__:
    from . import mock_languid as mock
else:
    import mock_languid as mock


class DesktopMockTest(unittest.TestCase):
    def setUp(self):
        self.now = 1800000000
        self.server = mock.Server(0, mock.Service(clock=lambda: self.now))
        worker = threading.Thread(target=self.server.serve_forever, args=(0.01,))
        worker.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)

    def request(self, method, post=False, code=200, **data):
        path = "/xrpc/ai.languid." + method
        conn = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            headers = {"Authorization": "Bearer mock-token"}
            if post:
                conn.request("POST", path, json.dumps(data), headers)
            else:
                conn.request("GET", path + "?" + urlencode(data), headers=headers)
            res = conn.getresponse()
            body = json.loads(res.read())
            self.assertEqual(res.status, code, body)
            return body
        finally:
            conn.close()

    def send(self, prompt="Hello", agent="scout", **kwargs):
        return self.request("agent.run", post=True, agent=agent, prompt=prompt, via="desktop", **kwargs)

    def items(self, thread, agent="scout"):
        return self.request("thread.getItems", agent=agent, thread=thread)

    def test_open_rex_is_scoped_to_the_thread(self):
        first, second = self.items("3mbuild")["rexJobs"]
        self.assertNotIn("rexJobs", self.items("3mkeep"))
        target = dict(agent="scout", thread="3mbuild", job=first["job"])
        self.request("thread.openRex", code=405, **target)
        self.request("thread.openRex", post=True, code=404, **{**target, "thread": "3mkeep"})
        self.request("thread.openRex", post=True, code=404, **{**target, "agent": "void"})
        opened = self.request("thread.openRex", post=True, **target)
        self.assertEqual(opened["computer"], first["computer"])
        self.assertIn(opened["session"], opened["message"])
        error = self.request("thread.openRex", post=True, code=409, **{**target, "job": second["job"]})
        self.assertEqual(error["message"], "Reconnect lab to open this log.")

    def test_rejoin_and_finish_without_polling(self):
        sent = self.send(images=[{"data": "AA==", "mimeType": "image/png"}])
        key, run = sent["thread"], sent["run"]
        self.assertEqual(sent["accepted"], "started")
        self.assertEqual(self.items(key)["items"][0]["images"], 1)
        self.now += 4
        self.assertEqual(self.items(key)["run"], run)
        poll = self.request("agent.getRun", run=run, since=0)
        self.assertEqual([e["seq"] for e in poll["events"]], list(range(poll["next"])))
        self.assertTrue(poll["partial"])
        self.assertEqual(self.request("agent.getRun", run=run, since=poll["next"])["events"], [])
        self.now += 60
        final = self.items(key)
        self.assertNotIn("run", final)
        self.assertEqual([i["kind"] for i in final["items"]], ["you", "reply"])
        self.assertTrue(final["items"][-1]["text"].startswith(poll["partial"]))
        self.assertEqual(self.request("thread.activity", agent="scout", thread=key), {"run": "", "last": run, "pending": 0})
        done = self.request("agent.getRun", run=run, since=poll["next"])
        self.assertEqual(done["status"], "done")
        self.assertNotIn("partial", done)
        self.assertEqual([e["type"] for e in done["events"]], ["text"])
        self.assertEqual(self.items(key), final)

    def test_lost_receipt_duplicate_queue_and_conflict(self):
        self.server.fail_first_send = True
        self.send(clientMessageId="retry", code=503)
        first = self.send(clientMessageId="retry")
        self.assertEqual(first["accepted"], "duplicate")
        self.now += 3
        retry = self.send(" Hello ", clientMessageId="retry", thread=first["thread"])
        self.assertEqual(retry["message"], first["message"])
        self.assertEqual(retry["since"], self.request("agent.getRun", run=first["run"])["next"])
        self.assertEqual(self.send("Changed", clientMessageId="retry", code=409)["error"], "ClientMessageConflict")
        self.send(clientMessageId="retry", thread="3mbuild", code=409)
        self.send(clientMessageId="", code=400)
        self.send(clientMessageId="x" * 129, code=400)
        joined = self.send("One more thing", thread=first["thread"], clientMessageId="followup")
        self.assertEqual((joined["accepted"], joined["run"], joined["since"]), ("queued", first["run"], retry["since"]))
        self.now += 20
        again = self.send(clientMessageId="retry")
        self.assertEqual(again, {**first, "run": "", "since": 0})
        self.assertEqual([i["text"] for i in self.items(first["thread"])["items"] if i["kind"] == "you"], ["Hello", "One more thing"])

    def test_two_agents_share_neither_runs_nor_settings(self):
        a = self.send(clientMessageId="abc")
        b = self.send(agent="void", clientMessageId="abc")
        self.assertNotEqual(a["run"], b["run"])
        self.now += 2
        self.assertEqual(self.request("thread.list", agent="scout")["threads"][0]["state"], "running")
        self.assertEqual(self.request("thread.activity", agent="void", thread=b["thread"])["run"], b["run"])
        home = self.request("home.get", agent="void")
        self.assertEqual([s["thread"] for s in home["agents"]], [a["thread"], b["thread"]])
        self.assertEqual(home["ideas"][0]["thread"], b["thread"])
        self.request("thread.activity", agent="void", thread=a["thread"], code=404)
        self.send(agent="void", thread=a["thread"], code=400)
        self.request("agent.stopRun", post=True, run=a["run"])
        self.assertEqual(self.items(b["thread"], "void")["run"], b["run"])
        self.assertEqual([s["state"] for s in self.request("home.get", agent="scout")["agents"]], ["done", "running"])
        self.request("agent.setModel", post=True, agent="void", provider="openai", model="gpt-5", reasoning="low")
        self.assertEqual(self.request("model.picker", agent="void")["current"]["id"], "gpt-5")
        self.assertEqual(self.request("model.picker", agent="scout")["current"]["id"], "glm-5.4")

    def test_approval_waits_until_answered(self):
        for approved in (False, True):
            run = self.send(thread="3mweek")["run"]
            self.now += 120
            card, = self.request("approval.list", agent="scout", thread="3mweek")["approvals"]
            self.assertEqual(card["run"], run)
            self.assertEqual(self.request("thread.list", agent="scout")["threads"][0]["state"], "waiting")
            self.assertEqual(self.items("3mweek")["run"], run)
            self.assertNotIn("partial", self.request("agent.getRun", run=run))
            self.request("approval.answer", post=True, agent="void", request=card["uri"], approved=True, code=409)
            self.request("approval.answer", post=True, agent="scout", request=card["uri"], approved=approved)
            self.request("approval.answer", post=True, agent="scout", request=card["uri"], approved=approved, code=409)
            self.now += 3
            self.assertTrue(self.request("agent.getRun", run=run)["partial"])
            self.now += 10
            result = self.request("agent.getRun", run=run)
            self.assertEqual([e["type"] for e in result["events"]], ["tool_call", "approval", "decision", "tool_result", "text"])
            self.assertEqual(result["events"][2]["approved"], approved)
            self.assertNotIn("run", self.items("3mweek"))

    def test_stop_clears_pending_card_and_never_restarts(self):
        run = self.send(thread="3mweek")["run"]
        self.now += 2
        self.assertEqual(self.request("agent.stopRun", post=True, run=run), {"stopped": True})
        self.assertEqual(self.request("agent.stopRun", post=True, run=run), {"stopped": False})
        self.assertFalse(self.request("approval.list", agent="scout", thread="3mweek")["approvals"])
        self.now += 60
        status = self.request("agent.getRun", run=run)
        self.assertTrue(status["stopped"])
        self.assertEqual(status["status"], "done")
        self.assertEqual(self.items("3mweek")["items"][-1]["error"], "Stopped")
        self.request("agent.getRun", run="unknown", code=404)

    def test_slow_and_long_samples(self):
        slow = self.items("3mslow")
        self.assertNotIn("run", slow)
        self.assertEqual(slow["waiting"]["speed"], "slow")
        self.assertEqual(self.request("thread.activity", agent="scout", thread="3mslow")["waiting"], slow["waiting"])
        log = self.items("3mlong")["items"]
        self.assertGreater(len(log), 30)
        self.assertIn("```python", log[-1]["text"])
        self.assertIn("| Reel |", log[-3]["text"])

    @contextmanager
    def delayed(self, method, fn, **kwargs):
        started, release = threading.Event(), threading.Event()
        path = "/xrpc/ai.languid." + method
        self.server.delays[path] = 1

        def wait(_):
            started.set()
            release.wait(5)

        with patch.object(mock, "time") as clock, ThreadPoolExecutor(1) as pool:
            clock.sleep.side_effect = wait
            pending = pool.submit(fn, **kwargs)
            try:
                self.assertTrue(started.wait(3))
                self.server.delays[path] = 0
                yield pending
            finally:
                release.set()

    def test_delayed_snapshot_allows_concurrent_send(self):
        with self.delayed("thread.getItems", self.items, thread="3mbuild") as before:
            sent = self.send(thread="3mbuild")
        self.assertNotIn("run", before.result())
        self.assertEqual(self.items("3mbuild")["run"], sent["run"])

    def test_retry_while_send_receipt_is_in_flight(self):
        with self.delayed("agent.run", self.send, clientMessageId="first") as pending:
            retry = self.send(clientMessageId="first")
            self.assertEqual(retry["accepted"], "duplicate")
            self.assertEqual(len(self.items(retry["thread"])["items"]), 1)
            self.assertEqual(self.send(agent="void", clientMessageId="first")["accepted"], "started")
        self.assertEqual(retry, {**pending.result(), "accepted": "duplicate"})


if __name__ == "__main__":
    unittest.main()
