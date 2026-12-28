#!/usr/bin/env bash
# Package the existing original 75-second synthetic clips as HLS VOD.
# AAC is silent (no soundtrack) for broader client compatibility.
set -euo pipefail
cd "$(dirname "$0")/.."
for asset in movie episode-1 episode-2; do
  mkdir -p "demo/hls/$asset"
  ffmpeg -hide_banner -loglevel error -y \
    -i "demo/$asset.mp4" -f lavfi -i anullsrc=r=48000:cl=stereo \
    -map 0:v:0 -map 1:a:0 -t 75 \
    -c:v libx264 -preset fast -crf 28 -pix_fmt yuv420p -g 225 -keyint_min 225 -sc_threshold 0 \
    -c:a aac -b:a 32k \
    -f hls -hls_time 15 -hls_playlist_type vod -hls_segment_type mpegts \
    -hls_flags independent_segments \
    -hls_segment_filename "demo/hls/$asset/segment-%02d.ts" "demo/hls/$asset/index.m3u8"
done
