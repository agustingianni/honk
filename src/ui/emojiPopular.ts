// The most used emoji, most used first, by shortcode. Emoji search puts them before the
// others (see searchEmoji), so ":fir" offers fire before firefighter.
//
// The order follows Unicode's 2021 ranking of emoji use ("The Most Frequent Emoji",
// blog.unicode.org), as far as it was known: its page is no longer online.

export const POPULAR_EMOJI: readonly string[] = [
  "joy", "heart", "rofl", "+1", "sob", "pray", "kissing_heart", "smiling_face_with_three_hearts",
  "heart_eyes", "blush", "tada", "grin", "two_hearts", "pleading_face", "sweat_smile", "fire",
  "relaxed", "facepalm", "hearts", "shrug", "roll_eyes", "laughing", "hugs", "wink",
  "birthday", "thinking", "clap", "slightly_smiling_face", "flushed", "partying_face", "sunglasses",
  "ok_hand", "purple_heart", "pensive", "muscle", "sparkles", "sparkling_heart", "eyes", "yum",
  "smirk", "cry", "point_right", "heartpulse", "weary", "100", "rose", "revolving_hearts",
  "balloon", "blue_heart", "smiley", "rage", "bouquet", "stuck_out_tongue_winking_eye",
  "see_no_evil", "crossed_fingers", "smile", "drooling_face", "raised_hands", "zany_face",
  "heavy_heart_exclamation", "grinning", "kiss", "skull", "point_down", "broken_heart",
  "relieved", "heartbeat", "star_struck", "upside_down_face", "grimacing", "scream", "sleeping",
  "hand_over_mouth", "neutral_face", "sun_with_face", "unamused", "innocent", "cherry_blossom",
  "smiling_imp", "notes", "v", "confetti_ball", "hot_face", "disappointed", "green_heart",
  "sunny", "black_heart", "moneybag", "kissing_closed_eyes", "crown", "gift", "boom",
  "raising_hand", "frowning_face", "expressionless", "woozy_face", "point_left", "hankey",
  "white_check_mark", "wave", "thumbsdown", "smile_cat", "heart_on_fire", "rocket", "white_heart",
];
