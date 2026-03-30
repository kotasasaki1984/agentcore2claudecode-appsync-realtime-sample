FROM --platform=linux/arm64 ghcr.io/astral-sh/uv:python3.12-bookworm-slim

ENV UV_SYSTEM_PYTHON=1 \
    UV_COMPILE_BYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DOCKER_CONTAINER=1 \
    CLAUDE_CODE_USE_BEDROCK=1

# Node.js 22 LTS + Claude Code CLI
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl ca-certificates \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get clean && rm -rf /var/lib/apt/lists/* \
    && npm install -g @anthropic-ai/claude-code

# AgentCore required user
RUN useradd -m -u 1000 -s /bin/bash bedrock_agentcore

WORKDIR /app
COPY --chown=bedrock_agentcore:bedrock_agentcore requirements.txt .
RUN uv pip install -r requirements.txt

COPY --chown=bedrock_agentcore:bedrock_agentcore agent.py .

USER bedrock_agentcore
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD curl -f http://localhost:8080/ping || exit 1

CMD ["uv", "run", "uvicorn", "agent:app", "--host", "0.0.0.0", "--port", "8080"]
