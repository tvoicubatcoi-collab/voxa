/**
 * ============================================================================
 * js/app.js — Отрисовка интерфейса, чат, модалки настроек, события и запуск
 * ============================================================================
 */

import {
  ICONS,
  state,
  hooks,
  $,
  showToast,
  escapeHtml,
  getInitials,
  generateRoomId,
  copyTextToClipboard,
  loadSettings,
  saveSettingsToStorage
} from './store.js';

import {
  initLocalMicrophone,
  updateMicTransmissionState,
  applyAllOutputSinkIds,
  updateStreamAudioGains,
  startAudioAnalysisLoop
} from './audio.js';

import {
  connectSignaling,
  publishSignal,
  broadcastData,
  broadcastMeta,
  removePeer,
  updatePeerStats,
  startScreenShare,
  stopScreenShare
} from './network.js';

/* ============================================================================
 * 1. ОТОБРАЖЕНИЕ СТАТУСОВ, УЧАСТНИКОВ И СЦЕНЫ СТРИМА
 * ============================================================================ */

function setSignalingUI(mode, label) {
  const dot = $('signaling-dot');
  const txt = $('signaling-label');
  if (!dot || !txt) return;
  txt.textContent = label;
  dot.className = 'w-2 h-2 rounded-full ' + (
    mode === 'connected' ? 'bg-discord-green' :
    mode === 'error' ? 'bg-discord-red' : 'bg-discord-amber animate-pulse'
  );
}

function updateLocalStreamBanner() {
  const banner = $('local-stream-banner');
  const badge = $('local-stream-isolation-badge');
  const quickDucker = $('btn-quick-ducker');
  const statsEl = $('local-stream-stats');
  const sidebarDucker = $('sidebar-ducker-state');

  if (!state.localScreen.active) {
    banner.classList.add('hidden');
    sidebarDucker.textContent = 'Готово';
    sidebarDucker.className = 'text-discord-muted font-medium';
    return;
  }

  banner.classList.remove('hidden');
  const { displaySurface, audioTrack, duckerEnabled, maxBitrateKbps } = state.localScreen;
  const vSettings = state.localScreen.videoTrack?.getSettings?.() || {};
  statsEl.textContent = `${vSettings.height || '?'}p • ${Math.round(vSettings.frameRate || 30)} FPS • ≤${(maxBitrateKbps / 1000).toFixed(1)} Мбит/с`;

  if (!audioTrack) {
    badge.textContent = 'Без аудиодорожки';
    badge.className = 'px-2 py-0.5 rounded-md font-medium bg-white/10 text-discord-muted';
    quickDucker.classList.add('hidden');
    sidebarDucker.textContent = 'Нет звука';
  } else if (displaySurface === 'browser') {
    badge.textContent = 'Изоляция: Вкладка — голоса 100% исключены';
    badge.className = 'px-2 py-0.5 rounded-md font-medium bg-discord-green/20 text-emerald-300';
    quickDucker.classList.add('hidden');
    sidebarDucker.textContent = 'Вкладка (100%)';
    sidebarDucker.className = 'text-discord-green font-medium';
  } else if (state.settings.speakerId) {
    badge.textContent = 'Изоляция: Раздельный аудиовыход (setSinkId)';
    badge.className = 'px-2 py-0.5 rounded-md font-medium bg-discord-green/20 text-emerald-300';
    quickDucker.classList.add('hidden');
    sidebarDucker.textContent = 'Раздельный выход';
    sidebarDucker.className = 'text-discord-green font-medium';
  } else if (duckerEnabled) {
    badge.textContent = 'Весь экран + Анти-эхо Smart Voice Ducker';
    badge.className = 'px-2 py-0.5 rounded-md font-medium bg-discord-blurple/25 text-indigo-300';
    quickDucker.textContent = 'Отключить Ducker';
    quickDucker.classList.remove('hidden');
    sidebarDucker.textContent = 'Ducker активен';
    sidebarDucker.className = 'text-indigo-300 font-medium';
  } else {
    badge.textContent = 'Весь экран: голоса могут попадать в системный микс';
    badge.className = 'px-2 py-0.5 rounded-md font-medium bg-discord-amber/20 text-amber-300';
    quickDucker.textContent = 'Включить Анти-эхо Ducker';
    quickDucker.classList.remove('hidden');
    sidebarDucker.textContent = 'Выключен';
    sidebarDucker.className = 'text-discord-amber font-medium';
  }
}

function renderParticipants() {
  const total = 1 + state.peers.size;
  $('peer-count-badge').textContent = `${total} / 6`;

  // 1. Боковой список участников
  const sideContainer = $('sidebar-participants');
  sideContainer.innerHTML = '';

  sideContainer.appendChild(createSidebarRow({
    id: 'local',
    nick: state.nick + ' (Вы)',
    color: state.avatarColor,
    muted: state.muted,
    deafened: state.deafened,
    speaking: state.speaking,
    sharing: state.localScreen.active,
    isSelf: true
  }));

  state.peers.forEach(peer => {
    sideContainer.appendChild(createSidebarRow({
      id: peer.id,
      nick: peer.nick,
      color: peer.color,
      muted: peer.muted,
      deafened: peer.deafened,
      speaking: peer.speaking,
      sharing: !!peer.screenVideoStream,
      volume: peer.volume,
      natType: peer.natType,
      pingMs: peer.pingMs,
      isSelf: false
    }));
  });

  // 2. Центральная сетка карточек (компактная при просмотре стрима)
  const gridWrapper = $('voice-grid-wrapper');
  const grid = $('voice-grid');
  const hasStream = !!state.activeStreamOwner;

  if (hasStream) {
    gridWrapper.className = 'px-3 py-2.5 bg-discord-darkest/90 border-t border-white/10 shrink-0 overflow-x-auto';
    grid.className = 'flex items-center gap-2.5 w-max mx-auto';
  } else {
    gridWrapper.className = 'flex-1 overflow-y-auto p-3 sm:p-5 flex flex-col';
    const cols = total <= 1 ? 'grid-cols-1 max-w-md'
      : total === 2 ? 'grid-cols-1 sm:grid-cols-2 max-w-3xl'
      : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 max-w-5xl';
    grid.className = `grid ${cols} gap-3 sm:gap-4 my-auto w-full mx-auto`;
  }

  grid.innerHTML = '';
  grid.appendChild(createVoiceTile({
    id: 'local',
    nick: state.nick,
    color: state.avatarColor,
    muted: state.muted,
    deafened: state.deafened,
    speaking: state.speaking,
    sharing: state.localScreen.active,
    isSelf: true,
    compact: hasStream
  }));

  state.peers.forEach(peer => {
    grid.appendChild(createVoiceTile({
      id: peer.id,
      nick: peer.nick,
      color: peer.color,
      muted: peer.muted,
      deafened: peer.deafened,
      speaking: peer.speaking,
      sharing: !!peer.screenVideoStream,
      natType: peer.natType,
      pingMs: peer.pingMs,
      volume: peer.volume,
      isSelf: false,
      compact: hasStream
    }));
  });
}

function createSidebarRow(u) {
  const wrap = document.createElement('div');
  wrap.className = 'p-2 rounded-xl bg-discord-base/60 hover:bg-discord-elevated/70 border border-white/5 transition space-y-2';

  const top = document.createElement('div');
  top.className = 'flex items-center justify-between gap-2';

  const left = document.createElement('div');
  left.className = 'flex items-center gap-2.5 min-w-0';
  left.innerHTML = `
    <div data-side-avatar="${u.id}" class="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0 ${u.speaking ? 'speaking-ring' : ''}" style="background:${u.color}">
      ${escapeHtml(getInitials(u.nick))}
    </div>
    <div class="min-w-0">
      <div class="text-xs font-semibold text-white truncate">${escapeHtml(u.nick)}</div>
      <div class="text-[10px] text-discord-muted truncate">
        ${u.isSelf ? 'Вы в канале' : `${escapeHtml(u.natType || 'P2P')}${u.pingMs !== null ? ' • ' + u.pingMs + ' мс' : ''}`}
      </div>
    </div>
  `;

  const badges = document.createElement('div');
  badges.className = 'flex items-center gap-1 shrink-0';
  if (u.sharing) {
    const liveBtn = document.createElement('button');
    liveBtn.className = 'px-1.5 py-0.5 rounded bg-discord-red text-white text-[9px] font-bold uppercase hover:bg-red-500 transition';
    liveBtn.textContent = 'LIVE';
    liveBtn.title = 'Смотреть стрим';
    liveBtn.onclick = () => {
      state.activeStreamOwner = u.id;
      renderStreamStage();
      renderParticipants();
    };
    badges.appendChild(liveBtn);
  }
  if (u.muted) {
    badges.insertAdjacentHTML('beforeend', `<span class="text-red-400" title="Микрофон выкл">${ICONS.micOff.replace('w-5 h-5', 'w-3.5 h-3.5')}</span>`);
  }
  if (u.deafened) {
    badges.insertAdjacentHTML('beforeend', `<span class="text-red-400" title="Звук выкл">${ICONS.headOff.replace('w-5 h-5', 'w-3.5 h-3.5')}</span>`);
  }

  top.appendChild(left);
  top.appendChild(badges);
  wrap.appendChild(top);

  // Индивидуальная громкость участника (0–200%)
  if (!u.isSelf) {
    const volRow = document.createElement('div');
    volRow.className = 'flex items-center gap-2 px-1';
    const pct = Math.round((u.volume ?? 1) * 100);
    volRow.innerHTML = `
      <span class="text-[10px] text-discord-muted w-9 shrink-0">Голос</span>
      <input type="range" min="0" max="200" value="${pct}" class="voxa-slider flex-1" />
      <span class="text-[10px] font-semibold text-white w-8 text-right shrink-0">${pct}%</span>
    `;
    const slider = volRow.querySelector('input');
    const label = volRow.querySelector('span:last-child');
    slider.oninput = () => {
      const val = parseInt(slider.value, 10) / 100;
      label.textContent = slider.value + '%';
      const p = state.peers.get(u.id);
      if (p) {
        p.volume = val;
        if (p.voiceGain && state.audioCtx && !state.deafened) {
          p.voiceGain.gain.setTargetAtTime(val, state.audioCtx.currentTime, 0.02);
        }
      }
    };
    wrap.appendChild(volRow);
  }

  return wrap;
}

function createVoiceTile(u) {
  const card = document.createElement('div');
  card.setAttribute('data-card-id', u.id);

  if (u.compact) {
    card.className = `flex items-center gap-2.5 px-3 py-2 rounded-xl bg-discord-darker border border-white/10 transition ${u.speaking ? 'speaking-card' : ''}`;
    card.innerHTML = `
      <div data-avatar-id="${u.id}" class="w-8 h-8 rounded-full flex items-center justify-center font-bold text-white text-xs shrink-0 ${u.speaking ? 'speaking-ring' : ''}" style="background:${u.color}">
        ${escapeHtml(getInitials(u.nick))}
      </div>
      <div class="text-xs font-semibold text-white whitespace-nowrap">${escapeHtml(u.nick)}</div>
      ${u.muted ? `<span class="text-red-400">${ICONS.micOff.replace('w-5 h-5', 'w-3.5 h-3.5')}</span>` : ''}
      ${u.sharing ? `<span class="px-1.5 py-0.5 rounded bg-discord-red text-[9px] font-bold text-white">LIVE</span>` : ''}
    `;
    if (u.sharing) {
      card.style.cursor = 'pointer';
      card.onclick = () => {
        state.activeStreamOwner = u.id;
        renderStreamStage();
      };
    }
    return card;
  }

  card.className = `relative rounded-2xl bg-discord-darker border-2 border-white/5 p-5 sm:p-6 flex flex-col items-center justify-center min-h-[175px] sm:min-h-[210px] transition ${u.speaking ? 'speaking-card' : ''}`;
  card.innerHTML = `
    <div class="absolute top-3 right-3 flex items-center gap-1.5">
      ${u.sharing ? `<button class="watch-btn px-2 py-0.5 rounded-md bg-discord-red hover:bg-red-500 text-white text-[10px] font-bold uppercase tracking-wider transition">LIVE</button>` : ''}
      ${!u.isSelf ? `<span class="px-2 py-0.5 rounded-md bg-discord-darkest text-[10px] text-discord-muted border border-white/5">${escapeHtml(u.natType || 'P2P')}${u.pingMs !== null ? ' • ' + u.pingMs + 'ms' : ''}</span>` : `<span class="px-2 py-0.5 rounded-md bg-discord-blurple/20 text-[10px] text-indigo-300 font-semibold">Вы</span>`}
    </div>

    <div data-avatar-id="${u.id}" class="w-20 h-20 rounded-full flex items-center justify-center text-2xl font-extrabold text-white shadow-lg mb-3 ${u.speaking ? 'speaking-ring' : ''}" style="background:${u.color}">
      ${escapeHtml(getInitials(u.nick))}
    </div>

    <div class="flex items-center gap-1.5 max-w-full">
      <span class="font-bold text-white text-sm sm:text-base truncate">${escapeHtml(u.nick)}</span>
      ${u.muted ? `<span class="text-red-400 shrink-0">${ICONS.micOff.replace('w-5 h-5', 'w-4 h-4')}</span>` : ''}
      ${u.deafened ? `<span class="text-red-400 shrink-0">${ICONS.headOff.replace('w-5 h-5', 'w-4 h-4')}</span>` : ''}
    </div>
  `;

  const watchBtn = card.querySelector('.watch-btn');
  if (watchBtn) {
    watchBtn.onclick = () => {
      state.activeStreamOwner = u.id;
      renderStreamStage();
      renderParticipants();
    };
  }
  return card;
}

function renderStreamStage() {
  const stage = $('stream-stage');
  const tabs = $('stream-tabs');
  const videoEl = $('stream-video');
  const ownerPill = $('stream-owner-pill');
  const qualityPill = $('stream-quality-pill');
  const audioControls = $('stream-audio-controls');

  const streamers = [];
  if (state.localScreen.active && state.localScreen.outboundStream) {
    streamers.push({ id: 'local', nick: state.nick + ' (Ваш экран)', stream: state.localScreen.outboundStream, isLocal: true });
  }
  state.peers.forEach(peer => {
    if (peer.screenVideoStream) {
      streamers.push({ id: peer.id, nick: peer.nick, stream: peer.screenVideoStream, isLocal: false, peer });
    }
  });

  if (!streamers.length) {
    state.activeStreamOwner = null;
    stage.classList.add('hidden');
    videoEl.srcObject = null;
    updateStreamAudioGains();
    return;
  }

  let current = streamers.find(s => s.id === state.activeStreamOwner);
  if (!current) {
    current = streamers[0];
    state.activeStreamOwner = current.id;
  }

  stage.classList.remove('hidden');

  tabs.innerHTML = '';
  streamers.forEach(s => {
    const btn = document.createElement('button');
    const active = s.id === current.id;
    btn.className = `px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition flex items-center gap-1.5 ${
      active ? 'bg-discord-blurple text-white' : 'bg-white/10 text-discord-muted hover:text-white'
    }`;
    btn.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-red-400"></span><span>${escapeHtml(s.nick)}</span>`;
    btn.onclick = () => {
      state.activeStreamOwner = s.id;
      renderStreamStage();
    };
    tabs.appendChild(btn);
  });

  // Звук стрима идёт через отдельный WebAudio GainNode, поэтому на <video> всегда muted
  videoEl.muted = true;
  if (videoEl.srcObject !== current.stream) {
    videoEl.srcObject = current.stream;
    videoEl.play().catch(() => {});
  }

  ownerPill.textContent = `Стрим: ${current.nick}`;
  const vt = current.stream.getVideoTracks()[0];
  const vset = vt && vt.getSettings ? vt.getSettings() : {};
  qualityPill.textContent = vset.height ? `${vset.width}×${vset.height}` : 'HD P2P';

  if (current.isLocal) {
    audioControls.classList.add('opacity-40', 'pointer-events-none');
  } else {
    audioControls.classList.remove('opacity-40', 'pointer-events-none');
  }

  updateStreamAudioGains();
}

function updateControlButtons() {
  const micHtml = state.muted || state.deafened ? ICONS.micOff : ICONS.micOn;
  const headHtml = state.deafened ? ICONS.headOff : ICONS.headOn;

  $('btn-mute').innerHTML = micHtml;
  $('dock-btn-mute').innerHTML = micHtml.replace('w-5 h-5', 'w-4 h-4');
  $('btn-mute').className = `w-12 h-12 rounded-2xl flex items-center justify-center transition shadow-md ${
    state.muted || state.deafened ? 'bg-discord-red/25 border border-discord-red/50 text-red-300' : 'bg-discord-elevated hover:bg-discord-hover text-white'
  }`;

  $('btn-deafen').innerHTML = headHtml;
  $('dock-btn-deafen').innerHTML = headHtml.replace('w-5 h-5', 'w-4 h-4');
  $('btn-deafen').className = `w-12 h-12 rounded-2xl flex items-center justify-center transition shadow-md ${
    state.deafened ? 'bg-discord-red/25 border border-discord-red/50 text-red-300' : 'bg-discord-elevated hover:bg-discord-hover text-white'
  }`;

  const scrBtn = $('btn-screen-share');
  const scrLbl = $('btn-screen-label');
  if (state.localScreen.active) {
    scrBtn.className = 'h-12 px-4 sm:px-5 rounded-2xl bg-discord-green hover:bg-emerald-600 text-white font-semibold text-sm flex items-center justify-center gap-2 transition shadow-md shadow-discord-green/25';
    scrLbl.textContent = 'Идёт стрим';
  } else {
    scrBtn.className = 'h-12 px-4 sm:px-5 rounded-2xl bg-discord-elevated hover:bg-discord-hover text-white font-semibold text-sm flex items-center justify-center gap-2 transition shadow-md';
    scrLbl.textContent = 'Стрим экрана';
  }

  const isPtt = state.settings.micMode === 'ptt';
  $('ptt-touch-bar').classList.toggle('hidden', !isPtt);
  $('ptt-key-hint').textContent = state.settings.pttKey;
  $('sidebar-mic-mode').textContent = isPtt ? `PTT (${state.settings.pttKey})` : 'Голос (VAD)';

  $('btn-stream-mute').innerHTML = state.streamMuted ? ICONS.volOff : ICONS.volOn;
}

/* ============================================================================
 * 2. P2P ТЕКСТОВЫЙ ЧАТ
 * ============================================================================ */

function appendChatMessage({ nick, color, text, ts, isSelf }) {
  const box = $('chat-messages');
  const timeStr = new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const item = document.createElement('div');
  item.className = 'flex items-start gap-2.5';
  item.innerHTML = `
    <div class="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0 mt-0.5" style="background:${color}">
      ${escapeHtml(getInitials(nick))}
    </div>
    <div class="min-w-0 flex-1">
      <div class="flex items-baseline gap-2">
        <span class="text-xs font-bold ${isSelf ? 'text-indigo-300' : 'text-white'} truncate">${escapeHtml(nick)}</span>
        <span class="text-[10px] text-discord-muted">${timeStr}</span>
      </div>
      <p class="text-xs text-discord-text break-words leading-relaxed mt-0.5">${escapeHtml(text)}</p>
    </div>
  `;
  box.appendChild(item);
  box.scrollTop = box.scrollHeight;

  if (!state.chatOpen && !isSelf) {
    state.unreadChat++;
    const badge = $('chat-unread-badge');
    badge.textContent = state.unreadChat > 9 ? '9+' : String(state.unreadChat);
    badge.classList.remove('hidden');
  }
}

function addSystemChatMessage(text) {
  const box = $('chat-messages');
  const div = document.createElement('div');
  div.className = 'text-center text-[11px] text-discord-muted py-1';
  div.textContent = `• ${text} •`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function setChatSidebarOpen(open) {
  state.chatOpen = open;
  const el = $('chat-sidebar');
  el.classList.toggle('hidden', !open);
  if (open) {
    state.unreadChat = 0;
    $('chat-unread-badge').classList.add('hidden');
    if (window.innerWidth < 1024) {
      $('mobile-backdrop').classList.remove('hidden');
    }
  } else if (window.innerWidth < 1024) {
    $('mobile-backdrop').classList.add('hidden');
  }
}

/* ============================================================================
 * 3. УСТРОЙСТВА И МОДАЛЬНОЕ ОКНО НАСТРОЕК
 * ============================================================================ */

async function populateDeviceSelectors() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const micSel = $('select-mic');
    const spkSel = $('select-speaker');

    micSel.innerHTML = '<option value="">Микрофон по умолчанию</option>';
    spkSel.innerHTML = '<option value="">Системный выход по умолчанию</option>';

    devices.forEach((d, idx) => {
      if (d.kind === 'audioinput') {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Микрофон #${idx + 1}`;
        if (d.deviceId === state.settings.micId) opt.selected = true;
        micSel.appendChild(opt);
      } else if (d.kind === 'audiooutput') {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Динамики / Наушники #${idx + 1}`;
        if (d.deviceId === state.settings.speakerId) opt.selected = true;
        spkSel.appendChild(opt);
      }
    });

    const supportsSink = typeof HTMLMediaElement.prototype.setSinkId === 'function';
    spkSel.disabled = !supportsSink;
    if (!supportsSink) {
      $('sinkid-note').textContent = 'Ваш браузер не поддерживает setSinkId (доступно в Chrome/Edge/Brave). Используйте системный выход по умолчанию.';
    }
  } catch (e) {}
}

function openSettingsModal() {
  $('opt-noise').checked = state.settings.noiseSuppression;
  $('opt-echo').checked = state.settings.echoCancellation;
  $('opt-agc').checked = state.settings.autoGainControl;
  document.querySelectorAll('input[name="mic-mode"]').forEach(r => {
    r.checked = (r.value === state.settings.micMode);
  });
  $('ptt-config-row').classList.toggle('hidden', state.settings.micMode !== 'ptt');
  $('btn-bind-ptt').textContent = state.settings.pttKey;

  $('select-broker').value = state.settings.broker;
  $('input-custom-broker').value = state.settings.customBroker;
  $('input-custom-broker').classList.toggle('hidden', state.settings.broker !== 'custom');

  $('opt-use-turn').checked = state.settings.useTurn;
  $('turn-fields').classList.toggle('hidden', !state.settings.useTurn);
  $('input-turn-url').value = state.settings.turnUrl;
  $('input-turn-user').value = state.settings.turnUser;
  $('input-turn-pass').value = state.settings.turnPass;

  populateDeviceSelectors();
  $('modal-settings').classList.remove('hidden');
}

async function applySettingsFromModal() {
  const prevMic = state.settings.micId;
  const prevAudioOpts = `${state.settings.noiseSuppression}-${state.settings.echoCancellation}-${state.settings.autoGainControl}`;

  state.settings.micId = $('select-mic').value;
  state.settings.speakerId = $('select-speaker').value;
  state.settings.noiseSuppression = $('opt-noise').checked;
  state.settings.echoCancellation = $('opt-echo').checked;
  state.settings.autoGainControl = $('opt-agc').checked;
  const checkedMode = document.querySelector('input[name="mic-mode"]:checked');
  state.settings.micMode = checkedMode ? checkedMode.value : 'vad';

  state.settings.broker = $('select-broker').value;
  state.settings.customBroker = $('input-custom-broker').value.trim();
  state.settings.useTurn = $('opt-use-turn').checked;
  state.settings.turnUrl = $('input-turn-url').value.trim();
  state.settings.turnUser = $('input-turn-user').value.trim();
  state.settings.turnPass = $('input-turn-pass').value.trim();

  saveSettingsToStorage();

  const newAudioOpts = `${state.settings.noiseSuppression}-${state.settings.echoCancellation}-${state.settings.autoGainControl}`;
  if (state.joined) {
    if (prevMic !== state.settings.micId || prevAudioOpts !== newAudioOpts) {
      await initLocalMicrophone();
    }
    applyAllOutputSinkIds();
    updateMicTransmissionState();
    updateLocalStreamBanner();
    updateControlButtons();
  }

  $('modal-settings').classList.add('hidden');
  showToast('Настройки сохранены и применены', 'success');
}

/* ============================================================================
 * 4. ВХОД, ВЫХОД И УПРАВЛЕНИЕ ЗВОНКОМ
 * ============================================================================ */

async function joinRoom() {
  const nick = $('input-nick').value.trim();
  let room = $('input-room').value.trim();
  const pass = $('input-password').value;

  if (!nick) {
    showToast('Введите ваш никнейм', 'warn');
    $('input-nick').focus();
    return;
  }
  if (!room) {
    room = generateRoomId();
    $('input-room').value = room;
  }

  state.nick = nick;
  state.roomId = room;
  state.roomPassword = pass;
  state.joined = true;
  saveSettingsToStorage();

  try {
    const url = new URL(window.location.href);
    url.searchParams.set('room', room);
    window.history.replaceState({}, '', url.toString());
  } catch (e) {}

  $('lobby-screen').classList.add('hidden');
  $('app-shell').classList.remove('hidden');
  $('header-room-name').textContent = room;
  $('header-lock-badge').classList.toggle('hidden', !pass);
  $('self-dock-nick').textContent = nick;
  $('self-dock-avatar').style.background = state.avatarColor;
  $('self-dock-avatar').querySelector('span').textContent = getInitials(nick);

  setChatSidebarOpen(window.innerWidth >= 1024);

  await initLocalMicrophone();
  populateDeviceSelectors();
  startAudioAnalysisLoop();

  updateControlButtons();
  renderParticipants();

  await connectSignaling();

  if (state.statsTimer) clearInterval(state.statsTimer);
  state.statsTimer = setInterval(async () => {
    for (const peer of state.peers.values()) {
      await updatePeerStats(peer);
    }
    if (state.peers.size > 0) renderParticipants();
  }, 3500);
}

function leaveRoom() {
  if (!state.joined) return;
  publishSignal(null, { type: 'leave' });

  state.joined = false;
  stopScreenShare(false);

  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
  if (state.statsTimer) clearInterval(state.statsTimer);
  if (state.vadRafId) cancelAnimationFrame(state.vadRafId);

  Array.from(state.peers.keys()).forEach(id => removePeer(id, false));

  if (state.mqttClient) {
    try { state.mqttClient.end(true); } catch (e) {}
    state.mqttClient = null;
  }

  if (state.rawMicStream) {
    state.rawMicStream.getTracks().forEach(t => t.stop());
    state.rawMicStream = null;
  }

  $('app-shell').classList.add('hidden');
  $('lobby-screen').classList.remove('hidden');
  showToast('Вы покинули голосовой канал', 'info');
}

function toggleMute() {
  state.muted = !state.muted;
  if (!state.muted && state.deafened) {
    toggleDeafen();
    return;
  }
  updateMicTransmissionState();
  broadcastMeta();
  updateControlButtons();
  renderParticipants();
}

function toggleDeafen() {
  state.deafened = !state.deafened;
  updateMicTransmissionState();
  state.peers.forEach(peer => {
    if (peer.voiceGain && state.audioCtx) {
      peer.voiceGain.gain.setTargetAtTime(state.deafened ? 0 : peer.volume, state.audioCtx.currentTime, 0.02);
    }
  });
  updateStreamAudioGains();
  broadcastMeta();
  updateControlButtons();
  renderParticipants();
}

/* ============================================================================
 * 5. ПРИВЯЗКА СОБЫТИЙ, ГОРЯЧИХ КЛАВИШ И ЗАПУСК
 * ============================================================================ */

function bindEvents() {
  // Лобби
  $('btn-gen-room').onclick = () => { $('input-room').value = generateRoomId(); };
  $('btn-join').onclick = joinRoom;
  $('btn-lobby-settings').onclick = openSettingsModal;
  $('input-nick').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(); });
  $('input-room').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(); });
  $('input-password').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(); });

  // Приглашение
  $('btn-copy-invite').onclick = () => {
    const ok = copyTextToClipboard(window.location.href);
    if (ok) {
      showToast(`Ссылка на комнату «${state.roomId}» скопирована!`, 'success');
    } else {
      showToast(`ID комнаты: ${state.roomId}`, 'info');
    }
  };

  // Кнопки управления
  $('btn-mute').onclick = toggleMute;
  $('dock-btn-mute').onclick = toggleMute;
  $('btn-deafen').onclick = toggleDeafen;
  $('dock-btn-deafen').onclick = toggleDeafen;
  $('btn-leave').onclick = leaveRoom;
  $('btn-open-settings').onclick = openSettingsModal;
  $('dock-btn-settings').onclick = openSettingsModal;

  // Стрим экрана
  $('btn-screen-share').onclick = () => {
    if (state.localScreen.active) {
      stopScreenShare(true);
    } else {
      $('modal-screen').classList.remove('hidden');
    }
  };
  $('btn-stop-screen-banner').onclick = () => stopScreenShare(true);
  $('btn-close-screen-modal').onclick = () => $('modal-screen').classList.add('hidden');
  $('btn-cancel-screen').onclick = () => $('modal-screen').classList.add('hidden');
  $('btn-start-screen-confirm').onclick = startScreenShare;

  $('screen-bitrate').oninput = (e) => {
    $('screen-bitrate-label').textContent = (parseInt(e.target.value, 10) / 1000).toFixed(1) + ' Мбит/с';
  };

  $('btn-quick-ducker').onclick = () => {
    if (!state.localScreen.active) return;
    state.localScreen.duckerEnabled = !state.localScreen.duckerEnabled;
    updateLocalStreamBanner();
    showToast(
      state.localScreen.duckerEnabled
        ? 'Анти-эхо Smart Voice Ducker включён'
        : 'Анти-эхо Smart Voice Ducker выключен',
      'info'
    );
  };

  // Плеер стрима
  $('stream-vol-slider').oninput = (e) => {
    const pct = parseInt(e.target.value, 10);
    state.streamVolume = pct / 100;
    if (pct > 0 && state.streamMuted) state.streamMuted = false;
    $('stream-vol-label').textContent = pct + '%';
    updateControlButtons();
    updateStreamAudioGains();
  };

  $('btn-stream-mute').onclick = () => {
    state.streamMuted = !state.streamMuted;
    updateControlButtons();
    updateStreamAudioGains();
  };

  $('btn-stream-fullscreen').onclick = () => {
    const el = $('stream-video-wrapper');
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    }
  };

  $('btn-stream-pip').onclick = async () => {
    const video = $('stream-video');
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture().catch(() => {});
    } else if (video.requestPictureInPicture) {
      await video.requestPictureInPicture().catch(() => {
        showToast('Режим PiP недоступен в этом браузере.', 'warn');
      });
    }
  };

  // Чат и мобильные панели
  $('btn-toggle-chat').onclick = () => setChatSidebarOpen(!state.chatOpen);
  $('btn-close-chat').onclick = () => setChatSidebarOpen(false);

  $('btn-mobile-sidebar').onclick = () => {
    const side = $('left-sidebar');
    const isClosed = side.classList.contains('-translate-x-full');
    side.classList.toggle('-translate-x-full', !isClosed);
    $('mobile-backdrop').classList.toggle('hidden', !isClosed);
  };

  $('mobile-backdrop').onclick = () => {
    $('left-sidebar').classList.add('-translate-x-full');
    if (window.innerWidth < 1024) setChatSidebarOpen(false);
    $('mobile-backdrop').classList.add('hidden');
  };

  $('chat-form').onsubmit = (e) => {
    e.preventDefault();
    const inp = $('chat-input');
    const text = inp.value.trim();
    if (!text) return;
    inp.value = '';
    const ts = Date.now();
    appendChatMessage({ nick: state.nick, color: state.avatarColor, text, ts, isSelf: true });
    broadcastData({ type: 'chat', text, ts });
  };

  // Модалка настроек
  $('btn-close-settings').onclick = () => $('modal-settings').classList.add('hidden');
  $('btn-save-settings').onclick = applySettingsFromModal;
  $('btn-refresh-devices').onclick = populateDeviceSelectors;

  document.querySelectorAll('.settings-tab').forEach(btn => {
    btn.onclick = () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.settings-tab').forEach(b => {
        const active = b.dataset.tab === tab;
        b.className = `settings-tab px-3 py-2 text-xs font-semibold border-b-2 transition ${
          active ? 'border-discord-blurple text-white' : 'border-transparent text-discord-muted hover:text-white'
        }`;
      });
      $('settings-panel-audio').classList.toggle('hidden', tab !== 'audio');
      $('settings-panel-network').classList.toggle('hidden', tab !== 'network');
    };
  });

  document.querySelectorAll('input[name="mic-mode"]').forEach(r => {
    r.onchange = () => {
      $('ptt-config-row').classList.toggle('hidden', r.value !== 'ptt');
    };
  });

  $('select-broker').onchange = (e) => {
    $('input-custom-broker').classList.toggle('hidden', e.target.value !== 'custom');
  };

  $('opt-use-turn').onchange = (e) => {
    $('turn-fields').classList.toggle('hidden', !e.target.checked);
  };

  // Привязка клавиши Push-to-Talk
  let bindingPtt = false;
  $('btn-bind-ptt').onclick = () => {
    bindingPtt = true;
    $('btn-bind-ptt').textContent = 'Нажмите клавишу...';
  };

  // Сенсорная кнопка PTT для телефонов/планшетов
  const pttBtn = $('btn-ptt-hold');
  const startPtt = (e) => {
    e.preventDefault();
    state.pttPressed = true;
    pttBtn.classList.add('bg-discord-green', 'border-discord-green');
    updateMicTransmissionState();
  };
  const endPtt = (e) => {
    e.preventDefault();
    state.pttPressed = false;
    pttBtn.classList.remove('bg-discord-green', 'border-discord-green');
    updateMicTransmissionState();
  };
  pttBtn.addEventListener('pointerdown', startPtt);
  pttBtn.addEventListener('pointerup', endPtt);
  pttBtn.addEventListener('pointercancel', endPtt);
  pttBtn.addEventListener('pointerleave', endPtt);

  // Глобальные горячие клавиши
  window.addEventListener('keydown', (e) => {
    if (bindingPtt) {
      e.preventDefault();
      bindingPtt = false;
      state.settings.pttKey = e.code;
      $('btn-bind-ptt').textContent = e.code;
      return;
    }

    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!state.joined) return;

    if (state.settings.micMode === 'ptt' && e.code === state.settings.pttKey) {
      if (!state.pttPressed) {
        e.preventDefault();
        state.pttPressed = true;
        pttBtn.classList.add('bg-discord-green', 'border-discord-green');
        updateMicTransmissionState();
      }
      return;
    }

    if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey) {
      toggleMute();
    } else if (e.code === 'KeyD' && !e.ctrlKey && !e.metaKey) {
      toggleDeafen();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (state.joined && state.settings.micMode === 'ptt' && e.code === state.settings.pttKey) {
      state.pttPressed = false;
      pttBtn.classList.remove('bg-discord-green', 'border-discord-green');
      updateMicTransmissionState();
    }
  });

  window.addEventListener('beforeunload', () => {
    if (state.joined) publishSignal(null, { type: 'leave' });
  });
}

function init() {
  // Регистрируем UI-колбэки для сетевого и аудио модулей
  hooks.renderParticipants = renderParticipants;
  hooks.renderStreamStage = renderStreamStage;
  hooks.updateControlButtons = updateControlButtons;
  hooks.updateLocalStreamBanner = updateLocalStreamBanner;
  hooks.setSignalingUI = setSignalingUI;
  hooks.appendChatMessage = appendChatMessage;
  hooks.addSystemChatMessage = addSystemChatMessage;

  loadSettings();
  bindEvents();

  const isSecure = window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!isSecure) {
    $('insecure-warning').classList.remove('hidden');
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room');
    $('input-room').value = urlRoom || generateRoomId();
  } catch (e) {
    $('input-room').value = generateRoomId();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}