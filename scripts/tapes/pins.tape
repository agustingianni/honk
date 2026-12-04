# Pin the channels you use most, reach them with Alt+1 to Alt+9, and hide the rest.
Output site/clips/pins.mp4
Output site/clips/pins.webm
Source scripts/tapes/setup.tape

Sleep 1s

# Pin #bun and #birds.
Ctrl+K
Sleep 500ms
Type "bun"
Sleep 600ms
Enter
Sleep 800ms
Type "/pin"
Sleep 400ms
Enter
Sleep 1.2s
Ctrl+K
Sleep 500ms
Type "birds"
Sleep 600ms
Enter
Sleep 800ms
Type "/pin"
Sleep 400ms
Enter
Sleep 1.2s

# Go to #honk, then jump to pin 1 and pin 2. VHS can't send Alt with a digit,
# so this uses Ctrl+X 1 and Ctrl+X 2, the same keys through the leader key.
Ctrl+K
Sleep 500ms
Type "honk"
Sleep 600ms
Enter
Sleep 1s
Ctrl+X
Sleep 300ms
Type "1"
Sleep 1.2s
Ctrl+X
Sleep 300ms
Type "2"
Sleep 1.2s

# Alt+H (here Ctrl+X H): only the pinned and unread buffers. Again: all of them.
Ctrl+X
Sleep 300ms
Type "h"
Sleep 1.5s
Screenshot dist/clips/pins.png
Sleep 1s
Ctrl+X
Sleep 300ms
Type "h"
Sleep 2s
