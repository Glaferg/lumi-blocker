# Fixing Thorough mode

Thorough mode asks a small AI model called **Gemma** (`gemma3:4b`) that runs on your own computer through **Ollama**. When Thorough can't reach Gemma, Lumi quietly falls back to Balanced, so blocking still works, just less carefully.

On Lumi's settings page (and in the popup), a small light sits next to **Thorough**. Hover over it to see what it says:

| Light | Hover text | Meaning |
|---|---|---|
| Blue | Gemma connected | Thorough is working. |
| Red | Gemma blocked (OLLAMA_ORIGINS) | Ollama is running, but it is refusing Lumi. See check 3. This is the most common problem after a restart. |
| Red | Gemma not reachable: using Balanced | Ollama isn't running, or Gemma isn't installed. See checks 1 and 2. |

The light only shows when Thorough is selected. It rechecks on its own, usually within a minute, so give it a moment after each fix.

This guide is for macOS. A short Windows note is at the end.

## One-shot check

Open **Terminal** (press Cmd+Space, type Terminal, press Return), paste this whole block, and press Return. It only reads things; it changes nothing.

```bash
O="http://127.0.0.1:11434"
LUMI_ORIGIN="$(head -n 1 "$HOME/Library/Application Support/Lumi/ollama-origin.txt" 2>/dev/null)"
[ -z "$LUMI_ORIGIN" ] && LUMI_ORIGIN="$(launchctl getenv OLLAMA_ORIGINS | tr ',' '\n' | grep '^moz-extension://' | head -n 1)"
if curl -fsS -m 5 "$O/api/version" >/dev/null 2>&1; then echo "PASS  1. Ollama is running"; else echo "FAIL  1. Ollama is not running"; fi
if curl -fsS -m 5 "$O/api/tags" 2>/dev/null | grep -q '"gemma3'; then echo "PASS  2. Gemma (gemma3:4b) is installed"; else echo "FAIL  2. Gemma is not installed (or Ollama is not running)"; fi
case ",$(launchctl getenv OLLAMA_ORIGINS)," in *",$LUMI_ORIGIN,"*) [ -n "$LUMI_ORIGIN" ] && echo "PASS  3a. Lumi's origin is set for this login" || echo "FAIL  3a. Lumi's origin is not known; run Install Lumi again";; *) echo "FAIL  3a. Lumi's origin is not set; run Install Lumi again";; esac
CODE="$(curl -s -o /dev/null -w '%{http_code}' -m 5 -X POST -H "Content-Type: application/json" -H "Origin: ${LUMI_ORIGIN:-moz-extension://unknown}" -d '{"model":"gemma3:4b"}' "$O/api/show")"
case "$CODE" in 200) echo "PASS  3b. Ollama lets Lumi talk to Gemma";; 403) echo "FAIL  3b. Ollama is refusing Lumi (OLLAMA_ORIGINS not applied; restart Ollama)";; 404) echo "FAIL  3b. Ollama answers Lumi, but gemma3:4b is missing";; *) echo "FAIL  3b. No answer from Ollama (HTTP $CODE)";; esac
NMH="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts/firefox_ctl.json"
if [ -f "$NMH" ]; then HP="$(sed -n 's/.*"path" *: *"\([^"]*\)".*/\1/p' "$NMH")"; if [ -x "$HP" ]; then echo "PASS  4. Lumi's helper is registered"; else echo "WARN  4. Helper is registered but its program is missing: $HP"; fi; else echo "WARN  4. Lumi's helper is not registered (only needed for some Thorough features)"; fi
pgrep -xq firefox && echo "INFO  Firefox is running" || echo "INFO  Firefox is not running"
```

Then go to the first FAIL below.

## 1. Ollama is not running

**Symptom:** the light is red, "Gemma not reachable: using Balanced". Check 1 says FAIL. There is no Ollama icon (a small llama) in the menu bar.

**Check:** `curl -s http://127.0.0.1:11434/api/version` (nothing printed means it isn't running).

**Fix:** open **Ollama** from Applications, or from Spotlight. Wait a few seconds. If Ollama isn't installed, run **Install Lumi** again (see the README).

## 2. Gemma is not installed

**Symptom:** the light is red, "Gemma not reachable". Check 1 passes but check 2 fails.

**Check:** `ollama list` (or `curl -s http://127.0.0.1:11434/api/tags`). You should see `gemma3:4b`.

**Fix:** in Terminal run `ollama pull gemma3:4b` (about 3 GB), or run **Install Lumi** again.

## 3. Ollama is refusing Lumi (OLLAMA_ORIGINS)

**Symptom:** the light is red and says **"Gemma blocked (OLLAMA_ORIGINS)"**. This often happens after restarting or shutting down the Mac. Check 3b says FAIL with 403.

Firefox gives each add-on its own address (its "origin", starting with `moz-extension://`). Ollama only accepts requests from browser add-ons whose origin is listed in a setting called `OLLAMA_ORIGINS`. Lumi's installer saves Lumi's origin and adds a small login item (`com.lumi.ollama-origins`) that sets it every time you log in. But Ollama also starts at login, and if it starts before that login item runs, or without picking the setting up, it keeps refusing Lumi until Ollama itself is restarted. The setting being correct in Terminal does **not** mean the running Ollama has it; check 3b tests the running Ollama.

**Check:** `launchctl getenv OLLAMA_ORIGINS` should print Lumi's origin (`moz-extension://...`). Then test the running Ollama:
`curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "Origin: $(launchctl getenv OLLAMA_ORIGINS)" -d '{"model":"gemma3:4b"}' http://127.0.0.1:11434/api/show`
`200` means fine, `403` means Ollama is refusing Lumi.

**Fix (3a fails, the origin is not set):** run **Install Lumi** again from Downloads and let it finish. It sets the origin and offers to restart Ollama.

**Fix (3a passes but 3b fails, Ollama started without it):** restart Ollama so it reads the setting.

1. Click the Ollama icon in the menu bar and choose **Quit Ollama**.
2. Open Terminal and paste this, which starts Ollama with Lumi's setting:
   ```bash
   open -a Ollama --env "OLLAMA_ORIGINS=$(launchctl getenv OLLAMA_ORIGINS)"
   ```
   (Simply opening Ollama again usually works too, because apps opened after login normally pick up the setting. The command above makes sure of it.)
3. Wait about 10 seconds, run the one-shot check again, and look at the Thorough light.

If Ollama doesn't quit from the menu bar, run `osascript -e 'quit app "Ollama"'` first, then the command above.

## 4. Lumi's helper is missing or broken

**Symptom:** check 4 says WARN. Thorough checks pages by talking to Ollama directly, so a missing helper does not by itself turn the light red. The helper (`firefox_ctl`) connects Lumi to its command-line tool and passes along a few settings.

**Check:** `cat "$HOME/Library/Application Support/Mozilla/NativeMessagingHosts/firefox_ctl.json"`. The `"path"` it lists should exist and be runnable; on a Mac it is usually `~/.firefox-ctl/host.sh`, which starts Python.

**Fix:** run **Install Lumi** again, which registers the helper. Then quit and reopen Firefox.

## 5. Reload Lumi or restart Firefox

**Symptom:** every check passes, but the light is still red or Thorough still acts like Balanced.

**Fix:** quit Firefox completely (Cmd+Q) and open it again. If you updated Lumi recently, you can also reload it in `about:addons` (gear icon, then Reload, for temporary add-ons). You don't need to reinstall Lumi.

## After a restart (Lumi 2.1.9 and later)

Running **Install Lumi** from 2.1.9 or later updates the login helper (`com.lumi.ollama-origins`). After you log in it sets `OLLAMA_ORIGINS`, asks Ollama once, and if Ollama answers 403 (it started before the setting) it quits Ollama and reopens it with Lumi's origin. So the restart in check 3 should no longer be needed after a Mac restart.

## Still broken?

Copy the output of the one-shot check above, plus these, and send them along with a short description of what you see (including the hover text of the Thorough light):

```bash
sw_vers
curl -s http://127.0.0.1:11434/api/version; echo
curl -s http://127.0.0.1:11434/api/tags | tr ',' '\n' | grep '"name"'
launchctl getenv OLLAMA_ORIGINS; echo
grep "server config" ~/.ollama/logs/server.log | grep -o 'OLLAMA_ORIGINS:[^]]*]'
grep ' 403 ' ~/.ollama/logs/server.log | tail -n 5
launchctl print gui/$(id -u)/com.lumi.ollama-origins | grep -E 'runs|last exit'
```

The `server config` line shows which origins the running Ollama actually accepted when it started. If Lumi's `moz-extension://` origin isn't in it, Ollama needs a restart (check 3). Also mention the Lumi version (shown in `about:addons`) and whether the Mac was restarted recently.

## Windows

Ollama on Windows reads `OLLAMA_ORIGINS` from your user environment. If the Thorough light says "Gemma blocked (OLLAMA_ORIGINS)", run **Install Lumi** again. To restart Ollama, right-click its icon in the system tray, choose **Quit Ollama**, then open Ollama from the Start menu. To see the setting, run in PowerShell: `[Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS', 'User')`.
