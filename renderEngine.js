/**
 * Ultra-Low Latency Dual Render Engine for CamLink Player
 *
 * Modes:
 * 1. 'webgl-direct' (Ultra-Low Latency):
 *    Pulls raw VideoFrames directly from MediaStreamTrackProcessor on arrival and
 *    renders them inside a dedicated Web Worker onto an OffscreenCanvas with
 *    WebGL2 `{ desynchronized: true, alpha: false }`, bypassing Chromium's
 *    VideoRendererAlgorithm smoothing queue and DOM compositor VSync delay.
 *    Also executes zero-cost single-pass GPU image enhancements (HDMI Full-Range
 *    16-235 expansion, CAS-lite sharpening, contrast, saturation, brightness).
 *
 * 2. 'native-video' (Hardware VSync Overlay):
 *    Routes MediaStream directly to <video autoplay playsinline muted> with
 *    LowDelayVideoRenderingOnLiveStream, allowing Windows DirectComposition / MPO
 *    hardware overlays for tear-free VSync presentation.
 */

const WORKER_SOURCE = `
let gl = null;
let canvasRef = null;
let program = null;
let tex = null;
let uniforms = {};
let running = false;
let readerRef = null;
let pendingScreenshot = false;

let params = {
  sharpness: 0.0,
  fullRange: 0.0,
  contrast: 1.0,
  brightness: 0.0,
  saturation: 1.0
};

const VS_SRC = \`#version 300 es
out vec2 v_uv;
void main() {
  // Fullscreen triangle (faster than quad: 3 vertices, zero diagonal seam)
  vec2 pos = vec2(
    (gl_VertexID == 1) ? 3.0 : -1.0,
    (gl_VertexID == 2) ? 3.0 : -1.0
  );
  v_uv = vec2((pos.x + 1.0) * 0.5, (1.0 - pos.y) * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}
\`;

const FS_SRC = \`#version 300 es
precision mediump float;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_sharpness;
uniform float u_fullRange;
uniform float u_contrast;
uniform float u_brightness;
uniform float u_saturation;

void main() {
  vec3 c = texture(u_tex, v_uv).rgb;

  if (u_sharpness > 0.005) {
    vec3 n = texture(u_tex, v_uv + vec2(0.0, -u_texel.y)).rgb;
    vec3 s = texture(u_tex, v_uv + vec2(0.0,  u_texel.y)).rgb;
    vec3 e = texture(u_tex, v_uv + vec2( u_texel.x, 0.0)).rgb;
    vec3 w = texture(u_tex, v_uv + vec2(-u_texel.x, 0.0)).rgb;
    vec3 neighbors = (n + s + e + w) * 0.25;
    c = c + (c - neighbors) * (u_sharpness * 1.75);
  }

  if (u_fullRange > 0.5) {
    c = (c - (16.0 / 255.0)) * (255.0 / 219.0);
  }

  c = (c - 0.5) * u_contrast + 0.5 + u_brightness;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, u_saturation);

  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
\`;

function compileShader(context, type, src) {
  const sh = context.createShader(type);
  context.shaderSource(sh, src);
  context.compileShader(sh);
  if (!context.getShaderParameter(sh, context.COMPILE_STATUS)) {
    const info = context.getShaderInfoLog(sh);
    context.deleteShader(sh);
    throw new Error('Shader compile failed: ' + info);
  }
  return sh;
}

function initGL(offscreen) {
  canvasRef = offscreen;
  gl = offscreen.getContext('webgl2', {
    desynchronized: true,
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false
  });

  if (!gl) {
    throw new Error('WebGL2 unavailable on OffscreenCanvas');
  }

  const vs = compileShader(gl, gl.VERTEX_SHADER, VS_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FS_SRC);
  program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('Program link failed: ' + gl.getProgramInfoLog(program));
  }

  gl.useProgram(program);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  uniforms = {
    tex: gl.getUniformLocation(program, 'u_tex'),
    texel: gl.getUniformLocation(program, 'u_texel'),
    sharpness: gl.getUniformLocation(program, 'u_sharpness'),
    fullRange: gl.getUniformLocation(program, 'u_fullRange'),
    contrast: gl.getUniformLocation(program, 'u_contrast'),
    brightness: gl.getUniformLocation(program, 'u_brightness'),
    saturation: gl.getUniformLocation(program, 'u_saturation')
  };

  tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  gl.uniform1i(uniforms.tex, 0);
  applyUniforms();
}

function applyUniforms() {
  if (!gl || !program) return;
  gl.useProgram(program);
  gl.uniform1f(uniforms.sharpness, params.sharpness);
  gl.uniform1f(uniforms.fullRange, params.fullRange ? 1.0 : 0.0);
  gl.uniform1f(uniforms.contrast, params.contrast);
  gl.uniform1f(uniforms.brightness, params.brightness);
  gl.uniform1f(uniforms.saturation, params.saturation);
}

async function captureFrameToDataUrl(frame) {
  try {
    const snap = new OffscreenCanvas(frame.displayWidth, frame.displayHeight);
    const ctx2d = snap.getContext('2d', { alpha: false });
    ctx2d.drawImage(frame, 0, 0, snap.width, snap.height);
    const blob = await snap.convertToBlob({ type: 'image/png' });
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    self.postMessage({ type: 'screenshot-ready', dataUrl: 'data:image/png;base64,' + btoa(binary) });
  } catch (err) {
    self.postMessage({ type: 'screenshot-error', error: err.message });
  }
}

async function runLoop(readable) {
  running = true;
  readerRef = readable.getReader();

  let frameCount = 0;
  let lastStatsAt = performance.now();
  let lastFrameUs = null;
  let avgIntervalMs = 0;

  try {
    while (running) {
      const { value: frame, done } = await readerRef.read();
      if (done || !frame) break;

      if (!running) {
        frame.close();
        break;
      }

      const w = frame.displayWidth || frame.codedWidth;
      const h = frame.displayHeight || frame.codedHeight;

      if (canvasRef.width !== w || canvasRef.height !== h) {
        canvasRef.width = w;
        canvasRef.height = h;
        gl.viewport(0, 0, w, h);
        gl.uniform2f(uniforms.texel, 1.0 / w, 1.0 / h);
      }

      if (pendingScreenshot) {
        pendingScreenshot = false;
        // Kick off async snapshot copy before closing frame
        await captureFrameToDataUrl(frame);
      }

      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // Flush command buffer immediately to DirectComposition swapchain
      gl.flush();

      const ts = frame.timestamp; // microseconds
      frame.close();

      frameCount++;
      if (ts != null && lastFrameUs != null) {
        const dtMs = (ts - lastFrameUs) / 1000.0;
        if (dtMs > 1 && dtMs < 200) {
          avgIntervalMs = avgIntervalMs === 0 ? dtMs : avgIntervalMs * 0.85 + dtMs * 0.15;
        }
      }
      lastFrameUs = ts;

      const now = performance.now();
      const elapsed = now - lastStatsAt;
      if (elapsed >= 500) {
        const fps = (frameCount * 1000) / elapsed;
        self.postMessage({
          type: 'telemetry',
          fps: Math.round(fps * 10) / 10,
          frameTimeMs: avgIntervalMs > 0 ? Math.round(avgIntervalMs * 10) / 10 : (fps > 0 ? Math.round((1000 / fps) * 10) / 10 : 0),
          width: w,
          height: h,
          engine: 'webgl-direct'
        });
        frameCount = 0;
        lastStatsAt = now;
      }
    }
  } catch (err) {
    if (running) {
      self.postMessage({ type: 'error', error: err.message });
    }
  }
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      params = Object.assign(params, msg.params || {});
      initGL(msg.canvas);
      runLoop(msg.readable);
    } catch (err) {
      self.postMessage({ type: 'error', error: err.message });
    }
  } else if (msg.type === 'params') {
    params = Object.assign(params, msg.params || {});
    applyUniforms();
  } else if (msg.type === 'screenshot') {
    pendingScreenshot = true;
  } else if (msg.type === 'stop') {
    running = false;
    if (readerRef) {
      try { await readerRef.cancel(); } catch (_) {}
      readerRef = null;
    }
    self.close();
  }
};
`;

class LowLatencyRenderEngine {
  constructor({ container, videoElement, onTelemetry, onFallback }) {
    this.container = container;
    this.videoElement = videoElement;
    this.onTelemetry = onTelemetry;
    this.onFallback = onFallback;

    this.activeMode = null; // 'webgl-direct' | 'native-video'
    this.worker = null;
    this.workerUrl = null;
    this.canvasElement = null;
    this.aspectMode = 'contain'; // 'contain' | 'cover' | 'fill'
    this.rvfcHandle = null;
    this.nativeStatsTimer = null;
    this.screenshotResolver = null;

    this.imageParams = {
      sharpness: 0,
      fullRange: false,
      contrast: 1,
      brightness: 0,
      saturation: 1
    };
  }

  supportsDirectWorker() {
    return (
      typeof window.MediaStreamTrackProcessor === 'function' &&
      typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function'
    );
  }

  setAspectMode(mode) {
    this.aspectMode = mode || 'contain';
    this._applyAspectStyles();
  }

  _applyAspectStyles() {
    const fit = this.aspectMode; // 'contain', 'cover', 'fill'
    if (this.videoElement) {
      this.videoElement.style.objectFit = fit;
    }
    if (this.canvasElement) {
      this.canvasElement.style.objectFit = fit;
    }
  }

  setImageParams(nextParams) {
    this.imageParams = Object.assign(this.imageParams, nextParams);

    if (this.activeMode === 'webgl-direct' && this.worker) {
      this.worker.postMessage({ type: 'params', params: this.imageParams });
      if (this.videoElement) {
        this.videoElement.style.filter = 'none';
      }
    } else if (this.activeMode === 'native-video' && this.videoElement) {
      // IMPORTANT: Keep filter strictly 'none' when defaults are untouched so
      // Windows DirectComposition / MPO Hardware Overlay stays active!
      const isDefault =
        Math.abs(this.imageParams.contrast - 1) < 0.01 &&
        Math.abs(this.imageParams.brightness) < 0.005 &&
        Math.abs(this.imageParams.saturation - 1) < 0.01 &&
        !this.imageParams.fullRange;

      if (isDefault) {
        this.videoElement.style.filter = 'none';
      } else {
        const c = this.imageParams.contrast * (this.imageParams.fullRange ? 1.164 : 1);
        const b = 1 + this.imageParams.brightness - (this.imageParams.fullRange ? 0.062 : 0);
        const s = this.imageParams.saturation;
        this.videoElement.style.filter = `contrast(${c.toFixed(3)}) brightness(${b.toFixed(3)}) saturate(${s.toFixed(3)})`;
      }
    }
  }

  async start(stream, requestedMode = 'webgl-direct') {
    this.stop();

    const track = stream.getVideoTracks()[0];
    if (!track) {
      throw new Error('No video track found in MediaStream');
    }

    if (requestedMode === 'webgl-direct' && this.supportsDirectWorker()) {
      try {
        await this._startWebGLDirect(track, stream);
        return 'webgl-direct';
      } catch (err) {
        console.warn('WebGL direct engine failed, falling back to native video:', err);
        if (this.onFallback) this.onFallback(err);
      }
    }

    await this._startNativeVideo(stream);
    return 'native-video';
  }

  async _startWebGLDirect(track, streamFallbackRef) {
    this.activeMode = 'webgl-direct';

    // Hide native video element and ensure it does not decode in parallel
    this.videoElement.pause();
    this.videoElement.srcObject = null;
    this.videoElement.classList.add('hidden');

    // Create fresh canvas for OffscreenCanvas transfer
    const canvas = document.createElement('canvas');
    canvas.id = 'stream-canvas';
    canvas.className = 'stream-surface';
    canvas.style.objectFit = this.aspectMode;
    this.container.insertBefore(canvas, this.videoElement);
    this.canvasElement = canvas;

    const offscreen = canvas.transferControlToOffscreen();
    const processor = new window.MediaStreamTrackProcessor({
      track,
      maxBufferSize: 1
    });

    const blob = new Blob([WORKER_SOURCE], { type: 'application/javascript' });
    this.workerUrl = URL.createObjectURL(blob);
    this.worker = new Worker(this.workerUrl);

    this.worker.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'telemetry') {
        if (this.onTelemetry) this.onTelemetry(msg);
      } else if (msg.type === 'screenshot-ready') {
        if (this.screenshotResolver) {
          this.screenshotResolver(msg.dataUrl);
          this.screenshotResolver = null;
        }
      } else if (msg.type === 'screenshot-error') {
        if (this.screenshotResolver) {
          this.screenshotResolver(null);
          this.screenshotResolver = null;
        }
      } else if (msg.type === 'error') {
        console.error('Worker render error, switching to native video:', msg.error);
        if (streamFallbackRef && streamFallbackRef.active) {
          this._startNativeVideo(streamFallbackRef);
          if (this.onFallback) this.onFallback(new Error(msg.error));
        }
      }
    };

    this.worker.postMessage(
      {
        type: 'init',
        canvas: offscreen,
        readable: processor.readable,
        params: this.imageParams
      },
      [offscreen, processor.readable]
    );
  }

  async _startNativeVideo(stream) {
    this._cleanupWorker();
    this.activeMode = 'native-video';

    this.videoElement.classList.remove('hidden');
    this.videoElement.muted = true;
    this.videoElement.playsInline = true;
    this.videoElement.disablePictureInPicture = true;
    this.videoElement.srcObject = stream;
    this._applyAspectStyles();
    this.setImageParams(this.imageParams);

    try {
      await this.videoElement.play();
    } catch (err) {
      console.warn('videoElement.play() warning:', err);
    }

    this._startNativeTelemetry();
  }

  _startNativeTelemetry() {
    let frames = 0;
    let lastTime = performance.now();
    let avgLatencyMs = 0;

    if (typeof this.videoElement.requestVideoFrameCallback === 'function') {
      const onFrame = (_now, metadata) => {
        if (this.activeMode !== 'native-video') return;
        frames++;

        if (metadata.captureTime && metadata.expectedDisplayTime) {
          const delta = metadata.expectedDisplayTime - metadata.captureTime;
          if (delta > 0 && delta < 500) {
            avgLatencyMs = avgLatencyMs === 0 ? delta : avgLatencyMs * 0.85 + delta * 0.15;
          }
        }

        const t = performance.now();
        const elapsed = t - lastTime;
        if (elapsed >= 500) {
          const fps = (frames * 1000) / elapsed;
          const quality = this.videoElement.getVideoPlaybackQuality
            ? this.videoElement.getVideoPlaybackQuality()
            : null;
          if (this.onTelemetry) {
            this.onTelemetry({
              fps: Math.round(fps * 10) / 10,
              frameTimeMs:
                avgLatencyMs > 0
                  ? Math.round(avgLatencyMs * 10) / 10
                  : fps > 0
                  ? Math.round((1000 / fps) * 10) / 10
                  : 0,
              droppedFrames: quality ? quality.droppedVideoFrames : 0,
              width: this.videoElement.videoWidth,
              height: this.videoElement.videoHeight,
              engine: 'native-video'
            });
          }
          frames = 0;
          lastTime = t;
        }

        this.rvfcHandle = this.videoElement.requestVideoFrameCallback(onFrame);
      };
      this.rvfcHandle = this.videoElement.requestVideoFrameCallback(onFrame);
    }
  }

  async captureScreenshot() {
    if (this.activeMode === 'webgl-direct' && this.worker) {
      return new Promise((resolve) => {
        const timeout = setTimeout(() => {
          this.screenshotResolver = null;
          resolve(null);
        }, 1500);
        this.screenshotResolver = (dataUrl) => {
          clearTimeout(timeout);
          resolve(dataUrl);
        };
        this.worker.postMessage({ type: 'screenshot' });
      });
    }

    if (this.activeMode === 'native-video' && this.videoElement.videoWidth > 0) {
      const canvas = document.createElement('canvas');
      canvas.width = this.videoElement.videoWidth;
      canvas.height = this.videoElement.videoHeight;
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.drawImage(this.videoElement, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png');
    }

    return null;
  }

  _cleanupWorker() {
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'stop' });
      } catch (_) {}
      this.worker = null;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    if (this.canvasElement) {
      this.canvasElement.remove();
      this.canvasElement = null;
    }
  }

  stop() {
    if (this.rvfcHandle && this.videoElement && this.videoElement.cancelVideoFrameCallback) {
      this.videoElement.cancelVideoFrameCallback(this.rvfcHandle);
      this.rvfcHandle = null;
    }
    this._cleanupWorker();
    if (this.videoElement) {
      this.videoElement.pause();
      this.videoElement.srcObject = null;
    }
    this.activeMode = null;
  }
}

module.exports = { LowLatencyRenderEngine };
