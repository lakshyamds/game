import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';

type TeamId = 'red' | 'blue';
type MatchPhase = 'lobby' | 'countdown' | 'active' | 'ended';
type PowerUpType = 'heal' | 'shield';
type DurationOption = 1 | 2 | 3 | 5 | 10;
type AmmoOption = 10 | 20 | 30 | 50 | 100;
type ReloadOption = 1 | 2 | 3 | 4 | 5;

const DURATION_OPTIONS: DurationOption[] = [1, 2, 3, 5, 10];
const AMMO_OPTIONS: AmmoOption[] = [10, 20, 30, 50, 100];
const RELOAD_OPTIONS: ReloadOption[] = [1, 2, 3, 4, 5];

const STARTING_HP = 400;
const RESPAWN_SECONDS = 5;
const RESPAWN_MS = RESPAWN_SECONDS * 1000;
const COUNTDOWN_MS = 3200;
const SPAWN_SHIELD_MS = 2200;
const MAX_TEAM_SIZE = 4;
const MAX_PLAYERS = 8;
const MIN_PLAYERS_TO_START = 2;
const SHOT_DAMAGE = 50;
const KILLS_PER_POWER = 5;
const POWER_HEAL_AMOUNT = 150;
const POWER_SHIELD_MS = 10_000;
const SHOT_COOLDOWN_MS = 200;

interface ServerPlayer {
  uid: string;
  roomCode: string;
  playerNumber: number; // 1..8
  name: string;
  team: TeamId;
  slotIndex: number; // 0..3
  ready: boolean;
  hp: number;
  maxHp: number;
  ammo: number;
  alive: boolean;
  respawnAtMs: number;
  shieldUntilMs: number;
  powerCharges: number;
  kills: number;
  deaths: number;
  damageDealt: number;
  shotsFired: number;
  shotsHit: number;
  beaconActive: boolean;
  lastHitAtMs: number;
  lastHitDamage: number;
  lastHitBy: string;
  lastShotAtMs: number;
  connected: boolean;
  lastSeenAtMs: number;
  socket: WebSocket | null;
}

interface CombatEvent {
  id: string;
  eventType: 'hit' | 'ko' | 'power_heal' | 'power_shield';
  actorUid: string;
  actorName: string;
  actorTeam: TeamId;
  targetUid: string;
  targetName: string;
  targetTeam: TeamId;
  damage: number;
  createdAtMs: number;
}

interface Room {
  roomCode: string;
  hostUid: string;
  phase: MatchPhase;
  redScore: number;
  blueScore: number;
  durationMin: DurationOption;
  maxAmmo: AmmoOption;
  reloadSec: ReloadOption;
  startingHp: number;
  respawnSec: number;
  winner: 'none' | 'red' | 'blue' | 'draw';
  countdownEndsAtMs: number;
  matchEndsAtMs: number;
  players: Map<string, ServerPlayer>;
  events: CombatEvent[];
  lastActivityAtMs: number;
}

const rooms = new Map<string, Room>();
const socketMeta = new WeakMap<WebSocket, { roomCode: string | null; uid: string | null }>();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeRoomCode(): string {
  for (let i = 0; i < 20; i++) {
    let code = '';
    for (let j = 0; j < 4; j++) {
      code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(2).toString('hex').toUpperCase();
}

function cleanName(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[<>&"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 18);
  return cleaned || `Player ${1 + Math.floor(Math.random() * 8)}`;
}

function cleanRoomCode(raw: unknown): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

function validTeam(raw: unknown): TeamId {
  return raw === 'blue' ? 'blue' : 'red';
}

function validDuration(raw: unknown, fallback: DurationOption): DurationOption {
  const n = Number(raw) as DurationOption;
  return DURATION_OPTIONS.includes(n) ? n : fallback;
}

function validAmmo(raw: unknown, fallback: AmmoOption): AmmoOption {
  const n = Number(raw) as AmmoOption;
  return AMMO_OPTIONS.includes(n) ? n : fallback;
}

function validReload(raw: unknown, fallback: ReloadOption): ReloadOption {
  const n = Number(raw) as ReloadOption;
  return RELOAD_OPTIONS.includes(n) ? n : fallback;
}

function findOpenSlot(room: Room, team: TeamId, excludeUid?: string): number | null {
  const taken = new Set<number>();
  for (const p of room.players.values()) {
    if (p.uid !== excludeUid && p.team === team) taken.add(p.slotIndex);
  }
  for (let i = 0; i < MAX_TEAM_SIZE; i++) {
    if (!taken.has(i)) return i;
  }
  return null;
}

function assignTeamAndSlot(
  room: Room,
  preferred: TeamId,
  excludeUid?: string
): { team: TeamId; slotIndex: number; playerNumber: number } | null {
  const s1 = findOpenSlot(room, preferred, excludeUid);
  if (s1 !== null) {
    return { team: preferred, slotIndex: s1, playerNumber: preferred === 'red' ? s1 + 1 : s1 + 5 };
  }
  const other: TeamId = preferred === 'red' ? 'blue' : 'red';
  const s2 = findOpenSlot(room, other, excludeUid);
  if (s2 !== null) {
    return { team: other, slotIndex: s2, playerNumber: other === 'red' ? s2 + 1 : s2 + 5 };
  }
  return null;
}

function serializePlayer(p: ServerPlayer) {
  return {
    uid: p.uid,
    roomCode: p.roomCode,
    playerNumber: p.playerNumber,
    name: p.name,
    team: p.team,
    slotIndex: p.slotIndex,
    ready: p.ready,
    hp: p.hp,
    maxHp: p.maxHp,
    ammo: p.ammo,
    alive: p.alive,
    respawnAtMs: p.respawnAtMs,
    shieldUntilMs: p.shieldUntilMs,
    powerCharges: p.powerCharges,
    kills: p.kills,
    deaths: p.deaths,
    damageDealt: p.damageDealt,
    shotsFired: p.shotsFired,
    shotsHit: p.shotsHit,
    beaconActive: p.beaconActive,
    lastHitAtMs: p.lastHitAtMs,
    lastHitDamage: p.lastHitDamage,
    lastHitBy: p.lastHitBy,
  };
}

function buildSnapshot(room: Room) {
  const players = Array.from(room.players.values())
    .sort((a, b) => a.playerNumber - b.playerNumber)
    .map(serializePlayer);

  return {
    room: {
      roomCode: room.roomCode,
      hostUid: room.hostUid,
      phase: room.phase,
      redScore: room.redScore,
      blueScore: room.blueScore,
      durationMin: room.durationMin,
      maxAmmo: room.maxAmmo,
      reloadSec: room.reloadSec,
      startingHp: room.startingHp,
      respawnSec: room.respawnSec,
      winner: room.winner,
      countdownEndsAtMs: room.countdownEndsAtMs,
      matchEndsAtMs: room.matchEndsAtMs,
      playerCount: players.length,
      memberUids: players.map((p) => p.uid),
    },
    players,
    events: room.events.slice(0, 10),
    serverTimeMs: Date.now(),
  };
}

function sendJson(ws: WebSocket | null, payload: unknown): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore closed socket errors
  }
}

function broadcastRoom(room: Room): void {
  const serialized = JSON.stringify({ type: 'room:state', ...buildSnapshot(room) });
  for (const p of room.players.values()) {
    if (p.socket && p.socket.readyState === WebSocket.OPEN) {
      try {
        p.socket.send(serialized);
      } catch {
        // Ignore closed socket errors
      }
    }
  }
}

function ensureHost(room: Room): void {
  const list = Array.from(room.players.values());
  if (list.length === 0) return;
  const current = list.find((p) => p.uid === room.hostUid && p.connected);
  if (current) return;
  const next = list.find((p) => p.connected) ?? list[0];
  room.hostUid = next.uid;
}

function finishMatch(room: Room): void {
  room.phase = 'ended';
  room.winner =
    room.redScore > room.blueScore ? 'red' : room.blueScore > room.redScore ? 'blue' : 'draw';
  room.lastActivityAtMs = Date.now();
  broadcastRoom(room);
}

// Authoritative server tick: countdown -> active, match end, 5s respawn, stale cleanup
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    let dirty = false;

    if (room.phase === 'countdown' && now >= room.countdownEndsAtMs) {
      room.phase = 'active';
      dirty = true;
    }

    if (room.phase === 'active') {
      if (room.matchEndsAtMs > 0 && now >= room.matchEndsAtMs) {
        finishMatch(room);
        continue;
      }
      for (const p of room.players.values()) {
        if (!p.alive && p.respawnAtMs > 0 && now >= p.respawnAtMs) {
          p.alive = true;
          p.hp = STARTING_HP;
          p.ammo = room.maxAmmo;
          p.respawnAtMs = 0;
          p.shieldUntilMs = now + SPAWN_SHIELD_MS;
          dirty = true;
        }
      }
    }

    for (const [uid, p] of room.players.entries()) {
      const ttl = room.phase === 'lobby' ? 90_000 : 300_000;
      if (!p.connected && now - p.lastSeenAtMs > ttl) {
        room.players.delete(uid);
        dirty = true;
      }
    }

    if (room.players.size === 0 && now - room.lastActivityAtMs > 120_000) {
      rooms.delete(code);
      continue;
    }

    if (dirty) {
      ensureHost(room);
      broadcastRoom(room);
    }
  }
}, 250);

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeRooms: rooms.size, serverTimeMs: Date.now() });
  });

  wss.on('connection', (ws) => {
    socketMeta.set(ws, { roomCode: null, uid: null });
    sendJson(ws, { type: 'connected', serverTimeMs: Date.now() });

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      const meta = socketMeta.get(ws);
      if (!meta) return;

      const type = String(msg.type ?? '');
      const now = Date.now();

      if (type === 'ping') {
        sendJson(ws, { type: 'pong', serverTimeMs: now });
        return;
      }

      if (type === 'room:create') {
        const roomCode = makeRoomCode();
        const uid = crypto.randomUUID();
        const team = validTeam(msg.team);
        const durationMin = validDuration(msg.durationMin, 3);
        const maxAmmo = validAmmo(msg.maxAmmo, 20);
        const reloadSec = validReload(msg.reloadSec, 2);
        const playerNumber = team === 'red' ? 1 : 5;

        const room: Room = {
          roomCode,
          hostUid: uid,
          phase: 'lobby',
          redScore: 0,
          blueScore: 0,
          durationMin,
          maxAmmo,
          reloadSec,
          startingHp: STARTING_HP,
          respawnSec: RESPAWN_SECONDS,
          winner: 'none',
          countdownEndsAtMs: 0,
          matchEndsAtMs: 0,
          players: new Map(),
          events: [],
          lastActivityAtMs: now,
        };

        const player: ServerPlayer = {
          uid,
          roomCode,
          playerNumber,
          name: cleanName(msg.name || `Player ${playerNumber}`),
          team,
          slotIndex: 0,
          ready: true,
          hp: STARTING_HP,
          maxHp: STARTING_HP,
          ammo: maxAmmo,
          alive: true,
          respawnAtMs: 0,
          shieldUntilMs: 0,
          powerCharges: 0,
          kills: 0,
          deaths: 0,
          damageDealt: 0,
          shotsFired: 0,
          shotsHit: 0,
          beaconActive: false,
          lastHitAtMs: 0,
          lastHitDamage: 0,
          lastHitBy: '',
          lastShotAtMs: 0,
          connected: true,
          lastSeenAtMs: now,
          socket: ws,
        };

        room.players.set(uid, player);
        rooms.set(roomCode, room);
        meta.roomCode = roomCode;
        meta.uid = uid;

        sendJson(ws, { type: 'room:joined', uid, ...buildSnapshot(room) });
        return;
      }

      if (type === 'room:join') {
        const roomCode = cleanRoomCode(msg.roomCode);
        const room = rooms.get(roomCode);
        if (!room) {
          sendJson(ws, {
            type: 'error',
            message: `Room ${roomCode || 'code'} was not found. Double-check the 4-letter code or create a new room.`,
          });
          return;
        }

        // Reconnect prior session seamlessly
        const reconnectUid = typeof msg.reconnectUid === 'string' ? msg.reconnectUid : null;
        if (reconnectUid && room.players.has(reconnectUid)) {
          const existing = room.players.get(reconnectUid)!;
          existing.socket = ws;
          existing.connected = true;
          existing.lastSeenAtMs = now;
          meta.roomCode = roomCode;
          meta.uid = existing.uid;
          room.lastActivityAtMs = now;
          ensureHost(room);
          sendJson(ws, { type: 'room:joined', uid: existing.uid, ...buildSnapshot(room) });
          broadcastRoom(room);
          return;
        }

        if (room.players.size >= MAX_PLAYERS) {
          sendJson(ws, { type: 'error', message: 'This 4v4 room is full (8/8 players).' });
          return;
        }

        const assigned = assignTeamAndSlot(room, validTeam(msg.team));
        if (!assigned) {
          sendJson(ws, { type: 'error', message: 'This 4v4 room is full (8/8 players).' });
          return;
        }

        const uid = crypto.randomUUID();
        const player: ServerPlayer = {
          uid,
          roomCode,
          playerNumber: assigned.playerNumber,
          name: cleanName(msg.name || `Player ${assigned.playerNumber}`),
          team: assigned.team,
          slotIndex: assigned.slotIndex,
          ready: true,
          hp: STARTING_HP,
          maxHp: STARTING_HP,
          ammo: room.maxAmmo,
          alive: true,
          respawnAtMs: 0,
          shieldUntilMs: room.phase === 'active' ? now + SPAWN_SHIELD_MS : 0,
          powerCharges: 0,
          kills: 0,
          deaths: 0,
          damageDealt: 0,
          shotsFired: 0,
          shotsHit: 0,
          beaconActive: false,
          lastHitAtMs: 0,
          lastHitDamage: 0,
          lastHitBy: '',
          lastShotAtMs: 0,
          connected: true,
          lastSeenAtMs: now,
          socket: ws,
        };

        room.players.set(uid, player);
        room.lastActivityAtMs = now;
        meta.roomCode = roomCode;
        meta.uid = uid;

        sendJson(ws, { type: 'room:joined', uid, ...buildSnapshot(room) });
        broadcastRoom(room);
        return;
      }

      if (!meta.roomCode || !meta.uid) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;
      const player = room.players.get(meta.uid);
      if (!player) return;

      player.lastSeenAtMs = now;
      room.lastActivityAtMs = now;

      if (type === 'player:ready') {
        player.ready = Boolean(msg.ready);
        broadcastRoom(room);
        return;
      }

      if (type === 'player:team') {
        if (room.phase !== 'lobby') return;
        const targetTeam = validTeam(msg.team);
        const hasRequestedSlot =
          typeof msg.slotIndex === 'number' &&
          Number.isInteger(msg.slotIndex) &&
          msg.slotIndex >= 0 &&
          msg.slotIndex < MAX_TEAM_SIZE;

        if (hasRequestedSlot) {
          const requestedSlot = msg.slotIndex as number;
          if (targetTeam === player.team && requestedSlot === player.slotIndex) return;
          const occupied = Array.from(room.players.values()).some(
            (p) => p.uid !== player.uid && p.team === targetTeam && p.slotIndex === requestedSlot
          );
          if (occupied) {
            sendJson(ws, {
              type: 'error',
              message: 'That slot is already taken.',
            });
            return;
          }
          player.team = targetTeam;
          player.slotIndex = requestedSlot;
          player.playerNumber = targetTeam === 'red' ? requestedSlot + 1 : requestedSlot + 5;
          broadcastRoom(room);
          return;
        }

        if (targetTeam === player.team) return;
        const slot = findOpenSlot(room, targetTeam, player.uid);
        if (slot === null) {
          sendJson(ws, {
            type: 'error',
            message: `${targetTeam === 'red' ? 'Red' : 'Blue'} Team already has 4 players.`,
          });
          return;
        }
        player.team = targetTeam;
        player.slotIndex = slot;
        player.playerNumber = targetTeam === 'red' ? slot + 1 : slot + 5;
        broadcastRoom(room);
        return;
      }

      if (type === 'player:beacon') {
        player.beaconActive = Boolean(msg.beaconActive);
        broadcastRoom(room);
        return;
      }

      if (type === 'room:settings') {
        if (room.hostUid !== player.uid || room.phase !== 'lobby') return;
        room.durationMin = validDuration(msg.durationMin, room.durationMin);
        room.maxAmmo = validAmmo(msg.maxAmmo, room.maxAmmo);
        room.reloadSec = validReload(msg.reloadSec, room.reloadSec);
        for (const p of room.players.values()) {
          p.ammo = room.maxAmmo;
        }
        broadcastRoom(room);
        return;
      }

      if (type === 'host:transfer') {
        if (room.hostUid !== player.uid) return;
        const nextUid = String(msg.newHostUid ?? '');
        if (!room.players.has(nextUid)) return;
        room.hostUid = nextUid;
        broadcastRoom(room);
        return;
      }

      if (type === 'match:start') {
        if (room.hostUid !== player.uid) {
          sendJson(ws, { type: 'error', message: 'Only the host can start the match.' });
          return;
        }
        if (room.players.size < MIN_PLAYERS_TO_START) {
          sendJson(ws, { type: 'error', message: 'Need at least 2 players to start.' });
          return;
        }
        const everyoneReady = Array.from(room.players.values()).every((p) => p.ready);
        if (!everyoneReady) {
          sendJson(ws, { type: 'error', message: 'Every player must mark Ready first.' });
          return;
        }
        room.phase = 'countdown';
        room.redScore = 0;
        room.blueScore = 0;
        room.winner = 'none';
        room.events = [];
        room.countdownEndsAtMs = now + COUNTDOWN_MS;
        room.matchEndsAtMs = now + COUNTDOWN_MS + room.durationMin * 60_000;
        for (const p of room.players.values()) {
          p.hp = STARTING_HP;
          p.ammo = room.maxAmmo;
          p.alive = true;
          p.respawnAtMs = 0;
          p.shieldUntilMs = now + COUNTDOWN_MS + SPAWN_SHIELD_MS;
          p.powerCharges = 0;
          p.kills = 0;
          p.deaths = 0;
          p.damageDealt = 0;
          p.shotsFired = 0;
          p.shotsHit = 0;
          p.lastHitAtMs = 0;
          p.lastHitDamage = 0;
          p.lastHitBy = '';
        }
        broadcastRoom(room);
        return;
      }

      if (type === 'match:reset') {
        if (room.hostUid !== player.uid) return;
        room.phase = 'lobby';
        room.redScore = 0;
        room.blueScore = 0;
        room.winner = 'none';
        room.countdownEndsAtMs = 0;
        room.matchEndsAtMs = 0;
        room.events = [];
        for (const p of room.players.values()) {
          p.hp = STARTING_HP;
          p.ammo = room.maxAmmo;
          p.alive = true;
          p.respawnAtMs = 0;
          p.shieldUntilMs = 0;
          p.powerCharges = 0;
          p.kills = 0;
          p.deaths = 0;
          p.damageDealt = 0;
          p.shotsFired = 0;
          p.shotsHit = 0;
          p.ready = true;
        }
        broadcastRoom(room);
        return;
      }

      if (type === 'player:reload') {
        if (room.phase !== 'active' || !player.alive) return;
        player.ammo = room.maxAmmo;
        broadcastRoom(room);
        return;
      }

      if (type === 'player:power') {
        if (room.phase !== 'active' || !player.alive || player.powerCharges <= 0) return;
        const power: PowerUpType = msg.power === 'shield' ? 'shield' : 'heal';
        player.powerCharges -= 1;
        if (power === 'heal') {
          player.hp = Math.min(STARTING_HP, player.hp + POWER_HEAL_AMOUNT);
        } else {
          player.shieldUntilMs = now + POWER_SHIELD_MS;
        }
        room.events.unshift({
          id: crypto.randomUUID(),
          eventType: power === 'heal' ? 'power_heal' : 'power_shield',
          actorUid: player.uid,
          actorName: player.name,
          actorTeam: player.team,
          targetUid: player.uid,
          targetName: player.name,
          targetTeam: player.team,
          damage: power === 'heal' ? POWER_HEAL_AMOUNT : 0,
          createdAtMs: now,
        });
        room.events = room.events.slice(0, 10);
        broadcastRoom(room);
        return;
      }

      if (type === 'shot:fire') {
        if (room.phase !== 'active' || !player.alive) return;
        if (now - player.lastShotAtMs < SHOT_COOLDOWN_MS - 40) return;
        player.lastShotAtMs = now;
        player.ammo = Math.max(0, player.ammo - 1);
        player.shotsFired += 1;

        const targetUid = typeof msg.targetUid === 'string' && msg.targetUid ? msg.targetUid : null;
        if (!targetUid) {
          broadcastRoom(room);
          return;
        }

        const victim = room.players.get(targetUid);
        if (!victim || victim.team === player.team || !victim.alive) {
          broadcastRoom(room);
          return;
        }

        if (victim.shieldUntilMs > now) {
          sendJson(ws, {
            type: 'shot:feedback',
            hit: false,
            eliminated: false,
            damage: 0,
            victimName: victim.name,
            shielded: true,
          });
          broadcastRoom(room);
          return;
        }

        const nextHp = Math.max(0, victim.hp - SHOT_DAMAGE);
        const killed = nextHp === 0;
        victim.hp = nextHp;
        victim.lastHitAtMs = now;
        victim.lastHitDamage = SHOT_DAMAGE;
        victim.lastHitBy = player.name;

        player.shotsHit += 1;
        player.damageDealt += SHOT_DAMAGE;

        if (killed) {
          victim.alive = false;
          victim.deaths += 1;
          victim.respawnAtMs = now + RESPAWN_MS;
          player.kills += 1;
          if (player.kills % KILLS_PER_POWER === 0) {
            player.powerCharges += 1;
          }
          if (player.team === 'red') room.redScore += 1;
          else room.blueScore += 1;
        }

        room.events.unshift({
          id: crypto.randomUUID(),
          eventType: killed ? 'ko' : 'hit',
          actorUid: player.uid,
          actorName: player.name,
          actorTeam: player.team,
          targetUid: victim.uid,
          targetName: victim.name,
          targetTeam: victim.team,
          damage: SHOT_DAMAGE,
          createdAtMs: now,
        });
        room.events = room.events.slice(0, 10);

        sendJson(ws, {
          type: 'shot:feedback',
          hit: true,
          eliminated: killed,
          damage: SHOT_DAMAGE,
          victimName: victim.name,
        });

        // Push instant damage alert directly to the hit phone!
        sendJson(victim.socket, {
          type: 'player:hit',
          shooterName: player.name,
          damage: SHOT_DAMAGE,
          remainingHp: victim.hp,
          eliminated: killed,
          shielded: false,
        });

        broadcastRoom(room);
        return;
      }

      if (type === 'room:leave') {
        room.players.delete(player.uid);
        meta.roomCode = null;
        meta.uid = null;
        if (room.players.size === 0) {
          rooms.delete(room.roomCode);
        } else {
          ensureHost(room);
          broadcastRoom(room);
        }
      }
    });

    ws.on('close', () => {
      const meta = socketMeta.get(ws);
      if (!meta || !meta.roomCode || !meta.uid) return;
      const room = rooms.get(meta.roomCode);
      if (!room) return;
      const player = room.players.get(meta.uid);
      if (!player) return;
      if (player.socket === ws) {
        player.connected = false;
        player.socket = null;
        player.lastSeenAtMs = Date.now();
        ensureHost(room);
        broadcastRoom(room);
      }
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.use((_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  const port = Number(process.env.PORT) || 3000;
  server.listen(port, '0.0.0.0', () => {
    console.log(`Lightair Space Tag server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
