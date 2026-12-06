# Sound asset attribution

All audio in this directory is either (a) part of the upstream 2D Weather Sandbox
project, or (b) CC0-licensed work downloaded from
[OpenGameArt](https://opengameart.org) and mirrored on GitHub by the
[zuujis-cc0](https://github.com/zuujis-cc0) mirror (each entry below lists the
mirroring repository so the exact bytes can be re-fetched and SHA-256-verified).
CC0 = no rights reserved; attribution is appreciated but not required. It is
included here in the spirit of the licenses and as a record of provenance.

## New assets added for the real-sounds pass (previously synthesized in code/tools)

| File | Contents | Author | Source | License | Mirror |
| --- | --- | --- | --- | --- | --- |
| `jet-engine-loop.wav` | Rocket engine, 4.6 s stereo 48 kHz seamless loop. Derived from `rocket_engine.001.wav`: cut to a steady section (1.002 s–5.587 s) and edge-faded (20 ms) for click-free looping. Peak ≈ 0.96, not otherwise processed. | theMinesAreShakin | <https://opengameart.org/content/rocket-engine> | CC0 1.0 | zuujis-cc0/opengameart-sound-effect-4 @ `rocket-engine/rocket_engine.001.wav` (sha256 dc82ef86d6af2278d6592d20372737c32620f1c1957290c79f6643af5381f277) |
| `ui/activate.wav` | "Chime_Load" UI chime | MouseBYTE | <https://opengameart.org/content/chimey-ui-sounds> | CC0 1.0 | zuujis-cc0/opengameart-sound-effect-3 @ `chimey-ui-sounds/mousebyte_chimeyui/Chime_Load.mp3` |
| `ui/confirm.wav` | "Chime_Confirm" UI chime | MouseBYTE | <https://opengameart.org/content/chimey-ui-sounds> | CC0 1.0 | zuujis-cc0/opengameart-sound-effect-3 @ `chimey-ui-sounds/mousebyte_chimeyui/Chime_Confirm.mp3` |
| `ui/toggle.wav` | "Light switch (turn on)" recording | FunnyDude | <https://opengameart.org/content/light-switch-turn-on-and-off-sfx-0> | CC0 1.0 | zuujis-cc0/opengameart-sound-effect-3 @ `light-switch-turn-on-and-off-sfx-0/lightswitch_1/light_switch_turn_on.mp3` |
| `ui/slider.wav` | "click5" small button click | Kenney | <https://opengameart.org/content/51-ui-sound-effects-buttons-switches-and-clicks> | CC0 1.0 | zuujis-cc0/opengameart-kenney-sound-effect @ `51-ui-sound-effects-buttons-switches-and-clicks/UI_SFX_Set/click5.wav` |
| `ui/denial.wav` | "Chime_Cancel" UI chime | MouseBYTE | <https://opengameart.org/content/chimey-ui-sounds> | CC0 1.0 | zuujis-cc0/opengameart-sound-effect-3 @ `chimey-ui-sounds/mousebyte_chimeyui/Chime_Cancel.mp3` |

UI cues: the upstream files are MP3 (CC0); they were decoded and re-encoded as
**mono 44.1 kHz 16-bit WAV** (via the `miniaudio` decoder) so they can be precached
in the app shell like the cues they replace — the underlying recordings are
unmodified. `slider.wav` is a straight copy of the Kenney source.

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
