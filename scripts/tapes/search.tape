# Ctrl+F searches the log of every channel and DM. This clip runs honk against
# fakeircd with a log of made-up chat (start-search.sh), because the demo keeps no log.
Output site/clips/search.mp4
Output site/clips/search.webm

# The look of setup.tape. Not Sourced: that one starts the demo.
Set Shell bash
Set FontSize 16
Set Width 1400
Set Height 820
Set Padding 0
Set Framerate 30
Set TypingSpeed 70ms
Set Theme "TokyoNight"
Set WindowBar Colorful
Set BorderRadius 10

Hide
Type "sh scripts/tapes/start-search.sh"
Enter
Sleep 5s
Show

Sleep 1s
Ctrl+F
Sleep 900ms

# Results show as you type, newest first, from every channel and DM.
Type "tls"
Sleep 1.5s
Screenshot dist/clips/search.png

# The newest one is in a DM that is not open: a read-only view around it.
Enter
Sleep 2.5s
Escape
Sleep 1s

# Narrow it: only what alice wrote.
Type " from:alice"
Sleep 2s

# A new search: borrow* also finds "borrowing" and "borrowed", only in #rust.
Ctrl+U
Sleep 300ms
Type "in:#rust borrow*"
Sleep 2s

# #rust is open, so Enter goes there, at the line.
Enter
Sleep 3s
