api -d '{"key":"capy_fake"}' $B/api/integration/capy/connect/key; sleep 1
APP=/Applications/OpenCode.app/Contents/MacOS/OpenCode
[ -n "${EXTERNAL:-}" ] && ( sleep 3; curl -s -o /dev/null "http://127.0.0.1:$CAPY/_external?$EXTERNAL" ) &
"${E[@]}" $APP --live --tab-layout vertical --server $B --plugin-dir $ROOT/gui --realtime --snap $S/app.png --tree $S/app.json --at ${AT:-20} --size 1300x820 --theme dark ${SCRIPT:+--script} ${SCRIPT:+$SCRIPT} > $S/app.log 2>&1 & I=$!
( sleep 90; kill $I 2>/dev/null ) & W=$!
wait $I; kill $W 2>/dev/null
grep -v "^rune:" $S/app.log | head -12
jq -r '.elements[]|select(.text!=null and .rect[0]<246)|.text' $S/app.json | awk '!s[$0]++' | head -40
[ -n "${OUT:-}" ] && cp $S/app.png $OUT.png && cp $S/app.json $OUT.json
api $B/api/session | jq -c '[.data[]|[.id,.parentID,.title]]'
