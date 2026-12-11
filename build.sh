#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.clever/bin:$HOME/.local/bin:$PATH"
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

mkdir -p web build

echo "==> [1/4] Type-checking src/game.clvr"
clever check src/game.clvr

echo "==> [2/4] Running CleverLang formal laws"
clever test src/game.clvr --n 100

echo "==> [3/4] Compiling direct Wasm (--direct) -> web/game.wasm"
clever wasm src/game.clvr -o web/game.wasm --direct

echo "==> [4/4] Generating C11 wasm32 fallback -> build/game.c"
clever wasm-c src/game.clvr -o build/game.c

ls -lh web/game.wasm build/game.c
echo "Done!"
