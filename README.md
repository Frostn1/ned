<p align="center">
  <img src="docs/img/readme-header.png" alt="ned: link any monitor edge to any other. The cursor comes out the other side. Windows, signed installer." width="760">
</p>

<p align="center">
  <img alt="Platform: Windows" src="docs/img/badges/platform.svg">
  <img alt="Installer: signed" src="docs/img/badges/signed.svg">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="docs/img/badges/license.svg"></a>
  <img alt="Built with Tauri 2" src="docs/img/badges/tauri.svg">
</p>

# ned

**Non-Euclidean Displays: link any monitor edge to any other edge.**

Windows only lets the cursor cross where two monitors touch. ned lets you link any two edges yourself, so leaving one edge puts the cursor on another, at the same point along it. Wrap the right edge of your last screen around to the left edge of your first, or make a portal between two screens that don't touch.

[Download](#download) · [How it works](#how-it-works) · [Examples](#examples) · [Limits](#limits) · [Develop](#develop)

<p align="center">
  <img src="docs/ned-ui.png" width="600" alt="The ned window: two 2560x1440 displays drawn to scale. A portal links the lower half of Display 1 right to Display 2 left, another links Display 1 top to Display 1 bottom, and both are listed in the bar at the bottom">
  <br>
  <sub>The real ned window: two portals made by dragging edge to edge, one resized to half its edge.</sub>
</p>

## The idea

Monitors sit side by side, but nothing says the cursor has to stop at a dead edge. Two screens next to each other: the outer edges are walls. With one link, the far right of the right screen opens onto the far left of the left one, so the cursor goes round instead of back across. Any edge can lead to any other edge, top to side included.

## How it works

<p align="center">
  <img src="docs/img/how-it-works.png" width="600" alt="Display 1's right edge is linked to Display 2's left edge. The cursor leaves 50% down Display 1's right edge and lands 50% down Display 2's left edge, 4 px in. ned uses a WH_MOUSE_LL hook on its own thread, per-monitor DPI v2 physical pixels, SetCursorPos on a linked crossing, and swallows the original move. Links live in links.json in %APPDATA%\com.ned.app.">
</p>

- **WH_MOUSE_LL hook.** A low-level mouse hook runs on its own thread with its own message loop. It never blocks, so Windows doesn't drop it.
- **Proportional mapping.** Leave 25% of the way along one edge and you arrive 25% of the way along the other, even when the edges are different lengths or one is horizontal and the other vertical.
- **No bounce.** On a linked crossing ned calls `SetCursorPos` and swallows the original move. The cursor lands 4 px inside the target edge, so arriving never counts as leaving.
- **DPI aware.** The hook and the monitor list both use per-monitor DPI v2, so everything is in physical pixels on mixed-scale setups.
- **Links work both ways.** One link from A to B also takes the cursor from B to A.

## Download

1. Download `ned_<version>_x64-setup.exe` from the [latest release](https://github.com/Frostn1/ned/releases/latest) and run it. The installer and `ned.exe` are signed with Azure Artifact Signing.
2. Open ned. Your monitors are drawn to scale.
3. Drag from one edge onto the edge the cursor should come out of. Drag a portal's round ends to cover only part of an edge, drag its bar to slide it, and press Delete to remove it. The toggle switches teleporting off.

Links and the on/off switch are saved in `%APPDATA%\com.ned.app\links.json`.

## Examples

- **Wrap around.** Link the right edge of your rightmost screen to the left edge of your leftmost one. Keep going right and you come back on the left.
- **Portal.** Link the edges of two screens that don't touch, so the cursor jumps between them without crossing a third.
- **Top to side.** Link a top edge to a left or right edge. The position maps by fraction, so the middle of the top edge comes out halfway down the side.

## Limits

- Windows only.
- Teleporting runs while the ned window is open. Closing the window quits ned.
- Portals on the same edge can't overlap. A new portal over an old one replaces it.
- Links are stored by Windows display name (`\.\DISPLAY1`). If Windows renumbers your displays, link them again.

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
cd src-tauri && cargo test                                 # edge mapping
cd src-tauri && cargo test -- --ignored --test-threads=1   # real mouse hook; moves your cursor
```

<p align="center">
  <img src="docs/img/footer.png" width="760" alt="ned">
</p>

<p align="center"><sub>Licensed under <a href="LICENSE">GPL-3.0</a>.</sub></p>
