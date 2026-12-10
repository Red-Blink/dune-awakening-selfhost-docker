# Regis Tanks on Funcom 2201293

This candidate rebases the r6.4 executable patch onto Blood and Ice hotfix
1.6.0.2 (dedicated-server Steam build 27262760). The previous executable
recipe fails all seven byte guards on this build.

The module ID paths, initialization branches, overlay callback, FName pool,
and executable padding were reviewed at their relocated addresses. Ordinary
modules continue to use the game's native ID path. The manifest pins the
official image and config digests from Steam's OCI archive.

All four stock packages match the reviewed 2196818 packages byte for byte
after conversion with retoc 0.1.5. This build reuses the existing overlay.
Run `source/scoped_module_ids.py` with the stock executable and an existing
output directory to reproduce the patched executable and manifest.

The image and update path were tested in isolation. In-game acceptance still
needs Tank spawning and driving, and ordinary vehicle backup and restore.
