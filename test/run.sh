set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
S=$(mktemp -d "${TMPDIR:-/tmp}/opencode-capy.XXXXXX")
mkdir -p $S/{home,config/opencode/plugins,data,state,cache,work}
ln -s "$ROOT" $S/config/opencode/plugins/opencode-capy
read CAPY OC <<< $(node -e 'const n=require("node:net");const a=n.createServer(),b=n.createServer();a.listen(0,"127.0.0.1",()=>b.listen(0,"127.0.0.1",()=>{console.log(a.address().port,b.address().port);a.close();b.close()}))')
E=(env -i PATH="$PATH" HOME=$S/home XDG_CONFIG_HOME=$S/config XDG_DATA_HOME=$S/data XDG_STATE_HOME=$S/state XDG_CACHE_HOME=$S/cache TMPDIR=$S/state OPENCODE_SERVER_PASSWORD=test CAPY_BASE_URL=http://127.0.0.1:$CAPY/api/v1)
node $ROOT/test/fake-capy.mjs $CAPY & P1=$!
(cd $S/work && exec "${E[@]}" opencode serve --hostname 127.0.0.1 --port $OC) > $S/serve.log 2>&1 & P2=$!
trap 'kill $P1 $P2 2>/dev/null; wait 2>/dev/null' EXIT
trap 'exit 1' INT TERM HUP PIPE
B=http://127.0.0.1:$OC
api() { curl -s -u opencode:test -H content-type:application/json "$@"; }
for i in $(seq 1 60); do api $B/api/info 2>/dev/null | grep -q version && break; sleep 0.5; done
rpc() { api -d "{\"input\":$2}" $B/api/rpc/capy/$1; }
for i in $(seq 1 60); do rpc sync '{"open":[]}' | grep -q output && break; sleep 0.5; done
source $ROOT/test/$1.sh
echo "logs: $S"
