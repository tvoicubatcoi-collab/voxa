/**
 * ============================================================================
 * js/store.js — Константы, централизованное состояние, криптография и утилиты
 * ============================================================================
 */

export const PUBLIC_BROKERS = [
  { name: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' },
  { name: 'Mosquitto', url: 'wss://test.mosquitto.org:8081/mqtt' }
];

export const DEFAULT_STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.stunprotocol.org:3478' }
];

export const AVATAR_COLORS = [
  '#5865f2', '#eb459e', '#23a55a', '#f0b232',
  '#00a8fc', '#9b59b6', '#e67e22', '#1abc9c'
];

export const ICONS = {
  micOn: `<svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"/></svg>`,
  micOff: `<svg class="w-5 h-5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"/><path stroke-linecap="round" stroke-linejoin="round" d="M3 3l18 18"/></svg>`,
  headOn: `<svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 13v4a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3zm18 0h-3a2 2 0 00-2 2v3a2 2 0 002 2h1a2 2 0 002-2v-4zM3 13a9 9 0 0118 0"/></svg>`,
  headOff: `<svg class="w-5 h-5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 13v4a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3zm18 0h-3a2 2 0 00-2 2v3a2 2 0 002 2h1a2 2 0 002-2v-4zM3 13a9 9 0 0118 0"/><path stroke-linecap="round" stroke-linejoin="round" d="M3 3l18 18"/></svg>`,
  volOn: `<svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z"/></svg>`,
  volOff: `<svg class="w-5 h-5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15zM17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2"/></svg>`
};

// Глобальное реактивное состояние приложения
export const state = {
  joined: false,
  localId: 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4),
  nick: '',
  avatarColor: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
  roomId: '',
  roomPassword: '',
  muted: false,
  deafened: false,
  speaking: false,
  pttPressed: false,
  chatOpen: window.innerWidth >= 1024,
  unreadChat: 0,

  // Сохраняемые настройки пользователя
  settings: {
    micId: '',
    speakerId: '',
    noiseSuppression: true,
    echoCancellation: true,
    autoGainControl: true,
    micMode: 'vad', // 'vad' | 'ptt'
    pttKey: 'Space',
    broker: 'auto',
    customBroker: '',
    useTurn: false,
    turnUrl: '',
    turnUser: '',
    turnPass: ''
  },

  // Аудио / WebAudio контекст
  audioCtx: null,
  rawMicStream: null,
  processedVoiceStream: null,
  micSourceNode: null,
  micGainNode: null,
  micAnalyser: null,
  micDestNode: null,

  // Локальная трансляция экрана
  localScreen: {
    active: false,
    rawStream: null,
    outboundStream: null,
    videoTrack: null,
    audioTrack: null,
    displaySurface: 'unknown', // 'browser' | 'window' | 'monitor'
    duckerEnabled: false,
    duckerDepth: 0.08,
    duckerGainNode: null,
    maxBitrateKbps: 2500
  },

  // Текущий просматриваемый стрим на сцене ('local' или peerId)
  activeStreamOwner: null,
  streamVolume: 1.0,
  streamMuted: false,

  // Удалённые участники (peerId -> PeerObject)
  peers: new Map(),

  // Сигналинг и таймеры
  mqttClient: null,
  brokerName: '',
  roomTopicBase: '',
  cryptoKey: null,
  heartbeatTimer: null,
  statsTimer: null,
  vadRafId: null
};

// Реестр колбэков UI (регистрируется из js/app.js для исключения циклических импортов)
export const hooks = {
  renderParticipants: () => {},
  renderStreamStage: () => {},
  updateControlButtons: () => {},
  updateLocalStreamBanner: () => {},
  setSignalingUI: () => {},
  appendChatMessage: () => {},
  addSystemChatMessage: () => {}
};

// Быстрый селектор по ID
export const $ = (id) => document.getElementById(id);

/**
 * Показывает всплывающее уведомление (toast)
 */
export function showToast(message, type = 'info') {
  const container = $('toast-container');
  if (!container) return;

  const colors = {
    info: 'bg-discord-darker border-discord-blurple/60 text-white',
    success: 'bg-discord-darker border-discord-green/70 text-emerald-200',
    warn: 'bg-discord-darker border-discord-amber/70 text-amber-200',
    error: 'bg-discord-darker border-discord-red/70 text-red-200'
  };

  const el = document.createElement('div');
  el.className = `toast-enter pointer-events-auto px-3.5 py-2.5 rounded-xl border shadow-xl text-xs font-medium leading-snug backdrop-blur-md ${colors[type] || colors.info}`;
  el.textContent = message;
  container.appendChild(el);

  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateX(16px)';
    el.style.transition = 'all 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 4200);
}

export function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

export function getInitials(name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return parts.length >= 2
    ? (parts[0][0] + parts[1][0]).toUpperCase()
    : name.trim().slice(0, 2).toUpperCase();
}

export function generateRoomId() {
  const words = ['nova', 'pulse', 'echo', 'orbit', 'cyber', 'storm', 'drift', 'vibe'];
  const w = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${w}-${num}`;
}

/**
 * Копирование текста в буфер обмена (работает и внутри iframe)
 */
export function copyTextToClipboard(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (e) {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

/**
 * SHA-256 хеш названия комнаты, чтобы не светить его в открытом топике MQTT-брокера
 */
export async function sha256Hex(text) {
  if (window.crypto && window.crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return 'fb_' + (h >>> 0).toString(16);
}

/**
 * Деривация AES-GCM ключа из пароля комнаты (PBKDF2)
 */
export async function deriveRoomCryptoKey(roomId, password) {
  if (!password || !window.crypto || !window.crypto.subtle) return null;
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('voxap2p::' + roomId), iterations: 50000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encodeSignalingPayload(obj) {
  const json = JSON.stringify(obj);
  if (!state.cryptoKey) return json;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    state.cryptoKey,
    new TextEncoder().encode(json)
  );
  const b64Iv = btoa(String.fromCharCode(...iv));
  const b64Data = btoa(String.fromCharCode(...new Uint8Array(cipher)));
  return JSON.stringify({ _enc: 1, iv: b64Iv, d: b64Data });
}

export async function decodeSignalingPayload(rawStr) {
  const parsed = JSON.parse(rawStr);
  if (parsed && parsed._enc === 1) {
    if (!state.cryptoKey) return null;
    try {
      const iv = Uint8Array.from(atob(parsed.iv), c => c.charCodeAt(0));
      const data = Uint8Array.from(atob(parsed.d), c => c.charCodeAt(0));
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, state.cryptoKey, data);
      return JSON.parse(new TextDecoder().decode(plain));
    } catch (e) {
      return null;
    }
  }
  if (state.cryptoKey) return null;
  return parsed;
}

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('voxap2p_settings_v1') || '{}');
    Object.assign(state.settings, saved);
    const savedNick = localStorage.getItem('voxap2p_nick_v1');
    if (savedNick && $('input-nick')) $('input-nick').value = savedNick;
  } catch (e) {}
}

export function saveSettingsToStorage() {
  try {
    localStorage.setItem('voxap2p_settings_v1', JSON.stringify(state.settings));
    if (state.nick) localStorage.setItem('voxap2p_nick_v1', state.nick);
  } catch (e) {}
}

export function getIceServers() {
  const list = [...DEFAULT_STUN_SERVERS];
  if (state.settings.useTurn && state.settings.turnUrl.trim()) {
    const turnObj = { urls: state.settings.turnUrl.trim() };
    if (state.settings.turnUser.trim()) turnObj.username = state.settings.turnUser.trim();
    if (state.settings.turnPass.trim()) turnObj.credential = state.settings.turnPass.trim();
    list.push(turnObj);
  }
  return list;
}