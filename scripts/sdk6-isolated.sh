#!/bin/bash
set -euo pipefail
sdk=$(cd "$(dirname "$0")/.." && pwd)
cd "$sdk/../milimili/backend"
export PATH="$PWD/.venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHON_DOTENV_DISABLED=1
export COMPOSE_PROJECT_NAME="sdk6-$(uuidgen | tr A-Z a-z)"
export COMPOSE_FILE="$PWD/../infrastructure/compose.yaml:$PWD/../infrastructure/compose.test.yaml"
export COMPOSE_ENV_FILES=/dev/null
export POSTGRES_PASSWORD=$(openssl rand -hex 24)
export NATS_TOKEN=lab_$(openssl rand -hex 32)
export MILIMILI_ALICE_PASSWORD=$(openssl rand -hex 24)
export MILIMILI_BOB_PASSWORD=$(openssl rand -hex 24)
private=$(mktemp -d /private/tmp/sdk6-isolated.XXXXXXXX)
export ALLOW_LOCAL_HTTP=1 CHAT_KEY_FILE="$private/chat.key" RESOURCE_ROOT=""
export SDK_PORT=$(python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:$SDK_PORT
cleanup(){
 if [[ -n ${pid:-} ]]; then kill "$pid" || true; wait "$pid" || true; fi
 docker compose down -v
 rm -rf "$private"
}
trap cleanup EXIT
docker compose up -d postgres nats
addr=$(docker compose port postgres 5432)
broker=$(docker compose port nats 4222)
[[ "$addr" == 127.0.0.1:* && "$broker" == 127.0.0.1:* ]]
export DATABASE_URL="postgresql+psycopg://milimili:$POSTGRES_PASSWORD@$addr/milimili"
export NATS_URL="nats://$broker"
for attempt in {1..60}; do
 if docker compose exec -T postgres pg_isready -U milimili >/dev/null; then break; fi
 sleep 1
done
python -m alembic upgrade head
python -m scripts.seed_roles
python -m scripts.init_chat_key
python - <<'PY'
import asyncio, os
from app.core.security import hash_password
from app.db.session import AsyncSessionLocal,engine
from app.models.user import User
from main import app
async def seed():
    async with AsyncSessionLocal.begin() as db:
        for name in ("alice","bob"):
            password=os.environ["MILIMILI_"+name.upper()+"_PASSWORD"]
            db.add(User(username="test_"+name,display_name=name,role="member",password_hash=hash_password(password)))
    await engine.dispose()
asyncio.run(seed())
PY
for protocol in 3 4; do
 if [[ "$protocol" == 4 ]]; then export RESOURCE_ROOT="$private/files"; mkdir -m 700 "$RESOURCE_ROOT"; fi
 port=$(python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
 export SDK_SERVER="http://127.0.0.1:$port" MILIMILI_BASE_URL="http://127.0.0.1:$port/"
 python -m uvicorn main:socket_app --host 127.0.0.1 --port "$port" --log-level warning &
 pid=$!
 for attempt in {1..60}; do
   kill -0 "$pid"
   if curl -s -o /dev/null "$SDK_SERVER/"; then break; fi
   sleep 1
 done
 SDK_PROTOCOL="$protocol" node "$sdk/typescript/examples/interaction.mjs"
 if [[ "$protocol" == 4 ]]; then
   if [[ "${SDK_KEYCHAIN_LOGIN:-}" == 1 ]]; then node "$sdk/scripts/sdk6-keychain.mjs"; fi
   node "$sdk/scripts/sdk5-resources.mjs"
   node "$sdk/scripts/sdk5-fault-injection.mjs"
 fi
 kill "$pid"
 wait "$pid" || [[ $? == 143 ]]
 unset pid
done
