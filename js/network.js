/**
 * ============================================================================
 * js/network.js — Бессерверный MQTT-сигналинг, ячеистый WebRTC Mesh,
 * DataChannel (чат и метаданные), диагностика NAT и трансляция экрана
 * ============================================================================
 */

import {
  PUBLIC_BROKERS,
  AVATAR_COLORS,
  state,
  hooks,
  $,
  showToast,
  sha256Hex,
  deriveRoomCryptoKey,
  encodeSignalingPayload,
  decodeSignalingPayload,
  getIceServers
} from './store.js';

import {
  ensureAudioContext,
  attachRemoteVoiceStream,
  cleanupPeerVoiceNodes,
  attachRemoteScreenAudio,
  cleanupPeerScreenAudio
} from './audio.js';

/* ============================================================================
 * 1. БЕССЕРВЕРНЫЙ СИГНАЛИНГ ЧЕРЕЗ ПУБЛИЧНЫЕ MQTT-БРОКЕРЫ (WSS)
 * ============================================================================ */

export async function connectSignaling() {
  if (typeof window.mqtt === 'undefined') {
    showToast('Библиотека MQTT не загрузилась. Проверьте подключение к интернету.', 'error');
    hooks.setSignalingUI('error', 'Нет сети');
    return;
  }

  const roomHash = await sha256Hex('voxap2p::room::' + state.roomId + '::' + state.roomPassword);
  state.roomTopicBase = `voxap2p/v1/${roomHash.slice(0, 24)}`;
  state.cryptoKey = await deriveRoomCryptoKey(state.roomId, state.roomPassword);

  let brokerQueue = [];
  if (state.settings.broker === 'auto') {
    brokerQueue = [...PUBLIC_BROKERS];
  } else if (state.settings.broker === 'custom' && state.settings.customBroker.trim()) {
    brokerQueue = [{ name: 'Custom WSS', url: state.settings.customBroker.trim() }];
  } else {
    const found = PUBLIC_BROKERS.find(b => b.url === state.settings.broker);
    brokerQueue = found ? [found] : [...PUBLIC_BROKERS];
  }

  let index = 0;

  const tryConnect = () => {
    if (!state.joined) return;
    const target = brokerQueue[index % brokerQueue.length];
    state.brokerName = target.name;
    hooks.setSignalingUI('connecting', `Подключение (${target.name})...`);

    if (state.mqttClient) {
      try { state.mqttClient.end(true); } catch (e) {}
    }

    let connectedOnce = false;
    const client = window.mqtt.connect(target.url, {
      clientId: 'vx_' + state.localId + '_' + Math.random().toString(16).slice(2, 6),
      clean: true,
      keepalive: 25,
      connectTimeout: 7000,
      reconnectPeriod: 0
    });
    state.mqttClient = client;

    const failTimer = setTimeout(() => {
      if (!connectedOnce && state.joined) {
        try { client.end(true); } catch (e) {}
        index++;
        tryConnect();
      }
    }, 7500);

    client.on('connect', () => {
      connectedOnce = true;
      clearTimeout(failTimer);
      hooks.setSignalingUI('connected', `P2P • ${target.name}`);
      showToast(`Сигналинг готов (${target.name}). Ожидание участников...`, 'success');

      client.subscribe([
        `${state.roomTopicBase}/broadcast`,
        `${state.roomTopicBase}/to/${state.localId}`
      ], { qos: 0 }, () => {
        sendPresence('hello');
      });

      if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
      state.heartbeatTimer = setInterval(() => {
        if (state.joined && state.mqttClient && state.mqttClient.connected) {
          sendPresence('ping');
        }
      }, 18000);
    });

    client.on('message', async (_topic, payloadBuf) => {
      try {
        const msg = await decodeSignalingPayload(payloadBuf.toString());
        if (!msg || msg.from === state.localId) return;
        handleSignalingMessage(msg);
      } catch (e) {
        console.warn('Signaling parse error:', e);
      }
    });

    client.on('error', () => {
      if (!connectedOnce) {
        clearTimeout(failTimer);
        try { client.end(true); } catch (e) {}
        index++;
        setTimeout(tryConnect, 1200);
      }
    });

    client.on('close', () => {
      if (connectedOnce && state.joined) {
        hooks.setSignalingUI('connecting', 'Переподключение...');
        setTimeout(tryConnect, 2500);
      }
    });
  };

  tryConnect();
}

export async function publishSignal(targetPeerId, payload) {
  if (!state.mqttClient || !state.mqttClient.connected) return;
  const packet = { ...payload, from: state.localId, ts: Date.now() };
  const encoded = await encodeSignalingPayload(packet);
  const topic = targetPeerId
    ? `${state.roomTopicBase}/to/${targetPeerId}`
    : `${state.roomTopicBase}/broadcast`;
  state.mqttClient.publish(topic, encoded, { qos: 0 });
}

export function sendPresence(kind = 'hello', targetPeerId = null) {
  publishSignal(targetPeerId, {
    type: kind,
    nick: state.nick,
    color: state.avatarColor,
    muted: state.muted,
    deafened: state.deafened,
    sharing: state.localScreen.active
  });
}

/* ============================================================================
 * 2. ЯЧЕИСТЫЙ WEBRTC MESH-МЕНЕДЖЕР (PERFECT NEGOTIATION + DATA CHANNEL)
 * ============================================================================ */

function handleSignalingMessage(msg) {
  const peerId = msg.from;

  if (msg.type === 'hello' || msg.type === 'hello-ack' || msg.type === 'ping') {
    const existed = state.peers.has(peerId);
    const peer = getOrCreatePeer(peerId, {
      nick: msg.nick || 'Участник',
      color: msg.color || AVATAR_COLORS[0],
      muted: !!msg.muted,
      deafened: !!msg.deafened,
      sharing: !!msg.sharing
    });

    if (msg.type === 'hello') {
      sendPresence('hello-ack', peerId);
    }

    if (!peer.pc || peer.pc.connectionState === 'failed' || peer.pc.connectionState === 'closed') {
      setupPeerConnection(peer);
    }

    if (!existed) {
      hooks.addSystemChatMessage(`${peer.nick} подключился к каналу`);
      hooks.renderParticipants();
    }
    return;
  }

  if (msg.type === 'leave') {
    removePeer(peerId, true);
    return;
  }

  const peer = state.peers.get(peerId);
  if (!peer) return;
  if (!peer.pc) setupPeerConnection(peer);

  if (msg.type === 'sdp') {
    handleRemoteDescription(peer, msg.description);
  } else if (msg.type === 'ice') {
    handleRemoteIceCandidate(peer, msg.candidate);
  }
}

function getOrCreatePeer(peerId, info = {}) {
  let peer = state.peers.get(peerId);
  if (!peer) {
    peer = {
      id: peerId,
      nick: info.nick || 'Участник',
      color: info.color || AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
      muted: !!info.muted,
      deafened: !!info.deafened,
      speaking: false,
      volume: 1.0, // 0.0 .. 2.0 (200%)
      natType: 'Подкл...',
      pingMs: null,
      pc: null,
      dc: null,
      polite: state.localId < peerId,
      makingOffer: false,
      ignoreOffer: false,
      pendingCandidates: [],

      voiceSender: null,
      screenVideoSender: null,
      screenAudioSender: null,

      remoteVoiceStreamId: null,
      remoteScreenStreamId: null,
      remoteScreenAudioTrackId: null,
      remoteScreenSurface: 'unknown',

      voiceStream: null,
      voiceSource: null,
      voiceAnalyser: null,
      voiceGain: null,
      voiceKeeperEl: null,
      voiceOutEl: null,

      screenVideoStream: null,
      screenAudioStream: null,
      screenAudioSource: null,
      screenAudioGain: null,
      screenAudioKeeper: null
    };
    state.peers.set(peerId, peer);
  } else {
    if (info.nick) peer.nick = info.nick;
    if (info.color) peer.color = info.color;
  }
  return peer;
}

function setupPeerConnection(peer) {
  if (peer.pc) {
    try { peer.pc.close(); } catch (e) {}
  }

  const pc = new RTCPeerConnection({
    iceServers: getIceServers(),
    iceCandidatePoolSize: 4
  });
  peer.pc = pc;
  peer.makingOffer = false;
  peer.ignoreOffer = false;
  peer.pendingCandidates = [];

  // Добавляем голосовой трек
  if (state.processedVoiceStream) {
    const voiceTrack = state.processedVoiceStream.getAudioTracks()[0];
    if (voiceTrack) {
      peer.voiceSender = pc.addTrack(voiceTrack, state.processedVoiceStream);
    }
  }

  // Если уже запущен стрим экрана — подключаем его новому участнику
  if (state.localScreen.active && state.localScreen.outboundStream) {
    attachLocalScreenToPeer(peer);
  }

  // P2P DataChannel
  if (!peer.polite) {
    const dc = pc.createDataChannel('voxap2p-data', { ordered: true });
    setupDataChannel(peer, dc);
  } else {
    pc.ondatachannel = (ev) => setupDataChannel(peer, ev.channel);
  }

  // Perfect Negotiation
  pc.onnegotiationneeded = async () => {
    try {
      peer.makingOffer = true;
      await pc.setLocalDescription();
      publishSignal(peer.id, { type: 'sdp', description: pc.localDescription });
    } catch (err) {
      console.warn('Negotiation error:', err);
    } finally {
      peer.makingOffer = false;
    }
  };

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) {
      publishSignal(peer.id, { type: 'ice', candidate });
    }
  };

  // Разделение входящих треков на Голос и Стрим экрана (видео + звук)
  pc.ontrack = (ev) => {
    const track = ev.track;
    const stream = ev.streams[0] || new MediaStream([track]);

    if (track.kind === 'video') {
      peer.screenVideoStream = new MediaStream([track]);
      track.onended = () => handleRemoteScreenStopped(peer);
      if (!state.activeStreamOwner) {
        state.activeStreamOwner = peer.id;
      }
      hooks.renderStreamStage();
      hooks.renderParticipants();
    } else if (track.kind === 'audio') {
      const isScreenAudio =
        (peer.remoteScreenAudioTrackId && track.id === peer.remoteScreenAudioTrackId) ||
        (peer.remoteScreenStreamId && stream.id === peer.remoteScreenStreamId) ||
        (peer.voiceStream && peer.voiceStream.id !== stream.id && peer.voiceStream.getAudioTracks().some(t => t.readyState === 'live'));

      if (isScreenAudio) {
        attachRemoteScreenAudio(peer, track);
        track.onended = () => cleanupPeerScreenAudio(peer);
        hooks.renderStreamStage();
      } else {
        attachRemoteVoiceStream(peer, stream);
      }
    }
  };

  pc.oniceconnectionstatechange = () => {
    const st = pc.iceConnectionState;
    if (st === 'connected' || st === 'completed') {
      updatePeerStats(peer);
    } else if (st === 'failed') {
      if (!peer.polite && pc.restartIce) {
        pc.restartIce();
      }
      peer.natType = 'NAT Ошибка';
      hooks.renderParticipants();
    } else if (st === 'disconnected') {
      peer.natType = 'Переподкл...';
      hooks.renderParticipants();
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
      hooks.renderParticipants();
    }
  };
}

async function handleRemoteDescription(peer, description) {
  const pc = peer.pc;
  if (!pc) return;
  try {
    const offerCollision = description.type === 'offer' &&
      (peer.makingOffer || pc.signalingState !== 'stable');

    peer.ignoreOffer = !peer.polite && offerCollision;
    if (peer.ignoreOffer) return;

    await pc.setRemoteDescription(description);

    while (peer.pendingCandidates.length) {
      const cand = peer.pendingCandidates.shift();
      await pc.addIceCandidate(cand).catch(() => {});
    }

    if (description.type === 'offer') {
      await pc.setLocalDescription();
      publishSignal(peer.id, { type: 'sdp', description: pc.localDescription });
    }
  } catch (err) {
    console.warn('setRemoteDescription error:', err);
  }
}

async function handleRemoteIceCandidate(peer, candidate) {
  const pc = peer.pc;
  if (!pc) return;
  try {
    if (pc.remoteDescription && pc.remoteDescription.type) {
      await pc.addIceCandidate(candidate);
    } else {
      peer.pendingCandidates.push(candidate);
    }
  } catch (err) {
    if (!peer.ignoreOffer) console.warn('addIceCandidate error:', err);
  }
}

function setupDataChannel(peer, dc) {
  peer.dc = dc;
  dc.onopen = () => {
    sendDataToPeer(peer, buildMetaPayload());
  };

  dc.onmessage = (ev) => {
    try {
      const data = JSON.parse(ev.data);
      handleDataChannelMessage(peer, data);
    } catch (e) {}
  };
}

function buildMetaPayload() {
  return {
    type: 'meta',
    nick: state.nick,
    color: state.avatarColor,
    muted: state.muted,
    deafened: state.deafened,
    voiceStreamId: state.processedVoiceStream ? state.processedVoiceStream.id : null,
    screenStreamId: state.localScreen.active && state.localScreen.outboundStream ? state.localScreen.outboundStream.id : null,
    screenAudioTrackId: state.localScreen.active && state.localScreen.audioTrack ? state.localScreen.audioTrack.id : null,
    screenSurface: state.localScreen.displaySurface
  };
}

export function sendDataToPeer(peer, obj) {
  if (peer.dc && peer.dc.readyState === 'open') {
    peer.dc.send(JSON.stringify(obj));
  }
}

export function broadcastData(obj) {
  state.peers.forEach(peer => sendDataToPeer(peer, obj));
}

export function broadcastMeta() {
  broadcastData(buildMetaPayload());
}

function handleDataChannelMessage(peer, data) {
  if (data.type === 'meta') {
    peer.nick = data.nick || peer.nick;
    peer.color = data.color || peer.color;
    peer.muted = !!data.muted;
    peer.deafened = !!data.deafened;
    if (data.voiceStreamId) peer.remoteVoiceStreamId = data.voiceStreamId;
    peer.remoteScreenStreamId = data.screenStreamId || null;
    peer.remoteScreenAudioTrackId = data.screenAudioTrackId || null;
    peer.remoteScreenSurface = data.screenSurface || 'unknown';
    hooks.renderParticipants();
    hooks.renderStreamStage();
  } else if (data.type === 'screen-stop') {
    handleRemoteScreenStopped(peer);
  } else if (data.type === 'chat') {
    hooks.appendChatMessage({
      nick: peer.nick,
      color: peer.color,
      text: data.text,
      ts: data.ts || Date.now(),
      isSelf: false
    });
  }
}

function handleRemoteScreenStopped(peer) {
  peer.screenVideoStream = null;
  peer.remoteScreenStreamId = null;
  peer.remoteScreenAudioTrackId = null;
  cleanupPeerScreenAudio(peer);
  if (state.activeStreamOwner === peer.id) {
    state.activeStreamOwner = findNextAvailableStreamOwner();
  }
  hooks.renderStreamStage();
  hooks.renderParticipants();
}

export function removePeer(peerId, notify = false) {
  const peer = state.peers.get(peerId);
  if (!peer) return;
  if (notify) {
    hooks.addSystemChatMessage(`${peer.nick} покинул канал`);
  }
  cleanupPeerVoiceNodes(peer);
  cleanupPeerScreenAudio(peer);
  try { if (peer.dc) peer.dc.close(); } catch (e) {}
  try { if (peer.pc) peer.pc.close(); } catch (e) {}
  state.peers.delete(peerId);

  if (state.activeStreamOwner === peerId) {
    state.activeStreamOwner = findNextAvailableStreamOwner();
  }
  hooks.renderStreamStage();
  hooks.renderParticipants();
}

export function findNextAvailableStreamOwner() {
  for (const [id, peer] of state.peers.entries()) {
    if (peer.screenVideoStream) return id;
  }
  if (state.localScreen.active) return 'local';
  return null;
}

/**
 * Диагностика NAT (P2P UDP / LAN / TURN) и пинга
 */
export async function updatePeerStats(peer) {
  if (!peer.pc || peer.pc.connectionState !== 'connected') return;
  try {
    const stats = await peer.pc.getStats();
    let activePair = null;
    stats.forEach(report => {
      if (report.type === 'candidate-pair' && (report.nominated || report.state === 'succeeded')) {
        if (!activePair || report.bytesReceived > activePair.bytesReceived) {
          activePair = report;
        }
      }
    });
    if (activePair) {
      if (typeof activePair.currentRoundTripTime === 'number') {
        peer.pingMs = Math.round(activePair.currentRoundTripTime * 1000);
      }
      const localCand = stats.get(activePair.localCandidateId);
      const remoteCand = stats.get(activePair.remoteCandidateId);
      const cType = (localCand && localCand.candidateType === 'relay') || (remoteCand && remoteCand.candidateType === 'relay')
        ? 'TURN Relay'
        : (localCand && localCand.candidateType === 'host' && remoteCand && remoteCand.candidateType === 'host')
          ? 'LAN UDP'
          : 'P2P UDP (STUN)';
      peer.natType = cType;
    }
  } catch (e) {}
}

/* ============================================================================
 * 3. СТРИМ ЭКРАНА СО ЗВУКОМ И ИЗОЛЯЦИЕЙ ГОЛОСОВ
 * ============================================================================ */

export async function startScreenShare() {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
    showToast('Ваш браузер или устройство не поддерживает захват экрана.', 'error');
    return;
  }

  const res = $('screen-res').value;
  const fps = parseInt($('screen-fps').value, 10) || 30;
  const withAudio = $('screen-with-audio').checked;
  const autoDucker = $('screen-auto-ducker').checked;
  const duckerDepth = parseFloat($('screen-ducker-depth').value) || 0.08;
  const maxBitrateKbps = parseInt($('screen-bitrate').value, 10) || 2500;

  const videoConstraints = {
    frameRate: { ideal: fps, max: fps }
  };
  if (res === '720') {
    videoConstraints.width = { ideal: 1280, max: 1280 };
    videoConstraints.height = { ideal: 720, max: 720 };
  } else if (res === '1080') {
    videoConstraints.width = { ideal: 1920, max: 1920 };
    videoConstraints.height = { ideal: 1080, max: 1080 };
  }

  const displayOptions = {
    video: videoConstraints,
    audio: withAudio ? {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
      sampleRate: 48000
    } : false,
    selfBrowserSurface: 'exclude', // Исключает вкладку чата из списка выбора в Chrome/Edge
    surfaceSwitching: 'include',
    systemAudio: 'include'
  };

  let rawStream;
  try {
    rawStream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
  } catch (err) {
    if (err.name !== 'NotAllowedError') {
      showToast('Не удалось начать трансляцию экрана: ' + err.message, 'error');
    }
    return;
  }

  if (state.localScreen.active) {
    stopScreenShare(false);
  }

  const videoTrack = rawStream.getVideoTracks()[0];
  const rawAudioTrack = rawStream.getAudioTracks()[0] || null;
  const settings = videoTrack.getSettings ? videoTrack.getSettings() : {};
  const surface = settings.displaySurface || 'unknown';

  // Пропускаем аудио стрима через GainNode для Smart Voice Ducker
  const outboundTracks = [videoTrack];
  let processedScreenAudioTrack = null;
  let duckerGainNode = null;

  if (rawAudioTrack) {
    const ctx = ensureAudioContext();
    const src = ctx.createMediaStreamSource(new MediaStream([rawAudioTrack]));
    duckerGainNode = ctx.createGain();
    duckerGainNode.gain.value = 1.0;
    const dest = ctx.createMediaStreamDestination();
    src.connect(duckerGainNode);
    duckerGainNode.connect(dest);
    processedScreenAudioTrack = dest.stream.getAudioTracks()[0];
    outboundTracks.push(processedScreenAudioTrack);
  } else if (withAudio) {
    showToast('Экран захвачен без звука. Поставьте галочку «Предоставить доступ к аудио» в окне браузера.', 'warn');
  }

  const outboundStream = new MediaStream(outboundTracks);
  const usingSeparateSink = !!state.settings.speakerId;
  const shouldEnableDucker = !!rawAudioTrack && autoDucker && (surface !== 'browser') && !usingSeparateSink;

  state.localScreen = {
    active: true,
    rawStream,
    outboundStream,
    videoTrack,
    audioTrack: processedScreenAudioTrack,
    displaySurface: surface,
    duckerEnabled: shouldEnableDucker,
    duckerDepth,
    duckerGainNode,
    maxBitrateKbps
  };

  videoTrack.onended = () => stopScreenShare(true);

  broadcastMeta();
  state.peers.forEach(peer => attachLocalScreenToPeer(peer));

  if (!state.activeStreamOwner) {
    state.activeStreamOwner = 'local';
  }

  $('modal-screen').classList.add('hidden');
  hooks.updateLocalStreamBanner();
  hooks.renderStreamStage();
  hooks.renderParticipants();
  hooks.updateControlButtons();

  if (surface === 'browser' && rawAudioTrack) {
    showToast('Идеальная изоляция: захвачена вкладка — голоса участников на 100% исключены!', 'success');
  } else if (shouldEnableDucker) {
    showToast('Захвачен экран: включён Smart Voice Ducker (Анти-эхо при речи друзей).', 'info');
  } else if (usingSeparateSink && rawAudioTrack) {
    showToast('Стрим запущен с раздельным выводом голосов (setSinkId).', 'success');
  }
}

export function attachLocalScreenToPeer(peer) {
  if (!peer.pc || !state.localScreen.active || !state.localScreen.outboundStream) return;
  const { videoTrack, audioTrack, outboundStream, maxBitrateKbps } = state.localScreen;

  if (videoTrack) {
    peer.screenVideoSender = peer.pc.addTrack(videoTrack, outboundStream);
    applyVideoBitrateLimit(peer.screenVideoSender, maxBitrateKbps);
  }
  if (audioTrack) {
    peer.screenAudioSender = peer.pc.addTrack(audioTrack, outboundStream);
  }
}

async function applyVideoBitrateLimit(sender, kbps) {
  if (!sender || typeof sender.getParameters !== 'function') return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || !params.encodings.length) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = kbps * 1000;
    await sender.setParameters(params);
  } catch (e) {}
}

export function stopScreenShare(notifyPeers = true) {
  if (!state.localScreen.active) return;

  state.peers.forEach(peer => {
    if (peer.pc) {
      if (peer.screenVideoSender) {
        try { peer.pc.removeTrack(peer.screenVideoSender); } catch (e) {}
        peer.screenVideoSender = null;
      }
      if (peer.screenAudioSender) {
        try { peer.pc.removeTrack(peer.screenAudioSender); } catch (e) {}
        peer.screenAudioSender = null;
      }
    }
  });

  if (state.localScreen.rawStream) {
    state.localScreen.rawStream.getTracks().forEach(t => t.stop());
  }
  if (state.localScreen.audioTrack) {
    state.localScreen.audioTrack.stop();
  }

  state.localScreen.active = false;
  state.localScreen.rawStream = null;
  state.localScreen.outboundStream = null;
  state.localScreen.videoTrack = null;
  state.localScreen.audioTrack = null;
  state.localScreen.duckerGainNode = null;
  state.localScreen.duckerEnabled = false;

  if (notifyPeers) {
    broadcastData({ type: 'screen-stop' });
    broadcastMeta();
  }

  if (state.activeStreamOwner === 'local') {
    state.activeStreamOwner = findNextAvailableStreamOwner();
  }

  hooks.updateLocalStreamBanner();
  hooks.renderStreamStage();
  hooks.renderParticipants();
  hooks.updateControlButtons();
}