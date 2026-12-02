#!/usr/bin/env bash
# The repo's eval cases (evals/cases: memory, blocks, verbosity, recall) on one model, against this
# checkout's dev stack, as the regression check for a fine-tuned arm. Keys come from the secrets
# source one by one, so the dev stack's own settings aren't overridden by the hosted ones.
#   scripts/blip-ft/regress.sh <provider/model> <out.txt> [trials] [judge]
# A model on an OpenAI-compatible server: set LANGUID_OPENAI_BASE_URL, LANGUID_OPENAI_MODELS and
# LANGUID_OPENAI_API_KEY first, and pass local/<id>.
set -euo pipefail
model=$1 out=$2 trials=${3:-2} judge=${4:-openrouter/deepseek/deepseek-v4-flash}
cd "$(dirname "$0")/../.."
./dev/stack up --quiet
unset LANGUID_HOME
export TOGETHER_API_KEY="$(just secrets get TOGETHER_API_KEY 2>/dev/null)"
export OPENROUTER_API_KEY="$(just secrets get OPENROUTER_API_KEY 2>/dev/null)"
export MODAL_INFERENCE_API_KEY="$(just secrets get MODAL_INFERENCE_API_KEY 2>/dev/null)"
export LANGUID_MODAL_INFERENCE_URL=${LANGUID_MODAL_INFERENCE_URL:-https://cpfiffer--ep-languid-inkling-server.us-west.modal.direct/v1}
# FT_SYSTEM_APPEND: rules added to the eval agent's prompt on the trial copies.
node --env-file=.dev/stack.env scripts/eval.ts --model "$model" --trials "$trials" --judge "$judge" ${FT_SYSTEM_APPEND:+--system-append "$FT_SYSTEM_APPEND"} > "$out" 2>&1 || true
grep -E '^(PASS|FAIL)|pass\^' "$out" | tail -40
