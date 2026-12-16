"""Exercise the native client with a hidden window and disposable service."""
import os
from pathlib import Path
import subprocess
import threading

from mock_languid import Failure, Handler, Server, Service


class TwoAccounts(Handler):
    """The mock browser approves a second login. Shared names, distinct credentials."""
    def dispatch(self, path, data):
        if self.headers.get('authorization') == 'Bearer mock-rowan':
            method = path.removeprefix('/xrpc/ai.languid.')
            if method == 'approval.list':
                return {'approvals': []}
            if method == 'agent.run':
                self.server.rowan_sends.append(data['prompt'])
            result = self.server.rowan.call(method, data)
            if method == 'session.get':
                result.update(did='did:plc:rowan', handle='rowan.example')
            return result
        result = super().dispatch(path, data)
        if path == '/oauth/login/poll' and result['status'] == 'done':
            result.update(did='did:plc:rowan', handle='rowan.example', token='mock-rowan')
        return result


class RestartingService(Service):
    """Simulate a rollout at startup and a live run changing IDs after a restart."""
    expired_run = False
    week_sends = 0
    week_message = None
    attempts = 0
    recordings = 0

    limit_finished = False
    answers = 0
    rex_opens = 0
    lost_key = None
    confirmed = False

    def call(self, method, data):
        if method == "thread.openRex":
            self.rex_opens += 1
            if self.rex_opens == 3:
                raise Failure("proxy internals", 503, "Unavailable")
        if method == "agent.getRun" and data.get("run") == "limit":
            self.limit_finished = True
            return {"status": "error", "error": "Reached the 40-step limit"}
        if method == "thread.getItems" and data.get("thread") == "3mlimit":
            step = {"what": "List files", "output": "notes.md", "status": "done"}
            tail = {"kind": "reply", "text": "", "steps": 1, "calls": [step]}
            if self.limit_finished:
                tail.update(error="Reached the 40-step limit", errorTone="quiet")
            return {"items": [{"kind": "you", "text": "Check"}, tail], **({} if self.limit_finished else {"run": "limit"})}
        if method == "voice.transcribe":
            if data.get("agent") != "scout" or data.get("seconds") != 1:
                raise Failure("unexpected recording")
            self.recordings += 1
        if method == "session.get":
            self.attempts += 1
            if self.attempts == 1:
                raise Failure("Restarting", 503, "Unavailable")
        if method == "agent.run" and data.get("thread") == "3mweek":
            self.week_sends += 1
            # The first receipt is lost (503). Refuse the automatic retry without a short
            # Retry-After so the outbox still has to retain the message for manual Retry.
            if self.week_sends == 1:
                self.week_message = data["clientMessageId"]
            elif data["clientMessageId"] != self.week_message:
                raise Failure("Retry changed the message ID")
            if self.week_sends == 2:
                raise Failure("Try again later", 429, "PdsRateLimited")
        if method == "approval.answer":
            self.answers += 1
            if self.answers == 2:
                super().call(method, data)
            raise Failure("UND_ERR_SOCKET error", 500, "InternalServerError")
        if method == "agent.run" and data.get("prompt") == "after receipt" and not self.confirmed:
            raise Failure("sent the follow-up before confirmation")
        result = super().call(method, data)
        if method == "agent.run" and data.get("prompt") == "lost receipt":
            self.lost_key = data["clientMessageId"]
            raise Failure("Try again later", 429, "PdsRateLimited")
        if method == "thread.getItems" and self.lost_key:
            self.confirmed |= any(m.get("clientMessageId") == self.lost_key for m in result["items"])
        if method == "thread.getItems" and data.get("thread") == "3mweek":
            # Older hosts don't echo keys; exercise manual same-ID retry too.
            result["items"] = [{k: v for k, v in m.items() if k != "clientMessageId"} for m in result["items"]]
        if method == "thread.getItems" and data.get("thread") == "3mweek" and result.get("run") and not self.expired_run:
            self.expired_run = True
            return {**result, "run": "before-restart"}
        return result


def main():
    desktop = Path(__file__).resolve().parents[1]
    with Server(0, RestartingService(reply_seconds=12), send_delay=.2, items_delay=.05, fail_first_send=True) as server:
        server.RequestHandlerClass = TwoAccounts
        server.rowan = Service()
        server.rowan_sends = []
        server.delays["/xrpc/ai.languid.voice.transcribe"] = .25
        server.delays["/xrpc/ai.languid.thread.openRex"] = .25
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, LANGUID_URL=f"http://127.0.0.1:{server.server_port}",
                       LANGUID_API_KEY="mock-token", LANGUID_AGENT="scout")
            result = subprocess.run(["cargo", "run", "--locked", "--features", "mock-smoke"],
                                    cwd=desktop, env=env, stderr=subprocess.PIPE, text=True, timeout=300)
            print(result.stderr, end="")
            result.check_returncode()
            if not server.service.expired_run or server.service.week_sends != 3:
                raise SystemExit("Expected an expired run, one send, one automatic retry and one explicit Retry")
            if server.service.rex_opens != 4:
                raise SystemExit("Expected one Rex POST per explicit action, including after a 503")
            if server.service.answers != 2:
                raise SystemExit("Expected one approval POST per explicit choice")
            if not server.service.confirmed:
                raise SystemExit("A saved receipt should have released the queued follow-up")
            if server.service.recordings != 2:
                raise SystemExit("Expected exactly two completed recordings and no upload on cancel")
            if server.rowan_sends != ['rowan first', 'rowan second']:
                raise SystemExit('Both queued messages must stay on the second account')
            if server.service.attempts != 2:
                raise SystemExit("Unexpected number of session requests")
            if "ok: simultaneous runs, deduplication, sign-out" not in result.stderr:
                raise SystemExit("Native smoke did not finish")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
