#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
roundtrip() {
  local codec="$1" audio="$2"
  ffmpeg -nostdin -loglevel error -f lavfi -i testsrc2=size=320x180:rate=30 -f lavfi -i sine=frequency=800:sample_rate=48000 -t 1 -c:v "$codec" -c:a "$audio" "$tmp/$codec.mkv"
  ffmpeg -nostdin -loglevel error -xerror -i "$tmp/$codec.mkv" -map 0:v -map 0:a -f null -
}
if [[ "$OSTYPE" == darwin* ]]; then
  if ffmpeg -hide_banner -encoders 2>/dev/null | grep 'h264_videotoolbox' && ffmpeg -hide_banner -encoders 2>/dev/null | grep 'aac_at'; then
    roundtrip h264_videotoolbox aac_at
    if ffmpeg -v error -f lavfi -i testsrc2=size=320x180 -frames:v 1 -c:v hevc_videotoolbox -f null -; then roundtrip hevc_videotoolbox aac_at; else echo '::notice::HEVC VideoToolbox unavailable'; fi
  else echo '::notice::VideoToolbox or AudioToolbox not exposed by FFmpeg'; fi
else
  roundtrip libx264 libopus
  gst-launch-1.0 -q filesrc location="$tmp/libx264.mkv" ! matroskademux name=d d.video_0 ! queue ! avdec_h264 ! fakesink d.audio_0 ! queue ! opusdec ! fakesink
  if [[ -r /dev/dri/renderD128 ]]; then
    ffmpeg -v error -vaapi_device /dev/dri/renderD128 -f lavfi -i testsrc2=size=320x180 -vf format=nv12,hwupload -frames:v 15 -c:v h264_vaapi "$tmp/va.mp4"
    ffmpeg -xerror -v error -i "$tmp/va.mp4" -f null -
  else echo '::notice::No VA-API render device'; fi
fi
