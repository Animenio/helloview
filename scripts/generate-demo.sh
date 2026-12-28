#!/usr/bin/env bash
# Generates three original, silent H.264 playback-test clips.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p demo
font=${DEMO_FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf}
for entry in 'movie.mp4|FILM DI PROVA|0x152846' 'episode-1.mp4|EPISODIO 1|0x194336' 'episode-2.mp4|EPISODIO 2|0x472D52'; do
  IFS='|' read -r file label color <<< "$entry"
  ffmpeg -hide_banner -loglevel error -y -f lavfi -i "color=c=${color}:s=320x180:r=15:d=75" \
      -vf "drawtext=fontfile=${font}:text='${label}':fontcolor=white:fontsize=20:x=(w-tw)/2:y=35,drawtext=fontfile=${font}:text='Time %{pts\\:hms}':fontcolor=white:fontsize=15:x=(w-tw)/2:y=80,drawbox=x=20:y=140:w=280:h=6:color=white@0.25:t=fill" \
      -c:v libx264 -preset fast -crf 28 -pix_fmt yuv420p -movflags +faststart -an "demo/$file"
done
