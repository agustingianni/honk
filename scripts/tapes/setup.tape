# Shared by the feature clips: the look of site/demo.mp4, and honk --demo started
# off camera with a fresh, empty HOME, so a recording never reads or writes your
# own config, log or state. NODE_ENV=production skips React's dev tracks, which
# would make the frames stutter.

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
Type "H=$(mktemp -d) && export HOME=$H XDG_STATE_HOME=$H/state XDG_DATA_HOME=$H/data XDG_CACHE_HOME=$H/cache HONK_NO_UPDATE_CHECK=1 NODE_ENV=production && clear && bun run src/index.tsx --demo"
Enter
Sleep 3s
Show
