# Architecture

Framesill uses a local Node service and a browser editor. The operator uploads originals to create smaller H.264 editing proxies, edits frame-indexed ranges, relinks moved originals, and exports a conformed picture with WebVTT captions and an evidence report. Files stay in a bounded local workspace.

FFprobe decodes presentation-order timestamps. The ledger stores frame start and duration in integer microseconds, along with the original stream's time base and normalized YUV frame SHA-256 values. An edit decision uses half-open ordinal ranges into that ledger. It never multiplies a frame number by an average rate. The final frame's endpoint comes from an explicit frame duration or stream end, and invalid or ambiguous timing is rejected. The UI seeks the checked proxy near the center of a frame. The proxy player is a preview, and the controls select ordinals from the ledger.

A relink must reproduce the ledger frame for frame, including exact source timestamp positions after normalization and decoded image content. A different file can match if it decodes to the same evidence. Failed relinks retain the current linkage and return the first evidence discrepancy.

A render selects frame ranges in their edit list order and assigns explicit PTS on a 1 MHz output clock. H.264 is lossless for the documented 8-bit input pixel format. The output is published only after decoding it again and comparing picture dimensions, the zero timeline origin, frame count, timeline, terminal endpoint, and hashes with the expected trace. The verifier separately re-parses written WebVTT cue timing. Caption ranges are mapped per cut intersection. Endpoints are rounded to milliseconds for WebVTT.

## Sources

- [FFprobe frame evidence](https://ffmpeg.org/ffprobe.html) distinguishes decoded frames from container packets.
- [FFmpeg video sync](https://ffmpeg.org/ffmpeg.html#Advanced-Video-options) explains timestamp passthrough and timestamp rescaling.
- [FFmpeg setts](https://ffmpeg.org/ffmpeg-bitstream-filters.html#setts) exposes explicit packet timing and duration.
- [FFmpeg framehash](https://ffmpeg.org/ffmpeg-formats.html#framehash) hashes decoded frames by stream.
- [OpenTimelineIO timeline structure](https://opentimelineio.readthedocs.io/en/latest/tutorials/otio-timeline-structure.html) describes clip order and source ranges.
- [WebVTT](https://www.w3.org/TR/webvtt/) defines caption timestamp precision and cue order.
