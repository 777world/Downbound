# Synthetic browser MSE fixtures

These three tiny test-only media files contain two seconds of generated red or blue color (VP8) and a generated 440 Hz sine tone (Opus). They contain no third-party media. They are not application payloads.

The browser attribution test verifies SHA-256, decodes every fixture with the currently qualified FFmpeg, and exercises the original independent MediaSource players, audio/video attribution, recycled identity, prefetch exclusion and document detection assertions.

The files were generated with the pinned full Windows FFmpeg 6.1.1 baseline (SHA-256 `04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00`). Reproducing the test inputs requires libvpx and libopus encoders; the shipped source build does not require those encoders for its current application workflows. Decoding remains mandatory in the test.

```sh
ffmpeg -hide_banner -loglevel error -y -f lavfi -i color=c=red:s=160x90:r=10 -t 2 -an -c:v libvpx -deadline realtime a.webm
ffmpeg -hide_banner -loglevel error -y -f lavfi -i color=c=blue:s=160x90:r=10 -t 2 -an -c:v libvpx -deadline realtime b.webm
ffmpeg -hide_banner -loglevel error -y -f lavfi -i sine=frequency=440:sample_rate=48000 -t 2 -vn -c:a libopus sound.webm
```

Container-generated IDs can vary between regenerations; update the pinned fixture hashes only after explicitly verifying replacement fixtures.
