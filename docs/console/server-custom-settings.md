# Server Custom Settings

**Status:** Current | **Last Updated:** December 2026

Patch 1.5 moved the official dedicated-server difficulty controls to:

```text
runtime/game/<server>/Saved/Config/LinuxServer/ServerCustomSettings.ini
```

The game writes these files separately for each running map server. To change
one manually, stop the Battlegroup first, edit the file on the host, set
`DifficultyLevel=Custom`, save, and then start the Battlegroup. The Console has
no raw editor for this file. Editing a running server's copy is unsafe because the game can
overwrite it while shutting down.

The Console's **Maps → Modifiers → Interactive Modifiers → Gameplay Modifiers**
list edits these keys for Global, a map or a partition (chosen with **Applies
To**). They are mixed in with the UserEngine, UserGame and Spice Field settings
and grouped by topic, not by file; each topic heading names the files its
settings are saved to, and unsaved Custom Settings get their own **Save Custom
Settings** button. When it writes a map's `ServerCustomSettings.ini` it sets
`DifficultyLevel=Custom` itself, so the manual steps above apply only to hand
edits.

The Console's **Building Restriction Limits** control remains supported. It
now materializes the patch-1.5 `bIsBuildingRestrictionsEnabled` key in
`ServerCustomSettings.ini` as well as retaining the legacy profile value for
older server builds. Dune Docker writes the native file after the old game
container has stopped, so the saved value survives shutdown and applies on
the next start.

Other settings already present in `ServerCustomSettings.ini` are preserved
when Dune Docker updates the managed keys.
