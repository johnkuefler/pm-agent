# Zoom camera avatar

The December 2026 handoff supplied Julia from the HeadTTS demo. The source GLB credits Ready Player Me. LimeLight confirmed production permission for this specific model on December 5, 2026. The package identifies demo source revision `91a860d978dede6f3f7f9f0b07013923641044c1`.

The camera adaptation crops the upper body, removes the glasses and replaces the long hair with a dark, side-parted bob. It retains the purple clothing tint and the original speech and blink shapes. Nora's existing meeting player supplies the audio level. Source attribution is preserved in the GLB. The shipped renderers are Nora's existing WebGL and CPU renderers.

Rebuild the camera mesh with `python scripts/prepare-handoff-avatar.py PATH_TO_HANDOFF_ZIP public/approved-avatar/nora.glb` and generate the matching static portrait and low-resource poses with `node scripts/bake-meeting-poses.js`.
