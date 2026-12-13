"""Exercise the native client with a hidden window and disposable service."""
import os
from pathlib import Path
import subprocess
import threading

from mock_languid import Server, Service


def main():
    desktop = Path(__file__).resolve().parents[1]
    with Server(0, Service(reply_seconds=12), send_delay=.2, items_delay=.05, fail_first_send=True) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, LANGUID_URL=f"http://127.0.0.1:{server.server_port}",
                       LANGUID_API_KEY="mock-token", LANGUID_AGENT="scout")
            result = subprocess.run(["cargo", "run", "--locked", "--features", "mock-smoke"],
                                    cwd=desktop, env=env, stderr=subprocess.PIPE, text=True, timeout=300)
            print(result.stderr, end="")
            result.check_returncode()
            if "ok: simultaneous runs, deduplication, sign-out" not in result.stderr:
                raise SystemExit("Native smoke did not finish")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
