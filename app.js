let audioCtx = null;
let mediaStream = null;
let sourceNode = null;
let workletNode = null;
let recordedChunks = [];
let recordedBuffer = null;
let playSource = null;
let isRecording = false;
let recStartTime = 0;
let timerInterval = null;
let peakHoldDb = -Infinity;
let wakeLock = null;

// DOM要素
const btnInitMic = document.getElementById('btnInitMic');
const micSelect = document.getElementById('micSelect');
const btnRecord = document.getElementById('btnRecord');
const btnStop = document.getElementById('btnStop');
const btnPlay = document.getElementById('btnPlay');
const btnResetPeak = document.getElementById('btnResetPeak');
const meterBox = document.getElementById('meterBox');
const meterFill = document.getElementById('meterFill');
const meterPeakBar = document.getElementById('meterPeakBar');
const dbValue = document.getElementById('dbValue');
const peakValue = document.getElementById('peakValue');
const clipIndicator = document.getElementById('clipIndicator');
const statusBadge = document.getElementById('statusBadge');
const timerDisplay = document.getElementById('timerDisplay');
const srDisplay = document.getElementById('srDisplay');
const wakeDisplay = document.getElementById('wakeDisplay');
const recInfo = document.getElementById('recInfo');

// タブ切り替え
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.target).classList.add('active');
  });
});

// dB変換（-60dB〜0dBを0〜100%へ）
function linearToDb(val) {
  if (val <= 0.00001) return -Infinity;
  return 20 * Math.log10(val);
}

function dbToPercent(db) {
  if (db <= -60) return 0;
  if (db >= 0) return 100;
  return ((db + 60) / 60) * 100;
}

function updateMeter(peak) {
  const db = linearToDb(peak);
  const pct = dbToPercent(db);
  meterFill.style.width = `${pct}%`;
  dbValue.textContent = db === -Infinity ? '-∞ dB' : `${db.toFixed(1)} dB`;

  if (db > peakHoldDb) {
    peakHoldDb = db;
    const peakPct = dbToPercent(peakHoldDb);
    meterPeakBar.style.left = `calc(${peakPct}% - 2px)`;
    peakValue.textContent = `PEAK: ${peakHoldDb.toFixed(1)} dB`;
  }

  if (peak >= 0.99) {
    clipIndicator.className = 'clip-on';
  }
}

function resetPeak() {
  peakHoldDb = -Infinity;
  meterPeakBar.style.left = '0%';
  peakValue.textContent = 'PEAK: -∞ dB';
  clipIndicator.className = 'clip-off';
}

meterBox.addEventListener('click', resetPeak);
btnResetPeak.addEventListener('click', resetPeak);

// スリープ防止（Wake Lock）
async function enableWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeDisplay.textContent = 'ON';
  } catch (e) {
    wakeDisplay.textContent = '不可';
  }
}

function disableWakeLock() {
  if (wakeLock) {
    wakeLock.release();
    wakeLock = null;
    wakeDisplay.textContent = 'OFF';
  }
}

// マイク一覧の取得
async function populateMicList(currentId = '') {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const mics = devices.filter((d) => d.kind === 'audioinput');
  micSelect.innerHTML = '';
  mics.forEach((mic, idx) => {
    const opt = document.createElement('option');
    opt.value = mic.deviceId;
    opt.textContent = mic.label || `マイク ${idx + 1}`;
    if (mic.deviceId === currentId) opt.selected = true;
    micSelect.appendChild(opt);
  });
  micSelect.disabled = mics.length === 0;
}

// マイク起動（加工全OFF）
async function startMic(deviceId = '') {
  try {
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
    }

    const constraints = {
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
        sampleRate: 48000
      }
    };

    mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
    const activeTrack = mediaStream.getAudioTracks()[0];
    const activeId = activeTrack.getSettings().deviceId || '';
    await populateMicList(activeId);

    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
      await audioCtx.audioWorklet.addModule('recorder-worklet.js');
    }
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }

    if (sourceNode) sourceNode.disconnect();
    if (workletNode) workletNode.disconnect();

    sourceNode = audioCtx.createMediaStreamSource(mediaStream);
    workletNode = new AudioWorkletNode(audioCtx, 'recorder-worklet');

    workletNode.port.onmessage = (event) => {
      const data = event.data;
      if (data.type === 'audio' && isRecording) {
        recordedChunks.push(data.chunk);
        updateMeter(data.peak);
      } else if (data.type === 'meter') {
        updateMeter(data.peak);
      }
    };

    sourceNode.connect(workletNode);

    srDisplay.textContent = `${audioCtx.sampleRate} Hz`;
    statusBadge.textContent = '録音待機';
    statusBadge.className = 'badge';
    btnRecord.disabled = false;
    btnInitMic.textContent = 'マイク再読み込み';
  } catch (err) {
    alert(`マイク起動エラー: ${err.message}`);
  }
}

btnInitMic.addEventListener('click', () => startMic());
micSelect.addEventListener('change', (e) => startMic(e.target.value));

// タイマー表示
function formatTime(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(Math.floor(sec % 60)).padStart(2, '0');
  const d = Math.floor((sec % 1) * 10);
  return `${m}:${s}.${d}`;
}

// 録音開始
btnRecord.addEventListener('click', async () => {
  if (!workletNode) return;
  if (playSource) {
    playSource.stop();
    playSource = null;
  }

  recordedChunks = [];
  recordedBuffer = null;
  isRecording = true;
  workletNode.port.postMessage({ recording: true });
  await enableWakeLock();

  recStartTime = performance.now();
  timerInterval = setInterval(() => {
    const elapsed = (performance.now() - recStartTime) / 1000;
    timerDisplay.textContent = formatTime(elapsed);
  }, 100);

  statusBadge.textContent = '録音中';
  statusBadge.className = 'badge recording';
  btnRecord.disabled = true;
  btnStop.disabled = false;
  btnPlay.disabled = true;
  recInfo.textContent = '非圧縮（32-bit float）で録音中...';
});

// 停止（録音停止・再生停止）
btnStop.addEventListener('click', () => {
  if (isRecording) {
    isRecording = false;
    workletNode.port.postMessage({ recording: false });
    clearInterval(timerInterval);
    disableWakeLock();

    const totalLen = recordedChunks.reduce((sum, c) => sum + c.length, 0);
    if (totalLen > 0) {
      const merged = new Float32Array(totalLen);
      let offset = 0;
      for (const c of recordedChunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      recordedBuffer = audioCtx.createBuffer(1, totalLen, audioCtx.sampleRate);
      recordedBuffer.copyToChannel(merged, 0);

      const sec = (totalLen / audioCtx.sampleRate).toFixed(2);
      recInfo.textContent = `録音完了：${sec}秒（${audioCtx.sampleRate}Hz / 32-bit float）`;
      btnPlay.disabled = false;
    } else {
      recInfo.textContent = '音声データが取得できませんでした。';
    }

    statusBadge.textContent = '録音待機';
    statusBadge.className = 'badge';
    btnRecord.disabled = false;
    btnStop.disabled = true;
  } else if (playSource) {
    playSource.stop();
    playSource = null;
    statusBadge.textContent = '録音待機';
    statusBadge.className = 'badge';
    btnRecord.disabled = false;
    btnStop.disabled = true;
    btnPlay.disabled = false;
  }
});

// 再生テスト
btnPlay.addEventListener('click', () => {
  if (!recordedBuffer || !audioCtx) return;
  if (playSource) playSource.stop();

  playSource = audioCtx.createBufferSource();
  playSource.buffer = recordedBuffer;
  playSource.connect(audioCtx.destination);
  playSource.onended = () => {
    playSource = null;
    statusBadge.textContent = '録音待機';
    statusBadge.className = 'badge';
    btnRecord.disabled = false;
    btnStop.disabled = true;
    btnPlay.disabled = false;
  };

  playSource.start();
  statusBadge.textContent = '再生中';
  statusBadge.className = 'badge playing';
  btnRecord.disabled = true;
  btnStop.disabled = false;
  btnPlay.disabled = true;
});
// === END OF app.js ===
