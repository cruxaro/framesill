# Verification

The native integration test generates controlled seven-frame MP4 sources at 160 × 90 with decoded frame starts

```text
0, 40000, 101000, 121000, 180000, 250000, 280000 microseconds
```

The final frame lasts 60,000 microseconds, so the original ends at 340,000. The test imports the original and verifies the proxy ledger. It then unlinks the original, rejects a replacement whose third frame appears 3,000 microseconds later, and relinks an exact original.

The cut list selects source frames 4 through 6, followed by frames 1 through 2. The independently known output timestamps are 0, 70,000, 100,000, 160,000 and 221,000 microseconds. The endpoint is 241,000. The test decodes the output and checks the hashes against those five original ordinals. It also checks complete WebVTT text for both intersections of a source caption across the reordered cuts.

```text
00:00:00.000 --> 00:00:00.100
00:00:00.160 --> 00:00:00.241
```

The integration suite checks the terminal condition against the actual decoded frame duration, so a correct set of output frame starts with an incorrect trailing hold fails verification. Earlier or later cut boundaries also fail if the output pixel hash does not match the selected original.

The test also imports the shifted source as a separate camera, places its frames 1 through 2 after the first cut, and verifies its distinct 224,000 microsecond frame placement in the same output.

The regression suite also interrupts workspace-state publication during a verified relink. Reopening can still render the prior accepted bytes, and retrying publishes the replacement. A separate check holds an open picture download while two renders supersede it. The open download keeps the original bytes, and subsequent requests for all three older artifacts report the superseded revision.

`npm test` exercises the timestamp ledger, cut and caption timing oracle, validation errors, and end-to-end decoded evidence. The browser suite checks import, proxy playback readiness, range selection, caption placement, relink, render, download, and the narrow layout.

To inspect a conformed picture outside the application, read the JSON evidence report with the MP4 and VTT saved next to it. `ffprobe -select_streams v:0 -show_frames picture.mp4` exposes decoded PTS and duration. `ffmpeg -i picture.mp4 -an -fps_mode passthrough -f framehash -hash SHA256 -` emits decoded frame hashes for comparison with `outputFrameSha256`. The report contains the full cut boundaries, caption occurrences, clip-relative source selections, and SHA-256 digests of the archived media and VTT.
