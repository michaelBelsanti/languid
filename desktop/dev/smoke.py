"""Exercise the native client with a hidden window and disposable service."""
import os
from pathlib import Path
import subprocess
import threading

from mock_languid import Failure, Server, Service


class RestartingService(Service):
    """Simulate a host rollout at startup, before any polling timer can run."""
    attempts = 0

    def call(self, method, data):
        if method == "session.get":
            self.attempts += 1
            if self.attempts == 1:
                raise Failure("Restarting", 503, "Unavailable")
        return super().call(method, data)


def main():
    desktop = Path(__file__).resolve().parents[1]
    with Server(0, RestartingService(reply_seconds=12), send_delay=.2, items_delay=.05, fail_first_send=True) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, LANGUID_URL=f"http://127.0.0.1:{server.server_port}",
                       LANGUID_API_KEY="mock-token", LANGUID_AGENT="scout")
            result = subprocess.run(["cargo", "run", "--locked", "--features", "mock-smoke"],
                                    cwd=desktop, env=env, stderr=subprocess.PIPE, text=True, timeout=300)
            print(result.stderr, end="")
            result.check_returncode()
            if server.service.attempts != 2:
                raise SystemExit("Unexpected number of session requests")
            if "ok: simultaneous runs, deduplication, sign-out" not in result.stderr:
                raise SystemExit("Native smoke did not finish")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
