"""CLI entry point: read an immutable render request from stdin and emit a result."""

from __future__ import annotations

import argparse
import json
import sys
import threading
from uuid import UUID

from pydantic import ValidationError

from .models import RenderRequest
from .renderer import RenderError, render


def main() -> int:
    parser = argparse.ArgumentParser(prog="reelforge-worker")
    subcommands = parser.add_subparsers(dest="command", required=True)
    render_parser = subcommands.add_parser("render", help="Render a request read from stdin")
    render_parser.add_argument("--job-id", required=True, type=UUID)
    arguments = parser.parse_args()
    if arguments.command == "render":
        try:
            payload = sys.stdin.buffer.read(2 * 1024 * 1024 + 1)
            if len(payload) > 2 * 1024 * 1024:
                raise ValueError("Render request exceeds the 2 MiB limit")
            request = RenderRequest.model_validate_json(payload)
            result = render(
                arguments.job_id, request, lambda _state, _value: None, threading.Event()
            )
            print(json.dumps({"jobId": str(arguments.job_id), "status": "COMPLETED", **result}))
            return 0
        except (ValidationError, ValueError, RenderError) as error:
            code = error.code if isinstance(error, RenderError) else "INVALID_RENDER"
            print(
                json.dumps({"status": "FAILED", "error": {"code": code, "message": str(error)}}),
                file=sys.stderr,
            )
            return 2
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
