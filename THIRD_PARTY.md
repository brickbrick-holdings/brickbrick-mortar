# Third-party notices

The Mortar application code is MIT licensed. Third-party software, fonts and example media retain their own terms.

## Example footage

NASA photographs from the Apollo image archive are used for the local demo. The short camera move in `traverse.mp4` is derived from the boulder photograph. BrickBrick generated the quiet synthesizer bed for this example. The example demonstrates editing and implies no NASA endorsement.

| File | NASA catalog entry |
| --- | --- |
| boulder.jpg and traverse.mp4 | [Harrison Schmitt beside a boulder, AS17-140-21496](https://images.nasa.gov/details/as17-140-21496) |
| portrait.jpg | [Edwin Aldrin on the lunar surface, AS11-40-5903](https://images.nasa.gov/details/as11-40-5903) |
| rover.jpg | [Eugene Cernan drives the rover, AS17-147-22527](https://images.nasa.gov/details/as17-147-22527) |

See [NASA media usage guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/).

## Desktop runtime and media processing

The native desktop host uses Tauri v2 and the system Microsoft Edge WebView2 Runtime. The frontend includes React, Lucide icons and Inter. Inter is distributed under the SIL Open Font License. The release includes dependency notices.

Mortar invokes FFmpeg and FFprobe as separate native programs. The portable release obtains the unmodified, version-pinned Windows essentials archive from [Gyan's FFmpeg builds](https://www.gyan.dev/ffmpeg/builds/) on first use and verifies its SHA-256 digest before extraction. The archive and its binaries are distributed by the upstream provider. See [FFmpeg licensing](https://ffmpeg.org/legal.html). Users can supply their own compatible native binaries instead.

## Local speech

Mortar downloads the unmodified [whisper.cpp v1.9.2 Windows x64 runtime](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.2) and the selected [GGML English Whisper model](https://huggingface.co/ggerganov/whisper.cpp) on first use. Both the [whisper.cpp engine](https://github.com/ggml-org/whisper.cpp/blob/v1.9.2/LICENSE) and the [original Whisper model](https://github.com/openai/whisper/blob/main/LICENSE) use the MIT license.

Mortar includes 16 families from Google Fonts at revision `99c71a05dd6b9e1224bd42d3ecef52ad91f72f65`. Each original font and its SIL Open Font License are under `src-tauri/fonts/`. The executable extracts the licenses alongside the fonts on first use.
