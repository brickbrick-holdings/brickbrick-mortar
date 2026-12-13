# Third-party notices

The Cutroom application code is MIT licensed. Third-party software, fonts and example media retain their own terms.

## Example footage

NASA photographs from the Apollo image archive are used for the local demo. The short camera move in `traverse.mp4` is derived from the boulder photograph. BrickBrick generated the quiet synthesizer bed for this example. The example demonstrates editing and implies no NASA endorsement.

| File | NASA catalog entry |
| --- | --- |
| boulder.jpg and traverse.mp4 | [Harrison Schmitt beside a boulder, AS17-140-21496](https://images.nasa.gov/details/as17-140-21496) |
| portrait.jpg | [Edwin Aldrin on the lunar surface, AS11-40-5903](https://images.nasa.gov/details/as11-40-5903) |
| rover.jpg | [Eugene Cernan drives the rover, AS17-147-22527](https://images.nasa.gov/details/as17-147-22527) |

See [NASA media usage guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/).

## Desktop runtime and media processing

The desktop shell includes Electron and its Chromium notices. The Windows release includes build and runtime dependency license notices under `resources/studio/notices`. Barlow Condensed, IBM Plex Sans and IBM Plex Mono are distributed under the SIL Open Font License.

Cutroom invokes FFmpeg and FFprobe as separate native programs. The portable release obtains the unmodified, version-pinned Windows essentials archive from [Gyan's FFmpeg builds](https://www.gyan.dev/ffmpeg/builds/) on first use and verifies its SHA-256 digest before extraction. The archive and its binaries are distributed by the upstream provider. See [FFmpeg licensing](https://ffmpeg.org/legal.html). Users can supply their own compatible native binaries instead.
