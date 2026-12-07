# ned

Non-Euclidean Displays for Windows. Link any monitor edge to any other edge: the cursor that leaves one comes out of the other, at the same point along it.

## Use

1. Open ned. Your monitors are drawn to scale.
2. Click an edge, then the edge the cursor should come out of. Links work both ways.
3. Delete a link from the list, or turn teleporting off with the toggle.

Links are saved in `%APPDATA%\com.ned.app\links.json`. Teleporting runs while ned is open.

## Develop

```
bun install
bun run tauri dev
cd src-tauri && cargo test                                  # edge mapping
cd src-tauri && cargo test -- --ignored --test-threads=1    # real mouse hook; moves your cursor
```
