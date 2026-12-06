# show.sh NAME -> chat area of that honk, without blank lines
tmux capture-pane -p -t e2e-$1 | cut -c1-118 | grep -v '^\s*$' | sed -n '2,40p'
