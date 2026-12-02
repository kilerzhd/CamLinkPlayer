# CamLink Player 🎮

An ultra-low-latency console monitor designed for HDMI USB capture cards (Elgato Cam Link, Ugreen, AverMedia, MS2109/MS2130, etc.). Play your PS5, Nintendo Switch, or Xbox directly on your PC screen with near-instantaneous response and zero-delay audio.

## ✨ Key Features

- **⚡ Dual Low-Latency Display Engine**:
  - **WebGL2 Direct Worker (`desynchronized`)**: Pulls raw `VideoFrame` buffers (`maxBufferSize: 1`) directly from UVC into a dedicated GPU worker to bypass Chromium's VSync smoothness queue.
  - **Direct Hardware Overlay**: Native `<video>` pipeline with `LowDelayVideoRenderingOnLiveStream` and Windows DirectComposition / MPO promotion for tear-free VSync.
- **📊 Live Telemetry HUD**: Real-time negotiated resolution, FPS, frame interval (`ms`), active engine, and audio latency (`T` to pin).
- **🎨 Zero-Latency GPU Picture Tuning**: Single-pass shader for **Full RGB Range (16–235 ➔ 0–255)** (fixes washed-out HDMI blacks), **CAS Sharpness**, Contrast, Saturation, and Brightness.
- **🔊 Zero-Delay WebAudio & Output Routing**: Direct 48 kHz audio bypass at `0 ms` with adjustable A/V sync offset (`0–250 ms`) and dedicated PC output device selection (`setSinkId`).
- **🖥️ Pro Gaming Monitor OSD**: Compact auto-hiding bottom dock, instant PNG screenshots saved to `Pictures/CamLink Captures` + copied to clipboard (`S`), Always-on-Top (`P`), and multi-monitor anti-throttling.

## ⌨️ Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `F` / Double-Click | Toggle Fullscreen |
| `M` | Mute / Unmute Audio |
| `+` / `-` | Adjust Volume |
| `S` | Instant Screenshot (Disk + Clipboard) |
| `T` | Pin / Auto-hide FPS & Latency HUD |
| `P` | Pin Window Always-on-Top |
| `R` | Reconnect USB Capture Stream |
| `H` | Show / Hide OSD |

## 🛠️ Development

```bash
npm install
npm start
```

Build the Windows installer (`.exe`):

```bash
npm run build
```
