# Regis Tanks on Funcom 2194562

This experimental candidate rebases r6.4 onto the Linux dedicated server for Blood and Ice 1.6.0.0 (Steam build 27044536). The official image and executable hashes changed, the native module paths moved, and three cooked vehicle tables changed. The older compatibility recipe correctly rejected the update.

The executable keeps the three Tank-only module ID handlers and preserves the stock path for other vehicles. The initialization and loader sites, FName pool, displaced instructions, and padding were independently checked on this build. The second module handler now replays the stock load at `rbp-0xa8`. Both new manifest identities come from the installed Steam OCI archive.

The overlay is rebuilt from stock 2194562 vehicle packages. The four packages preserve the six existing presets and grade-six donor item references. The stock grade-seven and Polar Cap entries remain intact. The build leaves global item registries and the vehicle backup tool untouched.

For reproduction, export the four named stock packages and `CDT_BaseItems` from the official image using retoc 0.1.5 and the supplied TankAssetEditor. Pass the directory of stock `.uasset.json` files, the supplied `r5_4_templates.json`, a JSON array of resolved stock CDT row names, and an output directory to `source/rebase-assets.cjs`. Serialize the resulting four packages with TankAssetEditor, cook with `retoc to-zen --version UE5_2`, and wrap the empty PAK index using the supplied `dune_wrap_v11.py`. Verify the IoStore and re-export each package to compare with the generated data. Use `source/scoped_module_ids.py` with the stock executable and an existing output directory to reproduce the compiled bytes and manifest.

This build remains opt-in and marked `candidateOnly`. The offline tests cover package data, the executable patch, and the local image. In-game acceptance still needs login, Tank spawning and driving, and ordinary vehicle backup and restore.
