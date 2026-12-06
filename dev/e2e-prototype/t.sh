# t.sh NAME "text"  -> types text and Enter into that honk
tmux send-keys -t e2e-$1 -l "$2"; sleep 0.2; tmux send-keys -t e2e-$1 Enter; sleep ${3:-0.8}
