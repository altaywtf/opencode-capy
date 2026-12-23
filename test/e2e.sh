api -d '{"key":"capy_fake"}' $B/api/integration/capy/connect/key; sleep 1
FAILED=0
check() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1"; echo "        want: $3"; echo "        got:  $2"; FAILED=1; fi; }
MAIN=ses_jam_01DEMO1; ID=$MAIN; OPEN='[]'
NONE="-"
REPLY="CI is green."

sync() {
  rpc sync "{\"open\":$OPEN${ACTIVE:+,\"active\":\"$ACTIVE\"}${GROUP:+,\"groupBy\":\"$GROUP\"}}" > $S/sync.json
  jq -r '.output.steps[]?|select(.action!="none")|"\(.id) \(.sessionID) \(.action)"' $S/sync.json | while read t s a; do
    rpc transcript "{\"id\":\"$t\"}" | jq -c .output > $S/transcript.json
    [ $a = replace ] && api -X DELETE $B/api/session/$s
    api -d @$S/transcript.json $B/api/experimental/session/import > $S/import.json
    grep -q '"_tag"' $S/import.json && echo "$t $a: $(cut -c1-300 $S/import.json) $(cut -c1-200 $S/transcript.json)" >> $S/import-errors.txt
    rpc imported "{\"id\":\"$t\"}" > $S/imported.json; grep -q '"error"' $S/imported.json && echo "$t: $(cat $S/imported.json)" >> $S/import-errors.txt
  done
  jq -r 'if .output.error then .output.error else ([.output.steps[]?|select(.action!="none")|"\(.id[6:])=\(.action)"]|join(" ")|if .=="" then "-" else . end) end' $S/sync.json
}
idle() { api -m 60 -X POST $B/api/experimental/session/$ID/wait; sleep 0.5; }
messages() { api "$B/api/session/${1:-$ID}/message?limit=100"; }
show() { messages | jq -r '.data|reverse|.[]|select(.type=="user" or .type=="assistant" or .type=="synthetic")|"\(.type): \(.description // .text // ([.content[]?|if .type=="tool" then "[\(.name) \(.state.status)]" else .text end]|join(" | ")))"'; }
links() { messages $1 | jq -r '[.data|reverse|.[].content[]?|select(.name=="subagent")|"\(.state.input.agent):\(.state.input.description)>\(.state.metadata.sessionID // .state.input.sessionID)"]|join(", ")'; }
posts() { curl -s http://127.0.0.1:$CAPY/_posts | jq -c 'map([.text,(.model|if . then "\(.modelId)#\(.reasoningMode // "-")" else "kept" end)]|join(" "))'; }
external() { curl -s -o /dev/null "http://127.0.0.1:$CAPY/_external?$1"; }
field() { api $B/api/session/$1 | jq -r ".data$2"; }
group() { basename "$(field $1 .location.directory)"; }
model() { api $B/api/session/$ID | jq -r '.data.model|"\(.id)#\(.variant // "default")"'; }
prompt() { api -o /dev/null -d "{\"text\":\"$1\"}" $B/api/session/$ID/prompt; }
names() { api -G --data-urlencode "location[directory]=$S/data/opencode-capy/Frontend" $B/api/model | tee $S/models.json | jq -r '[.data[]|select(.providerID=="capy")|"\(.name):\([.variants[].id]|join("/"))"]|sort|join(", ")'; }

echo "-- import"
check "first sync imports threads, crew and subagents" "$(sync)" "DEMO1=import SUB1=import SUB2=import DEMO2=import DEMO3=import"
check "second sync does nothing" "$(sync)" "$NONE"
check "threads sit in their Capy project" "$(group $MAIN) $(group ses_jam_01DEMO2) $(group ses_jam_01DEMO3)" "Frontend Frontend Frontend"
check "subagents nest under their parent" "$(field ses_jam_01SUB1 .parentID) $(field ses_jam_01SUB2 .parentID)" "$MAIN ses_jam_01SUB1"
check "transcript links crew, and subagents older than it" "$(links $MAIN)" "subagent:Read the nightly logs>ses_jam_01SUB1, crew:Fix subtitle offset on TV>ses_jam_01DEMO2"
check "execute rows become the calls they made" "$(messages | jq -r '[.data|reverse|.[].content[]?|.name//empty]|join(" ")')" "subagent bash subagent thread_create message_agent message_agent write write bash read notion__notion-fetch read"
check "crew shows as started, finished subagents as completed" "$(messages | jq -r '[.data|reverse|.[].content[]?|select(.name=="subagent").state.metadata.status]|join(" ")')" "completed running"
check "empty rows are dropped" "$(show | grep -c end_turn)" "0"
check "session shows the thread's model" "$(model)" "anthropic/claude-opus-5-6#default"
check "import returns the project icon" "$(jq -r '.output.icon[0:22]' $S/imported.json)" "data:image/png;base64,"

echo "-- models"
for i in $(seq 1 20); do [ -n "$(names)" ] && break; sleep 0.5; done
check "Capy folder offers Capy models" "$(names)" "Claude Opus 5.6:low/medium/high, GPT-6.1 Terra:none/low/high, Hy4:"
check "Capy folder hides other providers" "$(jq -r '[.data[].providerID]|unique|join(" ")' $S/models.json)" "capy"
check "other folders offer none" "$(api $B/api/model | jq -r '[.data[]|select(.providerID=="capy")]|length')" "0"

echo "-- sending"
OPEN="[\"$ID\"]"
prompt first; idle
check "reply keeps the thread's model" "$(posts)" '["first kept"]'
check "own reply causes no resync" "$(sync)" "$NONE"
api -d '{"model":{"providerID":"capy","id":"openai/gpt-6.1-terra","variant":"high"}}' $B/api/session/$ID/model
prompt second; idle
SENT='["first kept","second openai/gpt-6.1-terra#high"]'
check "picked model and effort reach Capy" "$(posts)" "$SENT"
sync > /dev/null
check "pick survives a sync" "$(model)" "openai/gpt-6.1-terra#high"

echo "-- changes made in Capy"
external "pace=20&text=closed-tab"; sleep 1; OPEN='[]'
check "closed thread with subagents is appended" "$(sync)" "$NONE"; idle
check "its subagents survive" "$(field ses_jam_01SUB1 .parentID)" "$MAIN"
external "thread=jam_01DEMO3&pace=20&text=plain"; sleep 1
check "closed plain thread is replaced" "$(sync)" "DEMO3=replace"
OPEN="[\"$ID\"]"
external "pace=20&text=open-tab&model=anthropic/claude-opus-5-6"; sleep 1; sync > /dev/null; idle
check "open tab gets the message appended" "$(show | tail -2 | paste -sd'~' -)" "user: **Teammate:** open-tab~assistant: [bash completed] | You said: open-tab. $REPLY"
check "model changed in Capy shows here" "$(model)" "anthropic/claude-opus-5-6#default"
check "append settles" "$(sync)" "$NONE"
for n in one two three; do external "pace=20&text=gap-$n"; sleep 0.6; done; sync > /dev/null; idle; idle; idle
check "a long gap keeps its turns" "$(show | tail -6 | grep -o '^[a-z]*\|gap-[a-z]*' | paste -sd' ' -)" "user gap-one assistant gap-one user gap-two assistant gap-two user gap-three assistant gap-three"
external "pace=600&text=mid-run"; sleep 0.7; sync > /dev/null & rpc sync "{\"open\":$OPEN}" > /dev/null & sleep 1.2; external "text=steer"; idle; sleep 1; idle
check "mid-run follow, two windows, one append" "$(show | grep -c 'mid-run$')" "1"
check "teammate steer is quoted" "$(show | tail -1 | grep -c '> \*\*Teammate:\*\* steer')" "1"
check "external activity never posts" "$(posts)" "$SENT"

echo "-- captain at work"
external "pace=300&text=spawning&spawn=jam_01SUB3&dispatch=jam_01CREW2"; sleep 0.2; sync > /dev/null; sleep 1.5; sync > /dev/null; idle
check "live dispatches appear in the transcript" "$(links $MAIN | sed 's/.*DEMO2, //')" "subagent:Watch the rollout>ses_jam_01SUB3, crew:Stop the noisy PRs>ses_jam_01CREW2"
check "their sessions arrive in the right place" "$(field ses_jam_01SUB3 .parentID) $(group ses_jam_01CREW2)" "$MAIN Frontend"
sleep 3; sync > /dev/null; ID=ses_jam_01SUB3; idle
check "a running subagent is followed to the end" "$(show | grep -c 'bash completed') $(show | tail -1 | grep -c "You said: watching. $REPLY\$")" "1 1"
ID=$MAIN; prompt "spawn jam_01SUB4"; idle; sync > /dev/null
check "a subagent started by my own message arrives" "$(field ses_jam_01SUB4 .parentID)" "$MAIN"
SENT="${SENT%]},\"spawn jam_01SUB4 kept\"]"
ID=ses_jam_01DEMO3; OPEN="[\"$ID\"]"; external "thread=jam_01DEMO3&pace=600&text=lossy&lossy=1"; sleep 2.6; sync > /dev/null; idle
check "a reply joined halfway ends up complete" "$(show | tail -1 | grep -c 'You said: lossy. CI is green.$')" "1"
check "finished subagents don't disturb the parent" "$(messages $MAIN | jq -r '[.data[]|select((.type=="idle" and .error) or (.type=="synthetic"))]|length')" "0"
ID=ses_jam_01CREW2; OPEN="[\"$MAIN\"]"; idle
check "crew messages name the captain" "$(show | head -1)" "user: **PUTDEMO:** Stop them"
ID=$MAIN; sync > /dev/null; idle
check "links are not repeated" "$(links $MAIN | grep -o 'ses_jam_[0-9A-Z]*' | sort | uniq -c | awk '{print $2"x"$1}' | sed 's/ses_jam_01//' | paste -sd' ' -)" "CREW2x1 DEMO2x1 SUB1x1 SUB3x1 SUB4x1"


echo "-- grouping by captain"
GROUP=captain
ACTIVE=$MAIN; check "the thread on screen stays put, its crew moves" "$(sync)" "DEMO2=replace CREW2=replace"
ACTIVE=; check "the captain and its subagents follow" "$(sync)" "DEMO1=replace SUB1=import SUB2=import SUB3=import SUB4=import"
check "captain and crew share a group" "$(group $MAIN) $(group ses_jam_01DEMO2) $(group ses_jam_01CREW2) $(group ses_jam_01DEMO3)" "PUTDEMO PUTDEMO PUTDEMO Frontend"
check "grouping settles" "$(sync)" "-"
GROUP=; sync > /dev/null
check "switching back restores the projects" "$(group $MAIN) $(group ses_jam_01DEMO2) $(group ses_jam_01SUB1) $(field ses_jam_01SUB1 .parentID)" "Frontend Frontend Frontend $MAIN"
check "nothing is left behind" "$(sync)" "-"

echo "-- safety"
ID=ses_jam_01SUB1; prompt "hello subagent"; idle
check "subagents are read-only" "$(messages | jq -r '[.data[]|select(.type=="idle").error.message][0]')" "Capy subagents are read-only. Write to the main thread instead."
ID=$(api -d '{}' $B/api/session/$MAIN/fork | jq -r .data.id); prompt "hello fork"; idle
check "forks don't share the thread" "$(messages | jq -r '[.data[]|select(.type=="idle").error.message][0]')" "Capy models only work in sessions that mirror a Capy thread."
check "subagents, forks and crew never post" "$(posts)" "$SENT"
OTHER=$(api -d "{\"title\":\"x\",\"location\":{\"directory\":\"$S/work\"}}" $B/api/session | jq -r .data.id)
api -o /dev/null -d '{"text":"stray","resume":false}' $B/api/session/$OTHER/prompt
check "other sessions stay clean" "$(api $B/api/session/$OTHER/inbox | grep -c clientKey)" "0"
api $B/api/credential | jq -r '.data[].id' | while read c; do api -X DELETE $B/api/credential/$c; done; api -d '{"key":"wrong"}' $B/api/integration/capy/connect/key; sleep 1
check "bad key explains itself" "$(sync)" "Capy rejected the API key. Reconnect Capy with /connect."

[ -s $S/import-errors.txt ] && { echo "import errors:"; cat $S/import-errors.txt; }
[ $FAILED = 0 ] && echo "all passed" || { ID=$MAIN; echo "--- transcript"; show; grep -h -E "level=(ERROR|WARN)" $S/data/opencode/log/*.log | cut -c1-300 | tail -6; }
