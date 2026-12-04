# Ctrl+K: jump to a channel, a DM or an action by typing part of its name.
Output site/clips/omnibox.mp4
Output site/clips/omnibox.webm
Source scripts/tapes/setup.tape

Sleep 1.5s
Screenshot dist/clips/omnibox.png

# A channel.
Ctrl+K
Sleep 700ms
Type "bun"
Sleep 900ms
Enter
Sleep 2s

# A DM: @ looks only at people.
Ctrl+K
Sleep 600ms
Type "@ali"
Sleep 900ms
Enter
Sleep 2s

# Back to #honk.
Ctrl+K
Sleep 500ms
Type "honk"
Sleep 700ms
Enter
Sleep 1.5s

# ">" runs an action: hide the user list, then show it again.
Ctrl+K
Sleep 600ms
Type ">user list"
Sleep 1.2s
Enter
Sleep 1.5s
Ctrl+K
Sleep 600ms
Type ">user list"
Sleep 700ms
Enter
Sleep 2s
