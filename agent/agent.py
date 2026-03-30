"""
Minimal AgentCore agent: runs Claude Code and streams output to AppSync Event API.
"""

import asyncio
import json
import logging
import os
import threading
import time
import urllib.request

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from fastapi import FastAPI, Request

from claude_agent_sdk import query, ClaudeAgentOptions, AssistantMessage, ResultMessage
from claude_agent_sdk.types import TextBlock

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger(__name__)

AWS_REGION = os.environ.get("AWS_REGION", "ap-northeast-1")
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "global.anthropic.claude-sonnet-4-6-v1")
EVENT_API_ENDPOINT = os.environ.get("EVENT_API_HTTP_ENDPOINT", "")

# ---------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------
_task_lock = threading.Lock()
_active_tasks: dict[str, threading.Thread] = {}

app = FastAPI()


# ---------------------------------------------------------------------------
# Credentials helper
# ---------------------------------------------------------------------------
def _get_credentials():
    session = boto3.Session()
    return session.get_credentials().get_frozen_credentials()


def _get_env_with_credentials() -> dict[str, str]:
    """Build env dict with AWS credentials injected for Node.js CLI."""
    env = {
        "CLAUDE_CODE_USE_BEDROCK": "1",
        "AWS_REGION": AWS_REGION,
        "AWS_DEFAULT_REGION": AWS_REGION,
    }
    try:
        creds = _get_credentials()
        if creds.access_key:
            env["AWS_ACCESS_KEY_ID"] = creds.access_key
            env["AWS_SECRET_ACCESS_KEY"] = creds.secret_key
            if creds.token:
                env["AWS_SESSION_TOKEN"] = creds.token
    except Exception as e:
        logger.warning("Could not resolve credentials: %s", e)
    return env


# ---------------------------------------------------------------------------
# Event API publish
# ---------------------------------------------------------------------------
def _publish_event(channel: str, events: list[dict]) -> None:
    """Publish events to AppSync Event API via HTTP POST with SigV4."""
    if not EVENT_API_ENDPOINT:
        return

    credentials = _get_credentials()
    payload = json.dumps({
        "channel": channel,
        "events": [json.dumps(e) for e in events],
    }).encode("utf-8")

    request = AWSRequest(
        method="POST",
        url=EVENT_API_ENDPOINT,
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    SigV4Auth(credentials, "appsync", AWS_REGION).add_auth(request)

    try:
        req = urllib.request.Request(
            EVENT_API_ENDPOINT,
            data=payload,
            headers=dict(request.headers),
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            logger.info("Event published: channel=%s", channel)
    except Exception as exc:
        logger.warning("Failed to publish event: %s", exc)


def _publish_in_background(job_id: str, text: str) -> None:
    """Non-blocking publish via daemon thread."""
    threading.Thread(
        target=lambda jid=job_id, txt=text: _publish_event(
            f"/dialog/{jid}", [{"type": "stream", "text": txt}]
        ),
        daemon=True,
    ).start()


# ---------------------------------------------------------------------------
# Claude Code execution
# ---------------------------------------------------------------------------
async def _run_claude_code(job_id: str, prompt: str) -> None:
    """Run Claude Code and stream TextBlocks to Event API."""
    logger.info("Starting Claude Code: job_id=%s prompt=%s", job_id, prompt[:200])

    _publish_in_background(job_id, f"Starting Claude Code...\n")

    async def _prompt_stream():
        yield {
            "type": "user",
            "session_id": "",
            "message": {"role": "user", "content": prompt},
            "parent_tool_use_id": None,
        }

    options = ClaudeAgentOptions(
        allowed_tools=["Bash", "Read", "Write", "Edit", "Grep", "Glob"],
        permission_mode="acceptEdits",
        model=CLAUDE_MODEL,
        max_turns=50,
        cwd="/tmp",
        system_prompt={"type": "preset", "preset": "claude_code"},
        thinking={"type": "enabled", "budget_tokens": 5000},
        env=_get_env_with_credentials(),
    )

    result_text: list[str] = []
    publish_threads: list[threading.Thread] = []

    def _publish_tracked(job_id: str, text: str) -> None:
        """Publish in background thread and track for join."""
        t = threading.Thread(
            target=lambda jid=job_id, txt=text: _publish_event(
                f"/dialog/{jid}", [{"type": "stream", "text": txt}]
            ),
            daemon=True,
        )
        publish_threads.append(t)
        t.start()

    try:
        async for message in query(prompt=_prompt_stream(), options=options):
            logger.info("Message type: %s", type(message).__name__)
            if isinstance(message, AssistantMessage):
                for block in message.content:
                    block_type = type(block).__name__
                    logger.info("Block type: %s", block_type)
                    if isinstance(block, TextBlock):
                        result_text.append(block.text)
                        logger.info("TextBlock: %s", block.text[:200])
                        _publish_tracked(job_id, block.text)
                    elif block_type == "ThinkingBlock":
                        _publish_tracked(job_id, "thinking...\n")

            elif isinstance(message, ResultMessage):
                logger.info("Claude Code completed: session_id=%s is_error=%s", message.session_id, getattr(message, 'is_error', None))

    except Exception as exc:
        import traceback
        logger.error("Claude Code error: %s\n%s", exc, traceback.format_exc())
        _publish_tracked(job_id, f"\n[Error] {exc}\n")

    # 全ての publish スレッドの完了を待ってから complete を送る
    for t in publish_threads:
        t.join(timeout=10)

    _publish_event(
        f"/dialog/{job_id}",
        [{"type": "complete", "text": "".join(result_text)}],
    )
    logger.info("Job completed: job_id=%s", job_id)


def _run_job_in_background(payload: dict) -> None:
    """Run the async job in a new event loop (called from threading.Thread)."""
    job_id = payload.get("job_id", "unknown")
    prompt = payload.get("prompt", "Hello!")
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        loop.run_until_complete(_run_claude_code(job_id, prompt))
    finally:
        loop.close()
        with _task_lock:
            _active_tasks.pop(job_id, None)


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@app.post("/invocations")
async def invoke_agent(request: Request):
    body = await request.json()
    payload = body.get("input", body) if isinstance(body, dict) else body
    job_id = payload.get("job_id", str(int(time.time())))

    thread = threading.Thread(
        target=_run_job_in_background,
        args=(payload,),
        daemon=True,
        name=f"job-{job_id}",
    )
    with _task_lock:
        _active_tasks[job_id] = thread
    thread.start()

    return {
        "output": {
            "job_id": job_id,
            "status": "accepted",
        }
    }


@app.get("/ping")
async def ping():
    with _task_lock:
        busy = any(t.is_alive() for t in _active_tasks.values())
    if busy:
        return {"status": "HealthyBusy", "service": "streaming-sample-agent"}
    return {"status": "Healthy", "service": "streaming-sample-agent"}
