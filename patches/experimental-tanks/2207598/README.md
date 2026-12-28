# Regis Tanks on Funcom 2207598

This opt-in candidate targets Blood and Ice hotfix 1.6.05.1, Steam dedicated
server build 27483470. Six of the seven previous executable byte guards failed
against the new stock image. The existing r6.4 generator uses the reviewed
module, initialization, registration, name pool and padding locations for
the new build. The stock image and startup script remain unchanged.

The four stock packages (eight extracted files) match the 2205802 references
after conversion with retoc 0.1.5. The existing overlay is reused without edits.
The manifest pins the image and configuration digests from the Steam OCI archive.

To reproduce the candidate, run source/scoped_module_ids.py with the stock
executable and an existing output directory. Gameplay verification is pending.
Test all six presets on Hagga and check ordinary vehicle backup and restore.
