# Blender models for KEY

KEY draws every object procedurally, but any of these slots can be replaced by
your own model. Export from Blender as **glTF Binary (.glb)**, name the file
exactly as below, put it in this folder, and rebuild (`npm run build`). Missing
files simply keep the built-in look.

| File | What it is | Fitted to (largest side) | Facing |
| --- | --- | --- | --- |
| `mothership.glb` | The crew's ship in each solar system. Right-click boards it. | 4.6 units | nose toward **+Z** (Blender: −Y forward / glTF +Z) |
| `shuttle.glb` | The mini ship each agent flies to tool planets | 0.7 units | nose toward **+Z** |
| `bridge.glb` | The bridge interior room (floor at y = 0) | 18 units | window toward **+Z**, command platform toward −Z, top at about z = −4.6 |
| `seat-command.glb` | The elevated command chair (advisor) | 2.1 units | sitter looks toward **+Z** |
| `seat.glb` | A crew chair | 1.7 units | sitter looks toward **+Z** |
| `hologram.glb` | The figure sitting in a seat (one per AI model) | 1.9 units | faces **+Z**, feet at y = 0 |
| `sun.glb` | A project's star | 3.2 units | — |
| `planet.glb` | Used for every tool planet (they keep their own colours only in the procedural version) | 2 × planet size | — |

Tips

- **Scale doesn't matter**: KEY scales each model so its largest side matches the table and centres it.
- **Y is up.** In the glTF exporter keep "+Y Up" ticked (the default).
- Use **emissive** materials for anything that should glow: KEY's bloom makes emissive parts shine.
- Keep it light: a few thousand triangles per ship, compressed textures (≤ 2K).
- Named objects the procedural versions animate — `engine` (engine glow, tinted by mission state), `nav` (blinking lights) on ships; `ring`, `wire`, `head`, `glow` on holograms — are animated on your models too if you use the same object names.
