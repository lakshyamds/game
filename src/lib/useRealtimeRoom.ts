import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CombatEvent,
  MatchSettings,
  PowerUpType,
  RoomDoc,
  RoomPlayer,
  TeamId,
} from '../types/game';

export interface IncomingHitNotice {
  id: number;
  shooterName: string;
  damage: number;
  remainingHp: number;
  eliminated: boolean;
  shielded: boolean;
}

export interface ShotFeedback {
  id: number;
  hit: boolean;
  eliminated: boolean;
  damage: number;
  victimName: string | null;
  shielded?: boolean;
}

interface SessionData {
  roomCode: string;
  uid: string;
  name: string;
  team: TeamId;
}

const SESSION_KEY = 'lightair_ws_session';

export function useRealtimeRoom(callbacks: {
  onIncomingHit?: (notice: IncomingHitNotice) => void;
  onShotFeedback?: (fb: ShotFeedback) => void;
}) {
  const [connected, setConnected] = useState(false);
  const [myUid, setMyUid] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomDoc | null>(null);
  const [players, setPlayers] = useState<RoomPlayer[]>([]);
  const [events, setEvents] = useState<CombatEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const seqRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const activeRef = useRef(true);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const saveSession = useCallback((session: SessionData | null) => {
    try {
      if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // Ignore storage error
    }
  }, []);

  const loadSession = useCallback((): SessionData | null => {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      return raw ? (JSON.parse(raw) as SessionData) : null;
    } catch {
      return null;
    }
  }, []);

  const send = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }, []);

  const connect = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      setError(null);
      const saved = loadSession();
      if (saved) {
        ws.send(
          JSON.stringify({
            type: 'room:join',
            roomCode: saved.roomCode,
            name: saved.name,
            team: saved.team,
            reconnectUid: saved.uid,
          })
        );
      }
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 15_000);
    };

    ws.onmessage = (evt) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type ?? '');

      if (type === 'error') {
        setBusy(false);
        setError(String(msg.message ?? 'Something went wrong.'));
        return;
      }

      if (type === 'room:joined') {
        const uid = String(msg.uid ?? '');
        const nextRoom = msg.room as RoomDoc;
        const nextPlayers = (msg.players as RoomPlayer[]) ?? [];
        const nextEvents = (msg.events as CombatEvent[]) ?? [];
        setMyUid(uid);
        setRoom(nextRoom);
        setPlayers(nextPlayers);
        setEvents(nextEvents);
        setBusy(false);
        setError(null);
        const me = nextPlayers.find((p) => p.uid === uid);
        if (me) {
          saveSession({
            roomCode: nextRoom.roomCode,
            uid: me.uid,
            name: me.name,
            team: me.team,
          });
        }
        return;
      }

      if (type === 'room:state') {
        setRoom(msg.room as RoomDoc);
        setPlayers((msg.players as RoomPlayer[]) ?? []);
        setEvents((msg.events as CombatEvent[]) ?? []);
        return;
      }

      if (type === 'player:hit') {
        seqRef.current += 1;
        callbacksRef.current.onIncomingHit?.({
          id: seqRef.current,
          shooterName: String(msg.shooterName ?? 'Opponent'),
          damage: Number(msg.damage ?? 50),
          remainingHp: Number(msg.remainingHp ?? 0),
          eliminated: Boolean(msg.eliminated),
          shielded: Boolean(msg.shielded),
        });
        return;
      }

      if (type === 'shot:feedback') {
        seqRef.current += 1;
        callbacksRef.current.onShotFeedback?.({
          id: seqRef.current,
          hit: Boolean(msg.hit),
          eliminated: Boolean(msg.eliminated),
          damage: Number(msg.damage ?? 0),
          victimName: msg.victimName ? String(msg.victimName) : null,
          shielded: Boolean(msg.shielded),
        });
      }
    };

    ws.onclose = () => {
      setConnected(false);
      if (pingTimerRef.current) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      wsRef.current = null;
      if (activeRef.current) {
        reconnectTimerRef.current = window.setTimeout(connect, 1500);
      }
    };
  }, [loadSession, saveSession]);

  useEffect(() => {
    activeRef.current = true;
    connect();
    return () => {
      activeRef.current = false;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      wsRef.current?.close();
    };
  }, [connect]);

  const createRoom = useCallback(
    (name: string, team: TeamId, settings: MatchSettings) => {
      setError(null);
      setBusy(true);
      const sent = send({
        type: 'room:create',
        name,
        team,
        durationMin: settings.durationMin,
        maxAmmo: settings.maxAmmo,
        reloadSec: settings.reloadSec,
      });
      if (!sent) {
        setBusy(false);
        setError('Connecting to server, try again in a second.');
      }
    },
    [send]
  );

  const joinRoom = useCallback(
    (roomCode: string, name: string, team: TeamId) => {
      setError(null);
      setBusy(true);
      const sent = send({
        type: 'room:join',
        roomCode: roomCode.trim().toUpperCase(),
        name,
        team,
      });
      if (!sent) {
        setBusy(false);
        setError('Connecting to server, try again in a second.');
      }
    },
    [send]
  );

  const toggleReady = useCallback((ready: boolean) => send({ type: 'player:ready', ready }), [send]);
  const switchTeam = useCallback(
    (team: TeamId, slotIndex?: number) =>
      send({
        type: 'player:team',
        team,
        ...(typeof slotIndex === 'number' ? { slotIndex } : {}),
      }),
    [send]
  );
  const updateSettings = useCallback((patch: Partial<MatchSettings>) => send({ type: 'room:settings', ...patch }), [send]);
  const transferHost = useCallback((newHostUid: string) => send({ type: 'host:transfer', newHostUid }), [send]);
  const startMatch = useCallback(() => send({ type: 'match:start' }), [send]);
  const finishReload = useCallback(() => send({ type: 'player:reload' }), [send]);
  const setBeaconActive = useCallback((beaconActive: boolean) => send({ type: 'player:beacon', beaconActive }), [send]);
  const activatePowerUp = useCallback((power: PowerUpType) => send({ type: 'player:power', power }), [send]);
  const fireAtTarget = useCallback(
    (victim: RoomPlayer | null, _newAmmo: number) => send({ type: 'shot:fire', targetUid: victim?.uid ?? null }),
    [send]
  );
  const resetToLobby = useCallback(() => send({ type: 'match:reset' }), [send]);

  const leaveRoom = useCallback(() => {
    send({ type: 'room:leave' });
    saveSession(null);
    setRoom(null);
    setPlayers([]);
    setEvents([]);
    setMyUid(null);
    setError(null);
  }, [send, saveSession]);

  const clearError = useCallback(() => setError(null), []);

  return {
    connected,
    myUid,
    room,
    players,
    events,
    busy,
    error,
    createRoom,
    joinRoom,
    toggleReady,
    switchTeam,
    updateSettings,
    transferHost,
    startMatch,
    finishReload,
    setBeaconActive,
    activatePowerUp,
    fireAtTarget,
    resetToLobby,
    leaveRoom,
    clearError,
  };
}
