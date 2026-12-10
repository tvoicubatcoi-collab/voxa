/**
 * ============================================================================
 * js/audio.js — WebAudio-движок: микрофон, VAD, PTT, громкость 0–200%,
 * раздельный вывод (setSinkId) и Smart Voice Ducker (Анти-эхо стрима)
 * ============================================================================
 */

import { state, $, showToast } from './store.js';

export function ensureAudioContext() {
  if (!state.audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new AC({ latencyHint: 'interactive' });
  }
  if (state.audioCtx.state === 'suspended') {
    state.audioCtx.resume().catch(() => {});
  }
  return state.audioCtx;
}

/**
 * Инициализация и переключение локального микрофона через WebAudio граф
 */
export async function initLocalMicrophone() {
  const ctx = ensureAudioContext();

  if (state.rawMicStream) {
    state.rawMicStream.getTracks().forEach(t => t.stop());
  }
  if (state.micSourceNode) {
    try { state.micSourceNode.disconnect(); } catch (e) {}
  }

  const audioConstraints = {
    echoCancellation: state.settings.echoCancellation,
    noiseSuppression: state.settings.noiseSuppression,
    autoGainControl: state.settings.autoGainControl,
    channelCount: 1
  };
  if (state.settings.micId) {
    audioConstraints.deviceId = { ideal: state.settings.micId };
  }

  try {
    state.rawMicStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
  } catch (err) {
    console.warn('Нет доступа к микрофону:', err);
    showToast('Не удалось получить доступ к микрофону — вход в режиме слушателя.', 'warn');
    // Создаём тихий трек-заглушку, чтобы WebRTC-соединение работало стабильно
    const osc = ctx.createOscillator();
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    const dest = ctx.createMediaStreamDestination();
    osc.connect(silentGain);
    silentGain.connect(dest);
    osc.start();
    state.rawMicStream = dest.stream;
    state.muted = true;
  }

  // Цепочка: Mic -> Analyser -> Gain (Mute / PTT) -> MediaStreamDestination
  state.micSourceNode = ctx.createMediaStreamSource(state.rawMicStream);
  state.micAnalyser = ctx.createAnalyser();
  state.micAnalyser.fftSize = 256;
  state.micAnalyser.smoothingTimeConstant = 0.45;

  state.micGainNode = ctx.createGain();
  state.micDestNode = ctx.createMediaStreamDestination();

  state.micSourceNode.connect(state.micAnalyser);
  state.micAnalyser.connect(state.micGainNode);
  state.micGainNode.connect(state.micDestNode);

  state.processedVoiceStream = state.micDestNode.stream;
  updateMicTransmissionState();

  // Бесшовная замена голосового трека у всех подключённых пиров
  const newTrack = state.processedVoiceStream.getAudioTracks()[0];
  if (newTrack) {
    state.peers.forEach(peer => {
      if (peer.voiceSender) {
        peer.voiceSender.replaceTrack(newTrack).catch(() => {});
      }
    });
  }
}

/**
 * Управляет передачей микрофона с учётом Mute, Deafen и Push-to-Talk
 */
export function updateMicTransmissionState() {
  const canTransmit = !state.muted && !state.deafened &&
    (state.settings.micMode === 'vad' || state.pttPressed);

  if (state.micGainNode && state.audioCtx) {
    state.micGainNode.gain.setTargetAtTime(canTransmit ? 1.0 : 0.0, state.audioCtx.currentTime, 0.012);
  }
  if (state.processedVoiceStream) {
    state.processedVoiceStream.getAudioTracks().forEach(t => {
      t.enabled = canTransmit;
    });
  }
}

/**
 * Подключает голосовой поток удалённого участника с поддержкой громкости 0–200%, VAD и setSinkId
 */
export function attachRemoteVoiceStream(peer, stream) {
  const ctx = ensureAudioContext();
  cleanupPeerVoiceNodes(peer);

  peer.voiceStream = stream;

  // Обход бага Chromium #933677: скрытый muted <audio> активирует декодер WebRTC для WebAudio
  const silentKeeper = document.createElement('audio');
  silentKeeper.srcObject = stream;
  silentKeeper.muted = true;
  silentKeeper.autoplay = true;
  silentKeeper.playsInline = true;
  $('hidden-audio-sink').appendChild(silentKeeper);
  silentKeeper.play().catch(() => {});
  peer.voiceKeeperEl = silentKeeper;

  // Цепочка: Source -> Analyser (VAD + Ducker) -> Gain (0..2.0) -> Dest -> <audio> (setSinkId)
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.4;

  const gain = ctx.createGain();
  gain.gain.value = state.deafened ? 0 : peer.volume;

  const dest = ctx.createMediaStreamDestination();
  source.connect(analyser);
  analyser.connect(gain);
  gain.connect(dest);

  const outAudio = document.createElement('audio');
  outAudio.srcObject = dest.stream;
  outAudio.autoplay = true;
  outAudio.playsInline = true;
  $('hidden-audio-sink').appendChild(outAudio);

  if (state.settings.speakerId && typeof outAudio.setSinkId === 'function') {
    outAudio.setSinkId(state.settings.speakerId).catch(err => {
      console.warn('setSinkId error:', err);
    });
  }
  outAudio.play().catch(() => {});

  peer.voiceSource = source;
  peer.voiceAnalyser = analyser;
  peer.voiceGain = gain;
  peer.voiceOutEl = outAudio;
}

export function cleanupPeerVoiceNodes(peer) {
  try { if (peer.voiceSource) peer.voiceSource.disconnect(); } catch (e) {}
  try { if (peer.voiceAnalyser) peer.voiceAnalyser.disconnect(); } catch (e) {}
  try { if (peer.voiceGain) peer.voiceGain.disconnect(); } catch (e) {}
  if (peer.voiceKeeperEl) { peer.voiceKeeperEl.remove(); peer.voiceKeeperEl = null; }
  if (peer.voiceOutEl) { peer.voiceOutEl.remove(); peer.voiceOutEl = null; }
}

/**
 * Подключает отдельный аудиопоток звука стрима экрана удалённого участника
 */
export function attachRemoteScreenAudio(peer, audioTrack) {
  const ctx = ensureAudioContext();
  cleanupPeerScreenAudio(peer);

  const stream = new MediaStream([audioTrack]);
  peer.screenAudioStream = stream;

  const keeper = document.createElement('audio');
  keeper.srcObject = stream;
  keeper.muted = true;
  keeper.autoplay = true;
  keeper.playsInline = true;
  $('hidden-audio-sink').appendChild(keeper);
  keeper.play().catch(() => {});
  peer.screenAudioKeeper = keeper;

  const source = ctx.createMediaStreamSource(stream);
  const gain = ctx.createGain();
  const isViewingThis = state.activeStreamOwner === peer.id;
  gain.gain.value = (state.deafened || state.streamMuted || !isViewingThis) ? 0 : state.streamVolume;

  source.connect(gain);
  gain.connect(ctx.destination);

  peer.screenAudioSource = source;
  peer.screenAudioGain = gain;
}

export function cleanupPeerScreenAudio(peer) {
  try { if (peer.screenAudioSource) peer.screenAudioSource.disconnect(); } catch (e) {}
  try { if (peer.screenAudioGain) peer.screenAudioGain.disconnect(); } catch (e) {}
  if (peer.screenAudioKeeper) { peer.screenAudioKeeper.remove(); peer.screenAudioKeeper = null; }
  peer.screenAudioStream = null;
}

export function applyAllOutputSinkIds() {
  state.peers.forEach(peer => {
    if (peer.voiceOutEl && typeof peer.voiceOutEl.setSinkId === 'function') {
      peer.voiceOutEl.setSinkId(state.settings.speakerId || '').catch(() => {});
    }
  });
}

export function updateStreamAudioGains() {
  state.peers.forEach(peer => {
    if (peer.screenAudioGain && state.audioCtx) {
      const active = (state.activeStreamOwner === peer.id) && !state.deafened && !state.streamMuted;
      peer.screenAudioGain.gain.setTargetAtTime(active ? state.streamVolume : 0, state.audioCtx.currentTime, 0.02);
    }
  });
}

function getAnalyserRms(analyser, buf) {
  if (!analyser) return 0;
  analyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / buf.length);
}

export function updateSpeakingVisual(id, isSpeaking) {
  const card = document.querySelector(`[data-card-id="${id}"]`);
  const avatar = document.querySelector(`[data-avatar-id="${id}"]`);
  const sideAvatar = document.querySelector(`[data-side-avatar="${id}"]`);
  if (card) card.classList.toggle('speaking-card', isSpeaking);
  if (avatar) avatar.classList.toggle('speaking-ring', isSpeaking);
  if (sideAvatar) sideAvatar.classList.toggle('speaking-ring', isSpeaking);
  if (id === 'local') {
    const dockAvatar = $('self-dock-avatar');
    if (dockAvatar) dockAvatar.classList.toggle('speaking-ring', isSpeaking);
  }
}

/**
 * Главный цикл VAD (подсветка говорящего) + Smart Voice Ducker (Анти-эхо при стриме всего экрана)
 */
export function startAudioAnalysisLoop() {
  if (state.vadRafId) cancelAnimationFrame(state.vadRafId);
  const buf = new Uint8Array(256);

  const tick = () => {
    // 1. Локальный микрофон и индикатор уровня в настройках
    const localRms = getAnalyserRms(state.micAnalyser, buf);
    const meterEl = $('settings-mic-meter');
    if (meterEl && !$('modal-settings').classList.contains('hidden')) {
      meterEl.style.width = Math.min(100, Math.round(localRms * 420)) + '%';
    }

    const canSpeak = !state.muted && !state.deafened &&
      (state.settings.micMode === 'vad' || state.pttPressed);
    const isLocalSpeaking = canSpeak && localRms > 0.028;

    if (isLocalSpeaking !== state.speaking) {
      state.speaking = isLocalSpeaking;
      updateSpeakingVisual('local', isLocalSpeaking);
    }

    // 2. Анализ речи удалённых участников
    let anyRemoteSpeaking = false;
    state.peers.forEach(peer => {
      const rms = getAnalyserRms(peer.voiceAnalyser, buf);
      const speakingNow = !peer.muted && rms > 0.022;
      if (speakingNow) anyRemoteSpeaking = true;
      if (speakingNow !== peer.speaking) {
        peer.speaking = speakingNow;
        updateSpeakingVisual(peer.id, speakingNow);
      }
    });

    // 3. Smart Voice Ducker: приглушаем звук захваченного экрана в моменты речи друзей
    if (state.localScreen.active && state.localScreen.duckerGainNode && state.audioCtx) {
      const now = state.audioCtx.currentTime;
      if (state.localScreen.duckerEnabled && anyRemoteSpeaking) {
        state.localScreen.duckerGainNode.gain.setTargetAtTime(state.localScreen.duckerDepth, now, 0.015);
      } else {
        state.localScreen.duckerGainNode.gain.setTargetAtTime(1.0, now, 0.18);
      }
    }

    state.vadRafId = requestAnimationFrame(tick);
  };

  state.vadRafId = requestAnimationFrame(tick);
}