# Regis Tanks on Funcom 2196818

This candidate rebases the r6.4 patch onto Blood and Ice hotfix 1.6.0.1
(dedicated-server Steam build 27097813). The image and executable hashes
changed. The old binary guards fail at all seven previous offsets.

The three module ID sites and two initialization branches retain their native
instructions at new addresses. The overlay callback, FName decoder and pool,
and executable padding were also checked on this build. Ordinary modules still
take the native ID path. The manifest pins both identities from Steam’s OCI
archive.

All four relevant stock packages match the 2194562 copies byte for byte after
conversion with retoc 0.1.5. This build reuses that overlay with its original
filenames and hashes. The native vehicle changes in the new executable remain
in place. Run `source/scoped_module_ids.py` with the stock executable and an
existing output directory to reproduce the patched executable and manifest.

This build remains opt-in and marked `candidateOnly`. In-game acceptance still
needs login, spawning and driving a Tank, and ordinary vehicle backup and restore.
