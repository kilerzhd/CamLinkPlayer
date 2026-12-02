const { ipcRenderer } = require('electron');
const translations = require('./translations');
const { LowLatencyRenderEngine } = require('./renderEngine');

// --- DOM Elements ---
const videoContainer = document.getElementById('video-container');
const videoElement = document.getElementById('stream-video');
const standbyScreen = document.getElementById('standby-screen');
const standbySubtitle = document.getElementById('standby-subtitle');
const standbyStartBtn = document.getElementById('standby-start-btn');

// Telemetry HUD & Toast
const telemetryHud = document.getElementById('telemetry-hud');
const hudRes = document.getElementById('hud-res');
const hudFps = document.getElementById('hud-fps');
const hudFrametime = document.getElementById('hud-frametime');
const hudEngine = document.getElementById('hud-engine');
const hudAudioLat = document.getElementById('hud-audio-lat');
const toastContainer = document.getElementById('toast-container');

// OSD Overlay, Tabs & Quick Bar
const uiOverlay = document.getElementById('ui-overlay');
const osdDrawer = document.getElementById('osd-drawer');
const closeDrawerBtn = document.getElementById('close-drawer-btn');
const tabButtons = document.querySelectorAll('.tab-btn');
const tabPanes = document.querySelectorAll('.tab-pane');

const startBtn = document.getElementById('start-btn');
const reconnectBtn = document.getElementById('reconnect-btn');
const quickMuteBtn = document.getElementById('quick-mute-btn');
const screenshotBtn = document.getElementById('screenshot-btn');
const pinWindowBtn = document.getElementById('pin-window-btn');
const hudToggleBtn = document.getElementById('hud-toggle-btn');
const fullscreenBtn = document.getElementById('fullscreen-btn');

// Tab 1: Sources & Latency
const videoSelect = document.getElementById('video-source');
const refreshDevicesBtn = document.getElementById('refresh-devices-btn');
const resolutionPresetSelect = document.getElementById('resolution-preset');
const renderModeSelect = document.getElementById('render-mode');

// Tab 2: Audio & Sync
const audioSelect = document.getElementById('audio-source');
const audioOutputSelect = document.getElementById('audio-output');
const volumeSlider = document.getElementById('volume-control');
const volumeValText = document.getElementById('volume-val');
const muteCheckbox = document.getElementById('mute-control');
const delaySlider = document.getElementById('audio-delay');
const delayValText = document.getElementById('delay-val');
const delayPresetBtns = document.querySelectorAll('.delay-preset-btn');

// Tab 3: Image & Display
const aspectModeSelect = document.getElementById('aspect-mode');
const fullRangeToggle = document.getElementById('full-range-toggle');
const sharpnessSlider = document.getElementById('sharpness-slider');
const sharpnessValText = document.getElementById('sharpness-val');
const contrastSlider = document.getElementById('contrast-slider');
const contrastValText = document.getElementById('contrast-val');
const saturationSlider = document.getElementById('saturation-slider');
const saturationValText = document.getElementById('saturation-val');
const brightnessSlider = document.getElementById('brightness-slider');
const brightnessValText = document.getElementById('brightness-val');
const resetImageBtn = document.getElementById('reset-image-btn');

// Tab 4: System & Updates
const languageSelect = document.getElementById('language-select');
const openCapturesBtn = document.getElementById('open-captures-btn');
const updateBtn = document.getElementById('update-btn');
const appVersionLabel = document.getElementById('app-version-label');
const updateNotification = document.getElementById('update-notification');
const updateMessage = document.getElementById('update-message');
const updateActionBtn = document.getElementById('update-action-btn');

// --- Resolution / FPS Presets ---
const RESOLUTION_PRESETS = {
  auto: { label: 'Auto', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } },
  '720p60': { width: { exact: 1280 }, height: { exact: 720 }, frameRate: { ideal: 60, min: 50 } },
  '1080p60': { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60, min: 50 } },
  '1080p120': { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 120, min: 60 } },
  '1440p60': { width: { ideal: 2560 }, height: { ideal: 1440 }, frameRate: { ideal: 60 } },
  '4k60': { width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 60 } }
};

// --- Application State ---
let currentLang = 'fr';
let currentVideoStream = null;
let currentAudioStream = null;
let idleTimer = null;
let hideVisibilityTimer = null;
let isPlaying = false;
let isStartingStream = false;
let isMuted = false;
let isPinnedHud = false;
let isAlwaysOnTop = false;
let activeTab = null; // null = drawer closed (slim quick bar only)

// Web Audio Low-Latency Graph
let audioCtx = null;
let audioSourceNode = null;
let audioDelayNode = null;
let gainNode = null;
let isDelayConnected = false;

// Instantiate Dual Low-Latency Render Engine
const renderEngine = new LowLatencyRenderEngine({
  container: videoContainer,
  videoElement,
  onTelemetry: handleTelemetry,
  onFallback: () => {
    const t = translations[currentLang];
    renderModeSelect.value = 'native-video';
    showToast(t.toastFallbackNative, 'info');
  }
});

// --- Initialization ---
async function init() {
  try {
    // 1. Language
    const savedLang = localStorage.getItem('camlinkLanguage');
    if (savedLang === 'en' || savedLang === 'fr') {
      currentLang = savedLang;
    } else {
      const sys = navigator.language.split('-')[0];
      if (sys === 'en' || sys === 'fr') currentLang = sys;
    }
    languageSelect.value = currentLang;

    // 2. Audio & Delay Settings (Default delay is now 0ms for minimum latency!)
    const savedDelay = localStorage.getItem('camlinkAudioDelayV2');
    const delayVal = savedDelay !== null ? parseInt(savedDelay, 10) : 0;
    delaySlider.value = delayVal;
    delayValText.textContent = `${delayVal} ms`;

    const savedVolume = localStorage.getItem('camlinkVolume');
    if (savedVolume !== null) {
      volumeSlider.value = savedVolume;
      volumeValText.textContent = `${savedVolume}%`;
    }

    isMuted = localStorage.getItem('camlinkMuted') === 'true';
    syncMuteUI();

    // 3. Render Engine & Resolution Preset
    const savedRenderMode = localStorage.getItem('camlinkRenderMode') || 'webgl-direct';
    renderModeSelect.value = savedRenderMode;

    const savedResPreset = localStorage.getItem('camlinkResPreset') || '1080p60';
    if (RESOLUTION_PRESETS[savedResPreset]) {
      resolutionPresetSelect.value = savedResPreset;
    }

    // 4. Image & Aspect Settings
    const savedAspect = localStorage.getItem('camlinkAspectMode') || 'contain';
    aspectModeSelect.value = savedAspect;
    renderEngine.setAspectMode(savedAspect);

    loadImageSettings();

    // 5. Pinned HUD & Drawer State
    isPinnedHud = localStorage.getItem('camlinkPinHud') === 'true';
    hudToggleBtn.classList.toggle('active', isPinnedHud);
    updateHudVisibility();

    const savedDrawerTab = localStorage.getItem('camlinkOpenTab');
    if (savedDrawerTab && savedDrawerTab !== 'closed') {
      setActiveTab(savedDrawerTab, false);
    } else {
      setActiveTab(null, false);
    }

    // 6. Query main process version & window state
    ipcRenderer.invoke('get-app-info').then((info) => {
      if (info && info.version) {
        appVersionLabel.textContent = `v${info.version}`;
      }
      if (info && info.isAlwaysOnTop) {
        isAlwaysOnTop = true;
        pinWindowBtn.classList.add('active');
      }
    }).catch(() => {});

    // 7. Fast Device Enumeration (avoids opening & closing webcam unnecessarily!)
    let devices = await navigator.mediaDevices.enumerateDevices();
    const hasLabels = devices.some((d) => d.label && d.label.trim().length > 0);
    if (!hasLabels) {
      // First-time OS permission prompt only if device labels are masked
      await navigator.mediaDevices
        .getUserMedia({ video: true, audio: false })
        .then((s) => s.getTracks().forEach((tr) => tr.stop()))
        .catch((err) => console.warn('Initial permission probe failed:', err));
    }

    await getDevices();
    updateUI(false);

    // 8. Auto-start capture card feed immediately if found
    if (videoSelect.value) {
      await startStream();
    } else {
      // Open Sources tab automatically if no device is selected
      setActiveTab('latency', false);
    }
  } catch (err) {
    console.error('Initialization error:', err);
  }
}

function loadImageSettings() {
  const fullRange = localStorage.getItem('camlinkFullRange') === 'true';
  const sharpness = parseInt(localStorage.getItem('camlinkSharpness') || '0', 10);
  const contrast = parseInt(localStorage.getItem('camlinkContrast') || '100', 10);
  const saturation = parseInt(localStorage.getItem('camlinkSaturation') || '100', 10);
  const brightness = parseInt(localStorage.getItem('camlinkBrightness') || '0', 10);

  fullRangeToggle.checked = fullRange;
  sharpnessSlider.value = sharpness;
  sharpnessValText.textContent = `${sharpness}%`;
  contrastSlider.value = contrast;
  contrastValText.textContent = `${contrast}%`;
  saturationSlider.value = saturation;
  saturationValText.textContent = `${saturation}%`;
  brightnessSlider.value = brightness;
  brightnessValText.textContent = `${brightness > 0 ? '+' : ''}${brightness}%`;

  applyImageParamsFromControls();
}

function applyImageParamsFromControls() {
  const fullRange = fullRangeToggle.checked;
  const sharpness = parseInt(sharpnessSlider.value, 10) / 100.0;
  const contrast = parseInt(contrastSlider.value, 10) / 100.0;
  const saturation = parseInt(saturationSlider.value, 10) / 100.0;
  const brightness = parseInt(brightnessSlider.value, 10) / 100.0;

  renderEngine.setImageParams({
    fullRange,
    sharpness,
    contrast,
    saturation,
    brightness
  });
}

// --- Device Enumeration ---
async function getDevices() {
  try {
    const deviceInfos = await navigator.mediaDevices.enumerateDevices();
    const prevVideo = videoSelect.value || localStorage.getItem('camlinkVideoId');
    const prevAudio = audioSelect.value || localStorage.getItem('camlinkAudioId');
    const prevSink = audioOutputSelect.value || localStorage.getItem('camlinkAudioSinkId') || 'default';

    videoSelect.innerHTML = '';
    audioSelect.innerHTML = '';
    audioOutputSelect.innerHTML = '';

    const t = translations[currentLang];
    videoSelect.appendChild(new Option(t.selectVideo, ''));
    audioSelect.appendChild(new Option(t.selectAudio, 'none'));
    audioOutputSelect.appendChild(new Option(t.defaultOutput, 'default'));

    let vIdx = 1;
    let aInIdx = 1;
    let aOutIdx = 1;

    deviceInfos.forEach((info) => {
      if (info.kind === 'videoinput') {
        const opt = new Option(info.label || `Camera ${vIdx++}`, info.deviceId);
        videoSelect.appendChild(opt);
      } else if (info.kind === 'audioinput') {
        const opt = new Option(info.label || `Audio In ${aInIdx++}`, info.deviceId);
        audioSelect.appendChild(opt);
      } else if (info.kind === 'audiooutput' && info.deviceId !== 'default' && info.deviceId !== 'communications') {
        const opt = new Option(info.label || `Speaker ${aOutIdx++}`, info.deviceId);
        audioOutputSelect.appendChild(opt);
      }
    });

    autoSelectCaptureCard();

    if (prevVideo && Array.from(videoSelect.options).some((o) => o.value === prevVideo)) {
      videoSelect.value = prevVideo;
    }
    if (prevAudio && Array.from(audioSelect.options).some((o) => o.value === prevAudio)) {
      audioSelect.value = prevAudio;
    }
    if (prevSink && Array.from(audioOutputSelect.options).some((o) => o.value === prevSink)) {
      audioOutputSelect.value = prevSink;
    }
  } catch (err) {
    console.error('Error enumerating devices:', err);
  }
}

function autoSelectCaptureCard() {
  const captureKeywords = [
    'cam link',
    'camlink',
    'ugreen',
    'usb video',
    'usb3',
    'hdmi',
    'capture',
    'ms2109',
    'ms2130',
    'elgato',
    'avermedia',
    'shadowcast',
    'fhd'
  ];

  for (const option of videoSelect.options) {
    const label = option.text.toLowerCase();
    if (captureKeywords.some((kw) => label.includes(kw))) {
      videoSelect.value = option.value;
      break;
    }
  }

  for (const option of audioSelect.options) {
    const label = option.text.toLowerCase();
    if (captureKeywords.some((kw) => label.includes(kw))) {
      audioSelect.value = option.value;
      break;
    }
  }
}

// --- Stream & Low-Latency Audio Pipeline ---
function buildVideoConstraints(deviceId, presetKey) {
  const preset = RESOLUTION_PRESETS[presetKey] || RESOLUTION_PRESETS['1080p60'];
  return {
    audio: false,
    video: {
      deviceId: { exact: deviceId },
      width: preset.width,
      height: preset.height,
      frameRate: preset.frameRate,
      // CRITICAL: Prevents Chromium from software-cropping/rescaling frames!
      resizeMode: 'none'
    }
  };
}

async function startStream() {
  if (isStartingStream) return;
  const t = translations[currentLang];
  const videoSource = videoSelect.value;
  const audioSource = audioSelect.value;
  const presetKey = resolutionPresetSelect.value || '1080p60';
  const renderMode = renderModeSelect.value || 'webgl-direct';

  if (!videoSource) {
    showToast(t.errorVideo, 'warn');
    setActiveTab('latency');
    return;
  }

  isStartingStream = true;

  // Save selections
  localStorage.setItem('camlinkVideoId', videoSource);
  localStorage.setItem('camlinkAudioId', audioSource);
  localStorage.setItem('camlinkResPreset', presetKey);
  localStorage.setItem('camlinkRenderMode', renderMode);

  stopStreamsOnly();

  try {
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia(buildVideoConstraints(videoSource, presetKey));
    } catch (constraintErr) {
      // Fallback if capture card doesn't support exact 720p/120fps constraint
      if (constraintErr.name === 'OverconstrainedError') {
        console.warn('Preset overconstrained, falling back to native ideal constraints:', constraintErr);
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            deviceId: { exact: videoSource },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 60 },
            resizeMode: 'none'
          }
        });
        showToast(t.toastPresetFallback, 'info');
      } else {
        throw constraintErr;
      }
    }

    currentVideoStream = stream;

    // Monitor unexpected USB unplug
    const videoTrack = currentVideoStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.addEventListener('ended', () => {
        handleStreamDisconnected();
      });
    }

    // Start low-latency render engine ('webgl-direct' or 'native-video')
    const activeEngine = await renderEngine.start(currentVideoStream, renderMode);

    // Seed initial HUD resolution from hardware track settings immediately
    if (videoTrack && videoTrack.getSettings) {
      const s = videoTrack.getSettings();
      if (s.width && s.height) {
        hudRes.textContent = `${s.width}×${s.height}`;
      }
      if (s.frameRate) {
        hudFps.textContent = `${Math.round(s.frameRate)} FPS`;
      }
    }
    hudEngine.textContent = activeEngine === 'webgl-direct' ? 'WebGL Direct' : 'Direct Video';

    // Setup zero-latency WebAudio pipeline separately from video
    if (audioSource && audioSource !== 'none') {
      await startAudioPipeline(audioSource);
    } else {
      hudAudioLat.textContent = 'OFF';
    }

    isPlaying = true;
    standbyScreen.classList.add('hidden');
    startBtn.querySelector('span').textContent = t.playing;
    startBtn.classList.add('playing');

    updateHudVisibility();
    resetIdleTimer();
  } catch (err) {
    console.error('Error starting stream:', err);
    isPlaying = false;
    standbyScreen.classList.remove('hidden');

    if (err.name === 'NotAllowedError' || (err.message && err.message.toLowerCase().includes('permission denied'))) {
      standbySubtitle.textContent = t.errorPermission;
      showToast(t.errorPermissionShort, 'error', 6500);
    } else {
      standbySubtitle.textContent = t.errorStream + err.message;
      showToast(t.errorStream + err.message, 'error', 5000);
    }
  } finally {
    isStartingStream = false;
  }
}

async function startAudioPipeline(audioDeviceId) {
  try {
    currentAudioStream = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: {
        deviceId: { exact: audioDeviceId },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        latency: 0,
        channelCount: 2,
        sampleRate: 48000
      }
    });

    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioContextClass({
        latencyHint: 0,
        sampleRate: 48000
      });
    }

    // Apply selected output sink (headset / speakers) if supported
    const sinkId = audioOutputSelect.value;
    if (sinkId && typeof audioCtx.setSinkId === 'function') {
      try {
        await audioCtx.setSinkId(sinkId === 'default' ? '' : sinkId);
      } catch (sinkErr) {
        console.warn('setSinkId warning:', sinkErr);
      }
    }

    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }

    disconnectAudioNodes();

    audioSourceNode = audioCtx.createMediaStreamSource(currentAudioStream);
    audioDelayNode = audioCtx.createDelay(0.5);
    gainNode = audioCtx.createGain();
    gainNode.gain.value = isMuted ? 0 : parseInt(volumeSlider.value, 10) / 100.0;

    wireAudioRouting(parseInt(delaySlider.value, 10));
    updateAudioLatencyBadge();
  } catch (audioErr) {
    console.warn('Audio capture failed (continuing video-only):', audioErr);
    hudAudioLat.textContent = 'ERR';
  }
}

function wireAudioRouting(delayMs) {
  if (!audioCtx || !audioSourceNode || !gainNode) return;

  try { audioSourceNode.disconnect(); } catch (_) {}
  try { if (audioDelayNode) audioDelayNode.disconnect(); } catch (_) {}
  try { gainNode.disconnect(); } catch (_) {}

  if (delayMs <= 0) {
    // True Zero-Delay Bypass: skip DelayNode completely when sync offset is 0ms!
    audioSourceNode.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    isDelayConnected = false;
  } else {
    audioDelayNode.delayTime.value = delayMs / 1000.0;
    audioSourceNode.connect(audioDelayNode);
    audioDelayNode.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    isDelayConnected = true;
  }
}

function updateAudioLatencyBadge() {
  if (!audioCtx) return;
  const hwLatMs = Math.round(((audioCtx.baseLatency || 0) + (audioCtx.outputLatency || 0)) * 1000);
  const userDelay = parseInt(delaySlider.value, 10) || 0;
  const total = hwLatMs + userDelay;
  hudAudioLat.textContent = `🔊 ${total > 0 ? total + 'ms' : '<5ms'}`;
}

function disconnectAudioNodes() {
  if (audioSourceNode) {
    try { audioSourceNode.disconnect(); } catch (_) {}
    audioSourceNode = null;
  }
  if (audioDelayNode) {
    try { audioDelayNode.disconnect(); } catch (_) {}
    audioDelayNode = null;
  }
  if (gainNode) {
    try { gainNode.disconnect(); } catch (_) {}
    gainNode = null;
  }
}

function stopStreamsOnly() {
  renderEngine.stop();
  disconnectAudioNodes();

  if (currentVideoStream) {
    currentVideoStream.getTracks().forEach((tr) => tr.stop());
    currentVideoStream = null;
  }
  if (currentAudioStream) {
    currentAudioStream.getTracks().forEach((tr) => tr.stop());
    currentAudioStream = null;
  }
}

function handleStreamDisconnected() {
  const t = translations[currentLang];
  stopStreamsOnly();
  isPlaying = false;
  startBtn.querySelector('span').textContent = t.start;
  startBtn.classList.remove('playing');
  standbySubtitle.textContent = t.signalLost;
  standbyScreen.classList.remove('hidden');
  showUI();
  showToast(t.signalLost, 'warn');
}

// --- Telemetry HUD Updates ---
function handleTelemetry(stats) {
  if (stats.width && stats.height) {
    hudRes.textContent = `${stats.width}×${stats.height}`;
  }
  if (typeof stats.fps === 'number') {
    hudFps.textContent = `${stats.fps.toFixed(stats.fps % 1 === 0 ? 0 : 1)} FPS`;
  }
  if (typeof stats.frameTimeMs === 'number' && stats.frameTimeMs > 0) {
    hudFrametime.textContent = `${stats.frameTimeMs.toFixed(1)} ms`;
  }
  if (stats.engine) {
    hudEngine.textContent = stats.engine === 'webgl-direct' ? '⚡ WebGL Direct' : '🖥️ Direct Video';
  }
  if (audioCtx && currentAudioStream) {
    updateAudioLatencyBadge();
  }
}

function updateHudVisibility() {
  const osdVisible = uiOverlay.classList.contains('visible');
  const shouldShow = isPlaying && (isPinnedHud || osdVisible);
  telemetryHud.classList.toggle('hidden', !shouldShow);
}

// --- OSD Drawer, Tabs & Idle Auto-Hide (DirectFlip Safe!) ---
function setActiveTab(tabName, persist = true) {
  if (!tabName || activeTab === tabName) {
    activeTab = null;
    osdDrawer.classList.add('collapsed');
    tabButtons.forEach((btn) => btn.classList.remove('active'));
    if (persist) localStorage.setItem('camlinkOpenTab', 'closed');
    return;
  }

  activeTab = tabName;
  osdDrawer.classList.remove('collapsed');

  tabButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  tabPanes.forEach((pane) => {
    pane.classList.toggle('active', pane.id === `tab-${tabName}`);
  });

  if (persist) localStorage.setItem('camlinkOpenTab', tabName);
}

function hideUI() {
  if (!isPlaying) return;
  uiOverlay.classList.remove('visible');
  uiOverlay.classList.add('hidden-osd');
  document.body.classList.add('hide-cursor');
  updateHudVisibility();

  // After 220ms fade-out, apply visibility:hidden so Chromium completely drops
  // the OSD compositor layer and promotes the game feed to Hardware DirectFlip!
  clearTimeout(hideVisibilityTimer);
  hideVisibilityTimer = setTimeout(() => {
    if (uiOverlay.classList.contains('hidden-osd')) {
      uiOverlay.style.visibility = 'hidden';
    }
  }, 230);
}

function showUI() {
  clearTimeout(hideVisibilityTimer);
  uiOverlay.style.visibility = 'visible';
  uiOverlay.classList.remove('hidden-osd');
  uiOverlay.classList.add('visible');
  document.body.classList.remove('hide-cursor');
  updateHudVisibility();
}

function resetIdleTimer() {
  showUI();
  clearTimeout(idleTimer);
  if (isPlaying) {
    // Keep OSD open slightly longer if user has a settings drawer expanded
    const timeoutMs = activeTab ? 4500 : 2200;
    idleTimer = setTimeout(hideUI, timeoutMs);
  }
}

// --- Toast Notification Helper ---
function showToast(message, type = 'info', durationMs = 2600, actionLabel = null, onAction = null) {
  const toast = document.createElement('div');
  toast.className = `osd-toast toast-${type}`;

  const span = document.createElement('span');
  span.textContent = message;
  toast.appendChild(span);

  if (actionLabel && typeof onAction === 'function') {
    const btn = document.createElement('button');
    btn.className = 'toast-action-btn';
    btn.textContent = actionLabel;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onAction();
      toast.remove();
    });
    toast.appendChild(btn);
  }

  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.remove(), 250);
  }, durationMs);
}

// --- Audio Mute & Volume Controls ---
function syncMuteUI() {
  muteCheckbox.checked = isMuted;
  quickMuteBtn.classList.toggle('muted', isMuted);
  const unmutedIcon = quickMuteBtn.querySelector('.icon-unmuted');
  const mutedIcon = quickMuteBtn.querySelector('.icon-muted');
  if (unmutedIcon && mutedIcon) {
    unmutedIcon.classList.toggle('hidden', isMuted);
    mutedIcon.classList.toggle('hidden', !isMuted);
  }
}

function toggleMute(forceState = null, notify = false) {
  isMuted = typeof forceState === 'boolean' ? forceState : !isMuted;
  localStorage.setItem('camlinkMuted', isMuted);
  syncMuteUI();

  if (audioCtx && gainNode) {
    gainNode.gain.value = isMuted ? 0 : parseInt(volumeSlider.value, 10) / 100.0;
  }

  if (notify) {
    const t = translations[currentLang];
    showToast(isMuted ? t.toastMuted : `${t.volume}: ${volumeSlider.value}%`, 'info', 1400);
  }
}

function adjustVolume(delta) {
  let newVal = parseInt(volumeSlider.value, 10) + delta;
  newVal = Math.max(0, Math.min(100, newVal));
  volumeSlider.value = newVal;
  volumeValText.textContent = `${newVal}%`;
  localStorage.setItem('camlinkVolume', newVal);

  if (newVal > 0 && isMuted) {
    toggleMute(false, false);
  } else if (gainNode && !isMuted) {
    gainNode.gain.value = newVal / 100.0;
  }

  const t = translations[currentLang];
  showToast(`${t.volume}: ${newVal}%`, 'info', 1200);
}

// --- Instant Disk + Clipboard Screenshot ---
async function takeScreenshot() {
  if (!isPlaying) return;
  const t = translations[currentLang];

  try {
    const dataUrl = await renderEngine.captureScreenshot();
    if (!dataUrl) return;

    const res = await ipcRenderer.invoke('save-screenshot', dataUrl);
    if (res && res.ok) {
      showToast(
        `${t.toastScreenshotSaved} (${res.filename})`,
        'success',
        3600,
        t.openFolder,
        () => ipcRenderer.send('open-captures-folder')
      );
    } else {
      showToast(t.toastScreenshotError, 'error');
    }
  } catch (err) {
    console.error('Failed to take screenshot:', err);
  }
}

// --- Always-on-Top & Pinned HUD ---
async function toggleAlwaysOnTop() {
  const t = translations[currentLang];
  isAlwaysOnTop = await ipcRenderer.invoke('toggle-always-on-top');
  pinWindowBtn.classList.toggle('active', isAlwaysOnTop);
  showToast(isAlwaysOnTop ? t.toastPinnedOn : t.toastPinnedOff, 'info', 1600);
}

function togglePinnedHud() {
  const t = translations[currentLang];
  isPinnedHud = !isPinnedHud;
  localStorage.setItem('camlinkPinHud', isPinnedHud);
  hudToggleBtn.classList.toggle('active', isPinnedHud);
  updateHudVisibility();
  showToast(isPinnedHud ? t.toastHudPinned : t.toastHudAuto, 'info', 1600);
}

// --- UI Translation Sync ---
function updateUI(refreshDevices = true) {
  const t = translations[currentLang];

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (t[key]) el.textContent = t[key];
  });

  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (t[key]) el.title = t[key];
  });

  startBtn.querySelector('span').textContent = isPlaying ? t.playing : t.start;

  if (refreshDevices) {
    getDevices();
  }
}

// --- Event Listeners ---
tabButtons.forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setActiveTab(btn.dataset.tab);
    resetIdleTimer();
  });
});

closeDrawerBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  setActiveTab(null);
});

startBtn.addEventListener('click', startStream);
standbyStartBtn.addEventListener('click', startStream);
reconnectBtn.addEventListener('click', () => {
  const t = translations[currentLang];
  showToast(t.toastReconnecting, 'info', 1400);
  startStream();
});

refreshDevicesBtn.addEventListener('click', async () => {
  await getDevices();
  const t = translations[currentLang];
  showToast(t.toastDevicesRefreshed, 'info', 1500);
});

// Auto-apply source, preset & render mode changes immediately!
videoSelect.addEventListener('change', () => {
  if (videoSelect.value) startStream();
});

audioSelect.addEventListener('change', () => {
  if (isPlaying) startStream();
});

resolutionPresetSelect.addEventListener('change', () => {
  localStorage.setItem('camlinkResPreset', resolutionPresetSelect.value);
  if (isPlaying) startStream();
});

renderModeSelect.addEventListener('change', async () => {
  const nextMode = renderModeSelect.value;
  localStorage.setItem('camlinkRenderMode', nextMode);
  if (isPlaying && currentVideoStream) {
    const active = await renderEngine.start(currentVideoStream, nextMode);
    hudEngine.textContent = active === 'webgl-direct' ? '⚡ WebGL Direct' : '🖥️ Direct Video';
  }
});

audioOutputSelect.addEventListener('change', async () => {
  const sinkId = audioOutputSelect.value;
  localStorage.setItem('camlinkAudioSinkId', sinkId);
  if (audioCtx && typeof audioCtx.setSinkId === 'function') {
    try {
      await audioCtx.setSinkId(sinkId === 'default' ? '' : sinkId);
      updateAudioLatencyBadge();
    } catch (err) {
      console.warn('Failed to switch audio sink:', err);
    }
  }
});

volumeSlider.addEventListener('input', (e) => {
  const val = e.target.value;
  volumeValText.textContent = `${val}%`;
  localStorage.setItem('camlinkVolume', val);
  if (gainNode && !isMuted) {
    gainNode.gain.value = parseInt(val, 10) / 100.0;
  }
});

muteCheckbox.addEventListener('change', (e) => {
  toggleMute(e.target.checked, false);
});

quickMuteBtn.addEventListener('click', () => {
  toggleMute(null, true);
});

delaySlider.addEventListener('input', (e) => {
  const ms = parseInt(e.target.value, 10);
  delayValText.textContent = `${ms} ms`;
  localStorage.setItem('camlinkAudioDelayV2', ms);

  if (audioCtx && audioSourceNode) {
    if ((ms === 0 && isDelayConnected) || (ms > 0 && !isDelayConnected)) {
      wireAudioRouting(ms);
    } else if (ms > 0 && audioDelayNode) {
      audioDelayNode.delayTime.value = ms / 1000.0;
    }
    updateAudioLatencyBadge();
  }
});

delayPresetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const ms = parseInt(btn.dataset.delay, 10);
    delaySlider.value = ms;
    delaySlider.dispatchEvent(new Event('input'));
  });
});

// Image & Aspect Controls
aspectModeSelect.addEventListener('change', () => {
  const mode = aspectModeSelect.value;
  localStorage.setItem('camlinkAspectMode', mode);
  renderEngine.setAspectMode(mode);
});

fullRangeToggle.addEventListener('change', () => {
  localStorage.setItem('camlinkFullRange', fullRangeToggle.checked);
  applyImageParamsFromControls();
});

sharpnessSlider.addEventListener('input', () => {
  sharpnessValText.textContent = `${sharpnessSlider.value}%`;
  localStorage.setItem('camlinkSharpness', sharpnessSlider.value);
  applyImageParamsFromControls();
});

contrastSlider.addEventListener('input', () => {
  contrastValText.textContent = `${contrastSlider.value}%`;
  localStorage.setItem('camlinkContrast', contrastSlider.value);
  applyImageParamsFromControls();
});

saturationSlider.addEventListener('input', () => {
  saturationValText.textContent = `${saturationSlider.value}%`;
  localStorage.setItem('camlinkSaturation', saturationSlider.value);
  applyImageParamsFromControls();
});

brightnessSlider.addEventListener('input', () => {
  const val = parseInt(brightnessSlider.value, 10);
  brightnessValText.textContent = `${val > 0 ? '+' : ''}${val}%`;
  localStorage.setItem('camlinkBrightness', val);
  applyImageParamsFromControls();
});

resetImageBtn.addEventListener('click', () => {
  fullRangeToggle.checked = false;
  sharpnessSlider.value = 0;
  sharpnessValText.textContent = '0%';
  contrastSlider.value = 100;
  contrastValText.textContent = '100%';
  saturationSlider.value = 100;
  saturationValText.textContent = '100%';
  brightnessSlider.value = 0;
  brightnessValText.textContent = '0%';

  localStorage.setItem('camlinkFullRange', 'false');
  localStorage.setItem('camlinkSharpness', '0');
  localStorage.setItem('camlinkContrast', '100');
  localStorage.setItem('camlinkSaturation', '100');
  localStorage.setItem('camlinkBrightness', '0');
  applyImageParamsFromControls();
});

// Quick Bar Buttons
screenshotBtn.addEventListener('click', takeScreenshot);
pinWindowBtn.addEventListener('click', toggleAlwaysOnTop);
hudToggleBtn.addEventListener('click', togglePinnedHud);
fullscreenBtn.addEventListener('click', () => ipcRenderer.send('toggle-fullscreen'));
openCapturesBtn.addEventListener('click', () => ipcRenderer.send('open-captures-folder'));

ipcRenderer.on('fullscreen-state', (_e, isFs) => {
  fullscreenBtn.classList.toggle('active', isFs);
});

// Double-click on video surface toggles fullscreen (ignore clicks inside OSD)
videoContainer.addEventListener('dblclick', (e) => {
  if (uiOverlay.contains(e.target)) return;
  ipcRenderer.send('toggle-fullscreen');
});

languageSelect.addEventListener('change', (e) => {
  currentLang = e.target.value;
  localStorage.setItem('camlinkLanguage', currentLang);
  updateUI();
});

// Auto-updater UI handlers
updateBtn.addEventListener('click', () => {
  ipcRenderer.send('check-for-update');
});

ipcRenderer.on('update-status', (_event, status, info) => {
  const t = translations[currentLang];

  switch (status) {
    case 'checking':
      updateBtn.disabled = true;
      updateBtn.textContent = t.loading;
      break;
    case 'available':
      updateNotification.classList.remove('hidden');
      updateMessage.textContent = t.updateAvailable;
      updateActionBtn.textContent = t.download;
      updateActionBtn.classList.remove('hidden');
      updateActionBtn.disabled = false;
      updateActionBtn.onclick = () => {
        ipcRenderer.send('download-update');
        updateActionBtn.disabled = true;
      };
      break;
    case 'not-available':
      updateBtn.disabled = false;
      updateBtn.textContent = t.noUpdate;
      setTimeout(() => {
        updateBtn.textContent = t.updateCheck;
      }, 3000);
      break;
    case 'downloading':
      updateMessage.textContent = `${t.updateDownloading}${Math.round(info)}%`;
      updateActionBtn.classList.add('hidden');
      break;
    case 'downloaded':
      updateMessage.textContent = t.updateDownloaded;
      updateActionBtn.classList.remove('hidden');
      updateActionBtn.disabled = false;
      updateActionBtn.textContent = t.install;
      updateActionBtn.onclick = () => ipcRenderer.send('install-update');
      break;
    case 'error':
      updateBtn.disabled = false;
      updateBtn.textContent = t.updateError;
      setTimeout(() => {
        updateBtn.textContent = t.updateCheck;
      }, 4000);
      break;
  }
});

// Hotplug USB devices
navigator.mediaDevices.addEventListener('devicechange', async () => {
  await getDevices();
  if (!isPlaying && videoSelect.value) {
    startStream();
  }
});

// Keyboard Shortcuts
function handleKeyDown(e) {
  if (e.target.tagName === 'SELECT') return;
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;

  switch (e.key.toLowerCase()) {
    case 'f':
      ipcRenderer.send('toggle-fullscreen');
      break;
    case 'escape':
      if (activeTab) {
        setActiveTab(null);
      } else {
        ipcRenderer.send('exit-fullscreen');
      }
      break;
    case 'm':
      toggleMute(null, true);
      break;
    case 's':
      takeScreenshot();
      break;
    case 't':
      togglePinnedHud();
      break;
    case 'p':
      toggleAlwaysOnTop();
      break;
    case 'r':
      startStream();
      break;
    case 'h':
      if (uiOverlay.classList.contains('visible')) {
        hideUI();
      } else {
        resetIdleTimer();
      }
      break;
    case '+':
    case '=':
      adjustVolume(5);
      break;
    case '-':
    case '_':
      adjustVolume(-5);
      break;
  }
}

document.addEventListener('mousemove', resetIdleTimer);
document.addEventListener('mousedown', resetIdleTimer);
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'h' && e.key.toLowerCase() !== 's') {
    resetIdleTimer();
  }
  handleKeyDown(e);
});

// Boot
init();
