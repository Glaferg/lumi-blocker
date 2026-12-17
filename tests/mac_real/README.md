# Real-Mac smoke test for Install Lumi.app (background, nothing on screen)

Copy `Install Lumi.zip` to `~/lumi-mac-tests/ui-test/`, unzip with `ditto -x -k`,
then copy the app to `sandbox/` and replace `Contents/Resources/Install Lumi.command`
with a stub that only records it was called. Run `bash drive.sh` and
`bash drive-error.sh`.

`LUMI_UI_TEST_DIR` makes the window never order in or activate, read mock events
from that folder, take `press N` / `snap NAME` / `quit` commands, and write
`status.json` plus PNG renders of the window content to `shots/`. A test run
never falls back to the Terminal installer.
