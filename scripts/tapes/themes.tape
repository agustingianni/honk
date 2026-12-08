# More than 60 themes, each shown on the whole screen as you move to it.
Output site/clips/themes.mp4
Output site/clips/themes.webm
Source scripts/tapes/setup.tape

Sleep 1s
Ctrl+O
Sleep 600ms
Type "theme"
Sleep 800ms
Enter
Sleep 1.2s
Screenshot dist/clips/themes.png

# Walk down the list: each one previews at once.
Down
Sleep 900ms
Down
Sleep 900ms
Down
Sleep 900ms

# Or type to find one.
Type "nord"
Sleep 1.5s
Backspace 4
Type "gruvbox"
Sleep 1.5s
Backspace 7
Type "rose"
Sleep 1.5s
Backspace 4
Type "light"
Sleep 900ms
Down
Sleep 1.5s
Backspace 5
Type "catppuccin-mocha"
Sleep 1.5s

# Enter keeps it.
Enter
Sleep 2.5s
