# Lumi

Lumi is a Firefox add-on that helps you stay on task. During a focus session you set, it closes distracting tabs — the sites you listed, and sites that look like them — and can show a calm message instead.

Version 2.1.1.

## Privacy

Everything Lumi does stays on your computer.

Lumi may read page titles, searches, and a little page text to decide what is distracting. That information is never sent to the author, to a server, or to anyone else. Your raw browsing history is not kept.

The small model used in Balanced mode is bundled with the add-on, so nothing is downloaded for it. Thorough mode uses a larger local model through a helper app and [Ollama](https://ollama.com), also on this computer.

You can change every setting after setup.

## Install

### Firefox add-on

Download the signed add-on from the [latest GitHub release](https://github.com/Glaferg/lumi-blocker/releases/latest): [`lumi-focus-signed.xpi`](https://github.com/Glaferg/lumi-blocker/releases/latest/download/lumi-focus-signed.xpi) always points at the newest version. The same file is also attached with its version in the name (for example `lumi-focus-2.1.2-signed.xpi`).

Open it in Firefox (File → Open File, or drag it onto `about:addons`). Firefox will ask you to confirm the install.

For development, you can also load it temporarily: `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `extension/manifest.json`.

### Helper installers (optional, for Thorough mode)

Thorough mode needs a small helper so Lumi can talk to a local model. Lumi’s setup screen can download the right installer for you and save it to Downloads as `Install Lumi.zip`. You open it there; nothing runs until you say so.

You can also download the installers from the same release:

- **Mac:** `Install-Lumi-mac.zip` — contains `Install Lumi.app` and `Install Lumi.command`
- **Windows:** `Install-Lumi.exe` — one-file Windows setup with the Lumi window. The older `Install-Lumi-windows.zip` is still attached as a fallback.

The helper installs Ollama, gets Gemma ready, and lets Lumi talk to it. You can remove it later.

If Thorough stops connecting (its light next to Thorough is red), see [Fixing Thorough mode](docs/THOROUGH-TROUBLESHOOTING.md).

On Windows, open `Install-Lumi.exe` in Downloads (no zip to extract). Windows will probably say it does not recognize the app, because the installer is not signed yet. Choose **More info**, then **Run anyway** (or **Run** if it asks "Do you want to run this file?"). Windows Security (Defender) can occasionally flag the small unsigned helper, `LumiHelper.exe`; if it does, open Windows Security, then Protection history, choose Allow, and run setup again. The installer needs Windows 10 or 11, Firefox 142 or newer, and about 10 GB of free space. It downloads Ollama (about 1.9 GB) and Gemma (about 3 GB), then offers Firefox the newest signed Lumi Focus add-on; Firefox asks before adding it. To remove it, use **Uninstall Lumi** in the Start menu, or the uninstaller below, then remove the add-on in `about:addons`. This installer has been tested on GitHub's Windows runner but not yet on a physical Windows PC.

On a Mac, if you see a warning that the app can’t be checked (“Not Opened”), right-click it and choose Open, or use System Settings → Privacy & Security → Open Anyway. The Mac app is not yet signed with an Apple Developer ID. The zip also includes `If macOS says Not Opened.txt` with these steps.


## Uninstall

Download the uninstaller for your computer from the [same release](https://github.com/Glaferg/lumi-blocker/releases/latest):

- **Mac:** `Uninstall-Lumi-mac.zip` — contains `Uninstall Lumi.app` and `Uninstall Lumi.command`
- **Windows:** `Uninstall-Lumi.exe` — double-click it. The older `Uninstall-Lumi-windows.zip` is still attached as a fallback.

The uninstaller shows what it will remove and asks before continuing. It removes Lumi's helper files, the login item or Start menu entries the installer added, Lumi's connection setting for Ollama, and the Gemma model Lumi uses (`gemma3:4b`). If Lumi installed Ollama, it will ask before removing that too. It does not touch your documents, your Firefox profile, or Cold Turkey.

After it finishes, remove the Firefox add-on yourself: open `about:addons` in Firefox, find Lumi Focus, and click Remove.

On a Mac, if you see a warning that the app can't be checked, right-click it and choose Open, or use System Settings → Privacy & Security → Open Anyway. On Windows, choose **More info**, then **Run anyway**, if Windows does not recognize the app.

## Recommended specs

Light and Balanced run inside the Firefox add-on and need no extra software. Thorough uses a local model, `gemma3:4b`, which takes about 4 GB of memory while a session is running.

- **Comfortable:** an Apple silicon Mac with 16 GB of memory. In our evaluations, each check takes about 3.5 seconds on average, and ordinary work can run alongside it.
- **Minimum:** 8 GB on Apple silicon. Thorough works, but with Firefox and other apps open the Mac can start swapping memory to disk and feel sluggish. Light or Balanced is a better fit there.
- **Intel Macs:** the installer should work on Intel as well as Apple silicon — it is arch-agnostic scripts, the app is marked for both `arm64` and `x86_64`, and it uses Ollama’s official Mac download, which supports Intel. This has not been tested on an Intel Mac. On Intel, Ollama runs the model on the CPU rather than a dedicated graphics chip, so checks are slower and the fans will spin up. 16 GB or more is a better starting point, or use Balanced instead.
- **Disk:** about 4–5 GB free for Ollama and the model.

## License

Lumi is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).

You may use, change, and share Lumi for noncommercial purposes, including personal use and use by schools, charities, and other qualifying noncommercial organizations. You may not sell Lumi, or use it commercially, without permission.

Required Notice: Copyright (c) 2026 Gabriel Fergesen

See [LICENSE](LICENSE) for the full terms.

## Developing

Build, test, and contribution notes are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). If a session gets stuck, see [docs/If-the-Block-Malfunctions.md](docs/If-the-Block-Malfunctions.md).
