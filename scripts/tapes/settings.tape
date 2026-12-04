# /settings: every setting with its help, saved to the config file at once.
Output site/clips/settings.mp4
Output site/clips/settings.webm
Source scripts/tapes/setup.tape

Sleep 1s
Type "/settings"
Sleep 500ms
Enter
Sleep 1.5s
Screenshot dist/clips/settings.png

# Move through a few settings: the help below follows.
Down
Sleep 900ms
Down
Sleep 900ms
Down
Sleep 900ms

# Type to find one, then change it with Right.
Type "join"
Sleep 1.2s
Right
Sleep 1.2s
Right
Sleep 1.5s

# Back in the chat, the join and part lines are gone.
Escape
Sleep 300ms
Escape
Sleep 2.5s
