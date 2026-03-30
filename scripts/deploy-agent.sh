#!/usr/bin/env bash
set -euo pipefail

# ============================================================
# AgentCore Runtime のコンテナイメージを手動でデプロイするスクリプト
#
# CDK deploy でもイメージは更新されますが、agent/ のコード変更だけを
# 素早く反映したい場合にこのスクリプトを使います。
#
# Usage:
#   ./scripts/deploy-agent.sh
#
# Prerequisites:
#   - AWS CLI v2
#   - Docker 互換ランタイム (Colima 等)
#   - CDK deploy 済み (cdk-outputs.json から値を取得)
# ============================================================

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
AGENT_DIR="${SCRIPT_DIR}/../agent"
OUTPUTS_FILE="${SCRIPT_DIR}/../cdk-outputs.json"

# cdk-outputs.json から値を取得
if [ ! -f "${OUTPUTS_FILE}" ]; then
  echo "Error: cdk-outputs.json not found. Run 'npx cdk deploy --outputs-file cdk-outputs.json' first."
  exit 1
fi

STACK_NAME=$(jq -r 'keys[0]' "${OUTPUTS_FILE}")
RUNTIME_ID=$(jq -r ".\"${STACK_NAME}\".AgentCoreRuntimeId" "${OUTPUTS_FILE}")
REGION=$(jq -r ".\"${STACK_NAME}\".Region" "${OUTPUTS_FILE}")
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text ${AWS_PROFILE:+--profile $AWS_PROFILE})

ECR_REPO="cdk-hnb659fds-container-assets-${ACCOUNT_ID}-${REGION}"
TAG="local-$(date +%Y%m%d-%H%M%S)"
IMAGE_URI="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com/${ECR_REPO}:${TAG}"

echo "=== ECR Login ==="
aws ecr get-login-password --region "${REGION}" ${AWS_PROFILE:+--profile $AWS_PROFILE} | \
  docker login --username AWS --password-stdin "${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"

echo "=== Build (arm64) ==="
docker buildx build \
  --platform linux/arm64 \
  -t "${IMAGE_URI}" \
  "${AGENT_DIR}" \
  --load

echo "=== Push ==="
docker push "${IMAGE_URI}"

echo "=== Update AgentCore Runtime ==="
aws bedrock-agentcore-control update-agent-runtime \
  --region "${REGION}" \
  ${AWS_PROFILE:+--profile $AWS_PROFILE} \
  --agent-runtime-id "${RUNTIME_ID}" \
  --agent-runtime-artifact "containerUri=${IMAGE_URI}" \
  --network-configuration '{"networkMode":"PUBLIC"}'

echo ""
echo "=== Done ==="
echo "Image: ${IMAGE_URI}"
echo "Runtime: ${RUNTIME_ID}"
