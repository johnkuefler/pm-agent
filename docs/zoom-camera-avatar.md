# Zoom camera avatar

The December 2026 handoff supplied Julia from the HeadTTS demo. The source GLB credits Ready Player Me. LimeLight confirmed production permission for this specific model on December 5, 2026. The package identifies demo source revision `91a860d978dede6f3f7f9f0b07013923641044c1`.

Nora's December 2026 camera model wears the approved cranberry Santa hat and green Fair Isle sweater. The model retains the handoff face, dark hair, blink and jaw shapes. The meeting player drives the jaw from the audio it plays. The hat follows the head and the sweater follows the torso. WebGL, the CPU renderer, the six speech poses and the muted portrait use the same outfit.

To rebuild, first run `python scripts/prepare-handoff-avatar.py PATH_TO_HANDOFF_ZIP base.glb`. Run `python scripts/dress-holiday-avatar.py base.glb scripts/avatar-assets/holiday-reference.webp public/approved-avatar/nora.glb` with NumPy, Pillow and SciPy installed. The wardrobe texture comes from the approved ImageGen portrait based on Nora. Finally run `node scripts/bake-meeting-poses.js` with Playwright Core and Chromium available to refresh both WebP assets.
