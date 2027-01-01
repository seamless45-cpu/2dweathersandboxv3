# Sound asset attribution

All audio in this directory is either (a) part of the upstream 2D Weather Sandbox
project, (b) CC0-licensed work downloaded from
[OpenGameArt](https://opengameart.org) and mirrored on GitHub by the
[zuujis-cc0](https://github.com/zuujis-cc0) mirror (each entry below lists the
mirroring repository so the exact bytes can be re-fetched and SHA-256-verified),
or (c) — in the past — original synthesized UI cues, which were removed in the
2026-12-12 niels747-interface round: the interface now ships no UI sounds at all,
like its upstream source. CC0 = no rights reserved; attribution is appreciated but
not required. It is included here in the spirit of the licenses and as a record of
provenance.

## New assets added for the real-sounds pass (previously synthesized in code/tools)

| File | Contents | Author | Source | License | Mirror |
| --- | --- | --- | --- | --- | --- |
| `jet-engine-loop.wav` | Rocket engine, 4.6 s stereo 48 kHz seamless loop. Derived from `rocket_engine.001.wav`: cut to a steady section (1.002 s–5.587 s) and edge-faded (20 ms) for click-free looping. Peak ≈ 0.96, not otherwise processed. | theMinesAreShakin | <https://opengameart.org/content/rocket-engine> | CC0 1.0 | zuujis-cc0/opengameart-sound-effect-4 @ `rocket-engine/rocket_engine.001.wav` (sha256 dc82ef86d6af2278d6592d20372737c32620f1c1957290c79f6643af5381f277) |

`jet-engine-loop.wav` is a trimmed, edge-faded selection of the source recording
(see table above); no other processing was applied. It is deliberately **not** in
the install precache (it is ~0.9 MB); the service worker caches it in the
version-independent media cache on first play, exactly like the ambience.

## Runtime-synthesized Fireworks cues

The Fireworks launch and burst cues are generated deterministically by
`SoundSystem.#createFireworkBuffers()` in `app.js`. They are original synthesis
code, not third-party recordings, and no audio files for these cues are bundled
or fetched. They therefore do not add a separate asset license or attribution
requirement; the Sound toggle and browser audio-gesture rules still apply.

## Pre-existing assets (upstream project)

`beach.mp3`, `forest.mp3`, `urban.mp3`, `wind.mp3`, `rain.mp3`, `cc1.mp3` … `cc13.mp3`,
`cg1.mp3` … `cg13.mp3` ship with the upstream 2D Weather Sandbox project. They were
not modified in this pass.

## Notes

- No Microsoft recordings are used anywhere in this directory.
- No Microsoft or Windows assets of any kind are bundled.
- The mirror repositories carry the original SHA-256 for every file in their
  `MANIFEST.tsv`; the jet-engine source was verified against its manifest digest
  before processing.
