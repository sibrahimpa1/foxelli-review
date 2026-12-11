#!/usr/bin/env bash
# Per cut: 540x960 proxy (model input + UI), shot boundaries, one keyframe per shot.
set -euo pipefail
DATA="$(cd "$(dirname "$0")/.." && pwd)/../data/microdrama-review-examples"
OUT="$(cd "$(dirname "$0")/.." && pwd)/public/media"
one() {
  local src="$1" rel="${1#$DATA/}"; local dir="$OUT/$(dirname "$rel")" base; base="$(basename "$rel" .mp4)"
  mkdir -p "$dir/$base-shots"
  [ -f "$dir/$base.mp4" ] || ffmpeg -v error -y -i "$src" -vf scale=540:960 -c:v libx264 -preset veryfast -crf 30 -c:a aac -b:a 64k -movflags +faststart "$dir/$base.mp4"
  if [ ! -f "$dir/$base.shots.txt" ]; then
    ffmpeg -v info -i "$dir/$base.mp4" -vf "select='gt(scene,0.28)',showinfo" -an -f null - 2>&1 \
      | grep -o 'pts_time:[0-9.]*' | cut -d: -f2 > "$dir/$base.shots.txt" || true
  fi
  if [ ! -f "$dir/$base-shots/000.jpg" ]; then
    local dur; dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$dir/$base.mp4")
    # keyframe at the middle of each shot
    local i=0; for t in $( (echo 0; cat "$dir/$base.shots.txt"; echo "$dur") | awk 'NR>1{printf "%.3f\n",(p+$1)/2} {p=$1}'); do
      ffmpeg -v error -y -ss "$t" -i "$dir/$base.mp4" -frames:v 1 -vf scale=180:320 -q:v 5 "$dir/$base-shots/$(printf %03d $i).jpg"; i=$((i+1)); done
  fi
  echo "done $rel ($(wc -l < "$dir/$base.shots.txt" | tr -d ' ') cuts)"
}
export -f one; export DATA OUT
find "$DATA" -name 'v*.mp4' -print0 | xargs -0 -P 6 -I{} bash -c 'one "$@"' _ {}
