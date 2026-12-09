# Sound asset attribution

All audio in this directory is either (a) part of the upstream 2D Weather Sandbox
project, (b) CC0-licensed work downloaded from
[OpenGameArt](https://opengameart.org) and mirrored on GitHub by the
[zuujis-cc0](https://github.com/zuujis-cc0) mirror (each entry below lists the
mirroring repository so the exact bytes can be re-fetched and SHA-256-verified),
or (c) original synthesized works generated in-repo (see "UI cues" below).
CC0 = no rights reserved; attribution is appreciated but not required. It is
included here in the spirit of the licenses and as a record of provenance.

## UI cues (synthesized in-repo — the Windows-7-flavored set)

The eight UI cues in `ui/` are **original works synthesized in this repository** by
`tools/synthesize-ui-sounds.js` (plain Node, floating-point math, RIFF/PCM16 mono
44.1 kHz). They are written in the *spirit of* the Windows 7 default sound scheme
(soft mallet/bell timbres, gentle attacks, warm major intervals — a logon chord,
a two-note notification chime, a low two-tone critical-stop, short clicks and
down/up glides for minimize/restore) as **original compositions, not
reproductions**. No Microsoft recordings or Windows system files are read, linked,
transcribed byte-by-byte, or included anywhere; the generator derives every
sample from mathematical oscillators plus a deterministic xorshift noise source.

| File | Cue | Synthesis |
| --- | --- | --- |
| `ui/startup.wav` | Logon chord (INITIALIZE / session start) | F2–C3 swelling sine pad + staggered F3–C4–F4–A4–E5 bell stack (5/3.76/2.74/2.01 partials), one-pole lowpass 16 kHz |
| `ui/notify.wav` | Notification chime (command-link confirm) | E5 → A5 bell pair, exponential decay |
| `ui/navigation.wav` | Navigation blip (command links, folder accordions, generic buttons) | 1.5→2.4 kHz sweep, 60 ms decay, soft noise attack click |
| `ui/toggle.wav` | Switch click (checkboxes, selects, panel hide/show) | Noise burst + 1.18 kHz resonant tail, 22 ms decay |
| `ui/slider.wav` | Slider tick | 2.62 kHz sine blip, 16 ms decay (app throttles to 120 ms) |
| `ui/critical-stop.wav` | Critical-stop (denied/disabled control) | A2 + Bb2 bell pair, semitone apart, firm but soft |
| `ui/minimize.wav` | Minimize whoosh (control panel hidden) | 640→195 Hz exponential sine glide, swell envelope, lowpass 3.2 kHz |
| `ui/restore.wav` | Restore whoosh (control panel shown) | 195→640 Hz exponential sine glide (mirror of minimize) |

All eight are normalized to a 0.80 peak and ship PCM16 so they precache in the
app shell like any other asset. They play through plain `<audio>` elements, never
live oscillators. Regenerate with `node tools/synthesize-ui-sounds.js`.

## New assets added for the real-sounds pass (previously synthesized in code/tools)

| File | Contents | Author | Source | License | Mirror |
| --- | --- | --- | --- | --- | --- |
| `jet-engine-loop.wav` | Rocket engine, 4.6 s stereo 48 kHz seamless loop. Derived from `rocket_engine.001.wav`: cut to a steady section (1.002 s–5.587 s) and edge-faded (20 ms) for click-free looping. Peak ≈ 0.96, not otherwise processed. | theMinesAreShakin | <https://opengameart.org/content/rocket-engine> | CC0 1.0 | zuujis-cc0/opengameart-sound-effect-4 @ `rocket-engine/rocket_engine.001.wav` (sha256 dc82ef86d6af2278d6592d20372737c32620f1c1957290c79f6643af5381f277) |

`jet-engine-loop.wav` is a trimmed, edge-faded selection of the source recording
(see table above); no other processing was applied. It is deliberately **not** in
the install precache (it is ~0.9 MB); the service worker caches it in the
version-independent media cache on first play, exactly like the ambience.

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
