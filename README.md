<p align="center">
  <img src="docs/img/readme-header.png" alt="ned: link any monitor edge to any other. The cursor comes out the other side. Windows and macOS." width="760">
</p>

<p align="center">
  <img alt="Platform: Windows and macOS" src="docs/img/badges/platform.svg">
  <img alt="Installer: signed" src="docs/img/badges/signed.svg">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="docs/img/badges/license.svg"></a>
  <img alt="Built with Tauri 2" src="docs/img/badges/tauri.svg">
</p>

# ned

**Non-Euclidean Displays: link any monitor edge to any other edge.**

Windows and macOS only let the cursor cross where two monitors touch. ned lets you link any two edges yourself, so leaving one edge puts the cursor on another, at the same point along it. Wrap the right edge of your last screen around to the left edge of your first, or make a portal between two screens that don't touch.

[Download](#download) · [How it works](#how-it-works) · [Examples](#examples) · [Limits](#limits) · [Develop](#develop)

<p align="center">
  <img src="docs/ned-ui.png" width="600" alt="The ned window: two 2560x1440 monitors drawn to scale with their model names. One portal wraps the right edge of one monitor round to the left edge of the other, another joins the two top edges, and both are listed in the bar at the bottom">
  <br>
  <sub>The real ned window on Windows: two portals made by dragging edge to edge, one resized to half its edge, each in its own colour.</sub>
</p>

## The idea

Monitors sit side by side, but nothing says the cursor has to stop at a dead edge. Two screens next to each other: the outer edges are walls. With one link, the far right of the right screen opens onto the far left of the left one, so the cursor goes round instead of back across. Any edge can lead to any other edge, top to side included.

## How it works

<p align="center">
  <img src="docs/img/how-it-works.png" width="600" alt="Display 1's right edge is linked to Display 2's left edge. The cursor leaves 50% down Display 1's right edge and lands 50% down Display 2's left edge, 4 px in. On Windows ned uses a WH_MOUSE_LL hook and SetCursorPos, on macOS a CGEventTap and CGWarpMouseCursorPosition; the original move is swallowed, portals are kept per monitor setup, and ned keeps running in the tray or menu bar.">
</p>

- **WH_MOUSE_LL hook on Windows.** A low-level mouse hook runs on its own thread with its own message loop. It never blocks, so Windows doesn't drop it.
- **CGEventTap on macOS.** An event tap watches mouse moves and drags; a crossing warps the cursor with `CGWarpMouseCursorPosition`. It needs Accessibility access, which ned asks for on first run.
- **Proportional mapping.** Leave 25% of the way along one edge and you arrive 25% of the way along the other, even when the edges are different lengths or one is horizontal and the other vertical.
- **No bounce.** On a linked crossing ned moves the cursor (`SetCursorPos` / `CGWarpMouseCursorPosition`) and swallows the original move. The cursor lands 4 px inside the target edge, so arriving never counts as leaving.
- **DPI aware.** On Windows the hook and the monitor list both use per-monitor DPI v2 physical pixels; on macOS both use the same global point space, so mixed Retina setups line up.
- **Links work both ways.** One link from A to B also takes the cursor from B to A.
- **Stable display ids.** Portals are saved against the monitor's device path (Windows) or display UUID (macOS), so renumbered displays keep their portals. Older name-based files are converted on load.
- **Portals per monitor setup.** Unplug a display and its portals go inactive but stay saved. Plug it back in and they work again. A setup ned hasn't seen starts with only the portals whose displays are all there.
- **Follows display changes.** A change of resolution, scaling, arrangement or main display re-lays out the window and the teleport at once (`WM_DISPLAYCHANGE` on Windows, `CGDisplayRegisterReconfigurationCallback` on macOS).
- **Live screens.** Each display in the window shows a thumbnail of what's on it, refreshed every 1, 2 or 5 seconds while the window is open, or not at all if you turn it off in Settings. On macOS that needs Screen Recording access, which ned only asks for when you turn live screens on; until then it shows the wallpaper.
- **Runs in the tray.** Closing the window keeps ned running in the tray or menu bar, with Enable ned, Open ned, Settings…, Website, Start at login and Quit. On Windows the icon is moved out of the overflow the first time it appears.
- **On/off.** The switch in the title bar, the tray, or a global shortcut (Ctrl+Alt+N, Cmd+Option+N on a Mac, rebindable) turns all portals off and on. Right-click a portal to disable just that one.
- **Settings.** The gear or Ctrl+, (Cmd+, on a Mac): start at login, the shortcut, live screens and their refresh rate, the crossing inset, a deadzone at screen corners, saved monitor setups, and About.

## Download

Get both from the [latest release](https://github.com/Frostn1/ned/releases/latest).

**Windows:** run `ned_<version>_x64-setup.exe`. The installer and `ned.exe` are signed with Azure Artifact Signing.

**macOS:** open `ned_<version>_universal.dmg` and drag ned to Applications. The Mac build is not signed or notarized yet, so the first time, right-click ned in Applications and choose **Open**, then **Open** again. ned then asks for Accessibility access (System Settings → Privacy & Security → Accessibility); turn it on for ned.

Then:

1. Open ned. Your monitors are drawn to scale.
2. Drag from one edge onto the edge the cursor should come out of. Each portal gets its own colour.
3. Select a portal and drag its ends to cover only part of an edge, drag the middle to slide it, and press Delete to remove it. One edge can hold several portals side by side.
4. Close the window and ned keeps running in the tray or menu bar. Turn on **Start at login** to have it there after a restart.

Portals and the Pause state are saved in `%APPDATA%\com.ned.app\links.json` on Windows and `~/Library/Application Support/com.ned.app/links.json` on macOS.

## Examples

- **Wrap around.** Link the right edge of your rightmost screen to the left edge of your leftmost one. Keep going right and you come back on the left.
- **Portal.** Link the edges of two screens that don't touch, so the cursor jumps between them without crossing a third.
- **Top to side.** Link a top edge to a left or right edge. The position maps by fraction, so the middle of the top edge comes out halfway down the side.

## Limits

- The macOS build is not signed or notarized, so macOS asks you to confirm the first launch.
- On macOS, the build, unit tests and a start-up check run in CI; the teleport itself has been tested on Windows hardware only.
- Portals on the same edge can't overlap. Dropping a new portal on a part that's already taken is refused; shrink or move the old one first.
- Moving monitors in the ned window only tidies the view. It doesn't change the display arrangement in Windows or macOS settings.

## Docs

| Guides | Examples |
|---|---|
| [Download](#download) | [Wrap around](#examples) |
| [How it works](#how-it-works) | [Portal](#examples) |
| [Develop](#develop) | [Top to side](#examples) |

## Develop

```sh
bun install
bun run tauri dev
cd src-tauri && cargo test --lib                           # edge mapping, links.json migration
cd src-tauri && cargo test --lib -- --ignored --test-threads=1   # Windows: real mouse hook; moves your cursor
```

<p align="center">
  <img src="docs/img/footer.png" width="760" alt="ned">
</p>

<p align="center"><sub>Licensed under <a href="LICENSE">GPL-3.0</a>.</sub></p>
