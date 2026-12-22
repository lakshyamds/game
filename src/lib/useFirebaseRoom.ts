import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
  increment,
  arrayUnion,
  arrayRemove,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  signInWithGoogle,
  signOutUser,
  testFirestoreConnection,
} from './firebase';
import {
  KILLS_PER_POWER,
  MAX_PLAYERS,
  MAX_TEAM_SIZE,
  MIN_PLAYERS_TO_START,
  POWER_HEAL_AMOUNT,
  POWER_SHIELD_MS,
  RESPAWN_SECONDS,
  SHOT_DAMAGE,
  STARTING_HP,
  type AmmoOption,
  type CombatEvent,
  type DurationOption,
  type MatchSettings,
  type PowerUpType,
  type ReloadOption,
  type RoomDoc,
  type RoomPlayer,
  type TeamId,
} from '../types/game';

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeRoomCode(): string {
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  }
  return out;
}

function cleanName(raw: string): string {
  return raw.replace(/[<>&"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 18) || 'Pilot';
}

function makeEventId(): string {
  return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function pickSlotAndNumber(
  existing: RoomPlayer[],
  preferredTeam: TeamId
): { team: TeamId; slotIndex: number; playerNumber: number } | null {
  const redTaken = new Set(existing.filter((p) => p.team === 'red').map((p) => p.slotIndex));
  const blueTaken = new Set(existing.filter((p) => p.team === 'blue').map((p) => p.slotIndex));

  const tryTeam = (team: TeamId): { team: TeamId; slotIndex: number; playerNumber: number } | null => {
    const taken = team === 'red' ? redTaken : blueTaken;
    for (let i = 0; i < MAX_TEAM_SIZE; i++) {
      if (!taken.has(i)) {
        return { team, slotIndex: i, playerNumber: team === 'red' ? i + 1 : i + 5 };
      }
    }
    return null;
  };

  return tryTeam(preferredTeam) ?? tryTeam(preferredTeam === 'red' ? 'blue' : 'red');
}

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

const SESSION_ROOM_KEY = 'lightair_active_room';

export function useFirebaseRoom(callbacks: {
  onIncomingHit?: (notice: IncomingHitNotice) => void;
  onShotFeedback?: (fb: ShotFeedback) => void;
}) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [roomCode, setRoomCode] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(SESSION_ROOM_KEY);
    } catch {
      return null;
    }
  });
  const [room, setRoom] = useState<RoomDoc | null>(null);
  const [players, setPlayers] = useState<RoomPlayer[]>([]);
  const [events, setEvents] = useState<CombatEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lastHitSeenMsRef = useRef<number>(0);
  const eventSeqRef = useRef(0);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const persistRoomCode = useCallback((code: string | null) => {
    setRoomCode(code);
    try {
      if (code) sessionStorage.setItem(SESSION_ROOM_KEY, code);
      else sessionStorage.removeItem(SESSION_ROOM_KEY);
    } catch {
      // Ignore storage failures
    }
  }, []);

  // Auth listener + startup Firestore connection test
  useEffect(() => {
    void testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Live room document subscription
  useEffect(() => {
    if (!authReady || !user || !roomCode) {
      setRoom(null);
      setPlayers([]);
      setEvents([]);
      return;
    }

    const roomPath = `rooms/${roomCode}`;
    const roomRef = doc(db, 'rooms', roomCode);
    const unsubRoom = onSnapshot(
      roomRef,
      (snap) => {
        if (!snap.exists()) {
          setRoom(null);
          persistRoomCode(null);
          return;
        }
        const d = snap.data() as Record<string, unknown>;
        setRoom({
          roomCode: String(d.roomCode ?? roomCode),
          hostUid: String(d.hostUid ?? ''),
          phase: (d.phase as RoomDoc['phase']) ?? 'lobby',
          redScore: Number(d.redScore ?? 0),
          blueScore: Number(d.blueScore ?? 0),
          durationMin: (Number(d.durationMin ?? 3) as DurationOption),
          maxAmmo: (Number(d.maxAmmo ?? 20) as AmmoOption),
          reloadSec: (Number(d.reloadSec ?? 2) as ReloadOption),
          startingHp: Number(d.startingHp ?? STARTING_HP),
          respawnSec: Number(d.respawnSec ?? RESPAWN_SECONDS),
          winner: (d.winner as RoomDoc['winner']) ?? 'none',
          countdownEndsAtMs: Number(d.countdownEndsAtMs ?? 0),
          matchEndsAtMs: Number(d.matchEndsAtMs ?? 0),
          playerCount: Number(d.playerCount ?? 0),
          memberUids: Array.isArray(d.memberUids) ? (d.memberUids as string[]) : [],
        });
      },
      (err) => {
        if (String(err.message || '').toLowerCase().includes('permission')) {
          setError('You are no longer a member of this room.');
          persistRoomCode(null);
          return;
        }
        handleFirestoreError(err, OperationType.GET, roomPath);
      }
    );

    const playersPath = `rooms/${roomCode}/players`;
    const playersQuery = query(collection(db, 'rooms', roomCode, 'players'), limit(MAX_PLAYERS));
    const unsubPlayers = onSnapshot(
      playersQuery,
      (snap) => {
        const list: RoomPlayer[] = snap.docs
          .map((d) => {
            const p = d.data() as Record<string, unknown>;
            return {
              uid: String(p.uid ?? d.id),
              roomCode: String(p.roomCode ?? roomCode),
              playerNumber: Number(p.playerNumber ?? 1),
              name: String(p.name ?? 'Pilot'),
              team: (p.team === 'blue' ? 'blue' : 'red') as TeamId,
              slotIndex: Number(p.slotIndex ?? 0),
              ready: Boolean(p.ready),
              hp: Number(p.hp ?? STARTING_HP),
              maxHp: Number(p.maxHp ?? STARTING_HP),
              ammo: Number(p.ammo ?? 20),
              alive: Boolean(p.alive ?? true),
              respawnAtMs: Number(p.respawnAtMs ?? 0),
              shieldUntilMs: Number(p.shieldUntilMs ?? 0),
              powerCharges: Number(p.powerCharges ?? 0),
              kills: Number(p.kills ?? 0),
              deaths: Number(p.deaths ?? 0),
              damageDealt: Number(p.damageDealt ?? 0),
              shotsFired: Number(p.shotsFired ?? 0),
              shotsHit: Number(p.shotsHit ?? 0),
              beaconActive: Boolean(p.beaconActive),
              lastHitAtMs: Number(p.lastHitAtMs ?? 0),
              lastHitDamage: Number(p.lastHitDamage ?? 0),
              lastHitBy: String(p.lastHitBy ?? ''),
            };
          })
          .sort((a, b) => a.playerNumber - b.playerNumber);

        setPlayers(list);

        // Detect live incoming hit on THIS phone
        const myDoc = list.find((p) => p.uid === user.uid);
        if (myDoc && myDoc.lastHitAtMs > lastHitSeenMsRef.current && myDoc.lastHitDamage > 0) {
          const wasInitial = lastHitSeenMsRef.current === 0;
          lastHitSeenMsRef.current = myDoc.lastHitAtMs;
          if (!wasInitial) {
            eventSeqRef.current += 1;
            callbacksRef.current.onIncomingHit?.({
              id: eventSeqRef.current,
              shooterName: myDoc.lastHitBy || 'Opponent',
              damage: myDoc.lastHitDamage,
              remainingHp: myDoc.hp,
              eliminated: !myDoc.alive,
              shielded: false,
            });
          }
        }
      },
      (err) => {
        if (String(err.message || '').toLowerCase().includes('permission')) return;
        handleFirestoreError(err, OperationType.LIST, playersPath);
      }
    );

    const eventsPath = `rooms/${roomCode}/events`;
    const eventsQuery = query(
      collection(db, 'rooms', roomCode, 'events'),
      orderBy('createdAt', 'desc'),
      limit(10)
    );
    const unsubEvents = onSnapshot(
      eventsQuery,
      (snap) => {
        const list: CombatEvent[] = snap.docs.map((d) => {
          const e = d.data() as Record<string, unknown>;
          const ts = e.createdAt as { toMillis?: () => number } | undefined;
          return {
            id: d.id,
            eventType: (e.eventType as CombatEvent['eventType']) ?? 'hit',
            actorUid: String(e.actorUid ?? ''),
            actorName: String(e.actorName ?? ''),
            actorTeam: (e.actorTeam === 'blue' ? 'blue' : 'red') as TeamId,
            targetUid: String(e.targetUid ?? ''),
            targetName: String(e.targetName ?? ''),
            targetTeam: (e.targetTeam === 'blue' ? 'blue' : 'red') as TeamId,
            damage: Number(e.damage ?? 0),
            createdAtMs: ts?.toMillis ? ts.toMillis() : Date.now(),
          };
        });
        setEvents(list);
      },
      (err) => {
        if (String(err.message || '').toLowerCase().includes('permission')) return;
        handleFirestoreError(err, OperationType.LIST, eventsPath);
      }
    );

    return () => {
      unsubRoom();
      unsubPlayers();
      unsubEvents();
    };
  }, [authReady, user, roomCode, persistRoomCode]);

  const signIn = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in was cancelled.');
    } finally {
      setBusy(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    persistRoomCode(null);
    await signOutUser();
  }, [persistRoomCode]);

  const createRoom = useCallback(
    async (name: string, preferredTeam: TeamId, settings: MatchSettings) => {
      if (!user) {
        setError('Please sign in with Google to create a multiplayer room.');
        return;
      }
      setError(null);
      setBusy(true);
      try {
        const code = makeRoomCode();
        const playerNumber = preferredTeam === 'red' ? 1 : 5;
        const batch = writeBatch(db);
        const roomRef = doc(db, 'rooms', code);
        const playerRef = doc(db, 'rooms', code, 'players', user.uid);

        batch.set(roomRef, {
          roomCode: code,
          hostUid: user.uid,
          phase: 'lobby',
          redScore: 0,
          blueScore: 0,
          durationMin: settings.durationMin,
          maxAmmo: settings.maxAmmo,
          reloadSec: settings.reloadSec,
          startingHp: STARTING_HP,
          respawnSec: RESPAWN_SECONDS,
          winner: 'none',
          countdownEndsAtMs: 0,
          matchEndsAtMs: 0,
          playerCount: 1,
          memberUids: [user.uid],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        batch.set(playerRef, {
          uid: user.uid,
          roomCode: code,
          playerNumber,
          name: cleanName(name || user.displayName || 'Player 1'),
          team: preferredTeam,
          slotIndex: 0,
          ready: true,
          hp: STARTING_HP,
          maxHp: STARTING_HP,
          ammo: settings.maxAmmo,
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
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        await batch.commit();
        lastHitSeenMsRef.current = 0;
        persistRoomCode(code);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not create room.');
        handleFirestoreError(err, OperationType.WRITE, 'rooms');
      } finally {
        setBusy(false);
      }
    },
    [user, persistRoomCode]
  );

  const joinRoom = useCallback(
    async (rawCode: string, name: string, preferredTeam: TeamId) => {
      if (!user) {
        setError('Please sign in with Google to join a room.');
        return;
      }
      const code = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (code.length < 4) {
        setError('Enter a valid 4-character room code.');
        return;
      }
      setError(null);
      setBusy(true);
      try {
        const roomRef = doc(db, 'rooms', code);
        const roomSnap = await getDoc(roomRef);
        if (!roomSnap.exists()) {
          setError(`Room ${code} was not found.`);
          return;
        }
        const roomData = roomSnap.data() as Record<string, unknown>;
        const memberUids = Array.isArray(roomData.memberUids) ? (roomData.memberUids as string[]) : [];

        // If already a member, just reconnect to the room!
        if (memberUids.includes(user.uid)) {
          lastHitSeenMsRef.current = 0;
          persistRoomCode(code);
          return;
        }

        if (memberUids.length >= MAX_PLAYERS) {
          setError('This 4v4 room is full (8/8 players).');
          return;
        }

        // First join the parent room doc so rules allow reading players subcollection
        await updateDoc(roomRef, {
          memberUids: arrayUnion(user.uid),
          playerCount: memberUids.length + 1,
          updatedAt: serverTimestamp(),
        });

        // Now fetch current players to pick an open team slot and Player 1–8 ID
        const pSnap = await getDocs(query(collection(db, 'rooms', code, 'players'), limit(MAX_PLAYERS)));
        const existingPlayers: RoomPlayer[] = pSnap.docs.map((d) => {
          const p = d.data() as Record<string, unknown>;
          return {
            uid: String(p.uid ?? d.id),
            roomCode: code,
            playerNumber: Number(p.playerNumber ?? 1),
            name: String(p.name ?? 'Pilot'),
            team: (p.team === 'blue' ? 'blue' : 'red') as TeamId,
            slotIndex: Number(p.slotIndex ?? 0),
            ready: Boolean(p.ready),
            hp: Number(p.hp ?? STARTING_HP),
            maxHp: STARTING_HP,
            ammo: Number(p.ammo ?? roomData.maxAmmo ?? 20),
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
          };
        });

        const assigned = pickSlotAndNumber(existingPlayers, preferredTeam);
        if (!assigned) {
          setError('This 4v4 room is full (8/8 players).');
          return;
        }

        const maxAmmo = Number(roomData.maxAmmo ?? 20);
        const playerRef = doc(db, 'rooms', code, 'players', user.uid);
        const batch = writeBatch(db);
        batch.set(playerRef, {
          uid: user.uid,
          roomCode: code,
          playerNumber: assigned.playerNumber,
          name: cleanName(name || user.displayName || `Player ${assigned.playerNumber}`),
          team: assigned.team,
          slotIndex: assigned.slotIndex,
          ready: false,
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
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();

        lastHitSeenMsRef.current = 0;
        persistRoomCode(code);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not join room.');
        handleFirestoreError(err, OperationType.WRITE, `rooms/${code}`);
      } finally {
        setBusy(false);
      }
    },
    [user, persistRoomCode]
  );

  const toggleReady = useCallback(
    async (ready: boolean) => {
      if (!user || !roomCode) return;
      try {
        await updateDoc(doc(db, 'rooms', roomCode, 'players', user.uid), {
          ready,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `rooms/${roomCode}/players/${user.uid}`);
      }
    },
    [user, roomCode]
  );

  const switchTeam = useCallback(
    async (targetTeam: TeamId) => {
      if (!user || !roomCode) return;
      const taken = new Set(
        players.filter((p) => p.team === targetTeam && p.uid !== user.uid).map((p) => p.slotIndex)
      );
      let openSlot = -1;
      for (let i = 0; i < MAX_TEAM_SIZE; i++) {
        if (!taken.has(i)) {
          openSlot = i;
          break;
        }
      }
      if (openSlot === -1) {
        setError(`${targetTeam === 'red' ? 'Red' : 'Blue'} Team already has 4 players.`);
        return;
      }
      const playerNumber = targetTeam === 'red' ? openSlot + 1 : openSlot + 5;
      try {
        await updateDoc(doc(db, 'rooms', roomCode, 'players', user.uid), {
          team: targetTeam,
          slotIndex: openSlot,
          playerNumber,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `rooms/${roomCode}/players/${user.uid}`);
      }
    },
    [user, roomCode, players]
  );

  const updateSettings = useCallback(
    async (patch: Partial<MatchSettings>) => {
      if (!user || !roomCode || !room || room.hostUid !== user.uid) return;
      try {
        await updateDoc(doc(db, 'rooms', roomCode), {
          ...patch,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `rooms/${roomCode}`);
      }
    },
    [user, roomCode, room]
  );

  const transferHost = useCallback(
    async (newHostUid: string) => {
      if (!user || !roomCode || !room || room.hostUid !== user.uid) return;
      if (!room.memberUids.includes(newHostUid)) return;
      try {
        await updateDoc(doc(db, 'rooms', roomCode), {
          hostUid: newHostUid,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `rooms/${roomCode}`);
      }
    },
    [user, roomCode, room]
  );

  const startMatch = useCallback(async () => {
    if (!user || !roomCode || !room || room.hostUid !== user.uid) return;
    if (players.length < MIN_PLAYERS_TO_START) {
      setError('Need at least 2 players to start.');
      return;
    }
    const allReady = players.every((p) => p.ready);
    if (!allReady) {
      setError('Every player must mark themselves Ready before starting.');
      return;
    }
    setError(null);
    const now = Date.now();
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'rooms', roomCode), {
        phase: 'countdown',
        redScore: 0,
        blueScore: 0,
        winner: 'none',
        countdownEndsAtMs: now + 3200,
        matchEndsAtMs: now + 3200 + room.durationMin * 60_000,
        updatedAt: serverTimestamp(),
      });
      for (const p of players) {
        batch.update(doc(db, 'rooms', roomCode, 'players', p.uid), {
          hp: STARTING_HP,
          ammo: room.maxAmmo,
          alive: true,
          respawnAtMs: 0,
          shieldUntilMs: now + 5000,
          powerCharges: 0,
          kills: 0,
          deaths: 0,
          damageDealt: 0,
          shotsFired: 0,
          shotsHit: 0,
          lastHitAtMs: 0,
          lastHitDamage: 0,
          lastHitBy: '',
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `rooms/${roomCode}`);
    }
  }, [user, roomCode, room, players]);

  const promotePhaseIfNeeded = useCallback(async () => {
    if (!user || !roomCode || !room) return;
    const now = Date.now();
    try {
      if (room.phase === 'countdown' && now >= room.countdownEndsAtMs) {
        await updateDoc(doc(db, 'rooms', roomCode), {
          phase: 'active',
          updatedAt: serverTimestamp(),
        });
      } else if (room.phase === 'active' && room.matchEndsAtMs > 0 && now >= room.matchEndsAtMs) {
        const winner =
          room.redScore > room.blueScore ? 'red' : room.blueScore > room.redScore ? 'blue' : 'draw';
        await updateDoc(doc(db, 'rooms', roomCode), {
          phase: 'ended',
          winner,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Harmless race when multiple clients cross the clock boundary simultaneously
    }
  }, [user, roomCode, room]);

  const respawnSelf = useCallback(async () => {
    if (!user || !roomCode || !room) return;
    try {
      await updateDoc(doc(db, 'rooms', roomCode, 'players', user.uid), {
        alive: true,
        hp: STARTING_HP,
        ammo: room.maxAmmo,
        respawnAtMs: 0,
        shieldUntilMs: Date.now() + 2500,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `rooms/${roomCode}/players/${user.uid}`);
    }
  }, [user, roomCode, room]);

  const finishReload = useCallback(async () => {
    if (!user || !roomCode || !room) return;
    try {
      await updateDoc(doc(db, 'rooms', roomCode, 'players', user.uid), {
        ammo: room.maxAmmo,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `rooms/${roomCode}/players/${user.uid}`);
    }
  }, [user, roomCode, room]);

  const setBeaconActive = useCallback(
    async (beaconActive: boolean) => {
      if (!user || !roomCode) return;
      try {
        await updateDoc(doc(db, 'rooms', roomCode, 'players', user.uid), {
          beaconActive,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `rooms/${roomCode}/players/${user.uid}`);
      }
    },
    [user, roomCode]
  );

  const activatePowerUp = useCallback(
    async (power: PowerUpType) => {
      if (!user || !roomCode) return;
      const me = players.find((p) => p.uid === user.uid);
      if (!me || me.powerCharges <= 0 || !me.alive) return;
      const now = Date.now();
      try {
        const batch = writeBatch(db);
        const myRef = doc(db, 'rooms', roomCode, 'players', user.uid);
        if (power === 'heal') {
          const nextHp = Math.min(STARTING_HP, me.hp + POWER_HEAL_AMOUNT);
          batch.update(myRef, {
            hp: nextHp,
            powerCharges: increment(-1),
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.update(myRef, {
            shieldUntilMs: now + POWER_SHIELD_MS,
            powerCharges: increment(-1),
            updatedAt: serverTimestamp(),
          });
        }
        batch.set(doc(db, 'rooms', roomCode, 'events', makeEventId()), {
          eventType: power === 'heal' ? 'power_heal' : 'power_shield',
          actorUid: me.uid,
          actorName: me.name,
          actorTeam: me.team,
          targetUid: me.uid,
          targetName: me.name,
          targetTeam: me.team,
          damage: power === 'heal' ? POWER_HEAL_AMOUNT : 0,
          createdAt: serverTimestamp(),
        });
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `rooms/${roomCode}/players/${user.uid}`);
      }
    },
    [user, roomCode, players]
  );

  const fireAtTarget = useCallback(
    async (victim: RoomPlayer | null, newAmmo: number) => {
      if (!user || !roomCode || !room) return;
      const me = players.find((p) => p.uid === user.uid);
      if (!me || !me.alive || room.phase !== 'active') return;

      const now = Date.now();
      const myRef = doc(db, 'rooms', roomCode, 'players', user.uid);

      if (!victim) {
        // Missed shot — only update ammo & shotsFired to minimize writes
        try {
          await updateDoc(myRef, {
            ammo: newAmmo,
            shotsFired: increment(1),
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Ignore transient race
        }
        return;
      }

      // Respect victim's active 10-second energy shield
      if (victim.shieldUntilMs > now) {
        eventSeqRef.current += 1;
        callbacksRef.current.onShotFeedback?.({
          id: eventSeqRef.current,
          hit: false,
          eliminated: false,
          damage: 0,
          victimName: victim.name,
          shielded: true,
        });
        try {
          await updateDoc(myRef, {
            ammo: newAmmo,
            shotsFired: increment(1),
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Ignore
        }
        return;
      }

      const nextHp = Math.max(0, victim.hp - SHOT_DAMAGE);
      const killed = nextHp === 0;
      const nextKills = me.kills + (killed ? 1 : 0);
      const unlockedPower = killed && nextKills % KILLS_PER_POWER === 0;

      try {
        const batch = writeBatch(db);
        const victimRef = doc(db, 'rooms', roomCode, 'players', victim.uid);

        batch.update(myRef, {
          ammo: newAmmo,
          shotsFired: increment(1),
          shotsHit: increment(1),
          damageDealt: increment(SHOT_DAMAGE),
          ...(killed ? { kills: increment(1) } : {}),
          ...(unlockedPower ? { powerCharges: increment(1) } : {}),
          updatedAt: serverTimestamp(),
        });

        batch.update(victimRef, {
          hp: nextHp,
          alive: !killed,
          ...(killed
            ? {
                deaths: increment(1),
                respawnAtMs: now + RESPAWN_SECONDS * 1000,
              }
            : {}),
          lastHitAtMs: now,
          lastHitDamage: SHOT_DAMAGE,
          lastHitBy: me.name,
          updatedAt: serverTimestamp(),
        });

        if (killed) {
          batch.update(doc(db, 'rooms', roomCode), {
            ...(me.team === 'red' ? { redScore: increment(1) } : { blueScore: increment(1) }),
            updatedAt: serverTimestamp(),
          });
        }

        batch.set(doc(db, 'rooms', roomCode, 'events', makeEventId()), {
          eventType: killed ? 'ko' : 'hit',
          actorUid: me.uid,
          actorName: me.name,
          actorTeam: me.team,
          targetUid: victim.uid,
          targetName: victim.name,
          targetTeam: victim.team,
          damage: SHOT_DAMAGE,
          createdAt: serverTimestamp(),
        });

        await batch.commit();

        eventSeqRef.current += 1;
        callbacksRef.current.onShotFeedback?.({
          id: eventSeqRef.current,
          hit: true,
          eliminated: killed,
          damage: SHOT_DAMAGE,
          victimName: victim.name,
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `rooms/${roomCode}/players/${victim.uid}`);
      }
    },
    [user, roomCode, room, players]
  );

  const resetToLobby = useCallback(async () => {
    if (!user || !roomCode || !room || room.hostUid !== user.uid) return;
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'rooms', roomCode), {
        phase: 'lobby',
        redScore: 0,
        blueScore: 0,
        winner: 'none',
        countdownEndsAtMs: 0,
        matchEndsAtMs: 0,
        updatedAt: serverTimestamp(),
      });
      for (const p of players) {
        batch.update(doc(db, 'rooms', roomCode, 'players', p.uid), {
          hp: STARTING_HP,
          ammo: room.maxAmmo,
          alive: true,
          respawnAtMs: 0,
          shieldUntilMs: 0,
          powerCharges: 0,
          kills: 0,
          deaths: 0,
          damageDealt: 0,
          shotsFired: 0,
          shotsHit: 0,
          ready: p.uid === room.hostUid,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `rooms/${roomCode}`);
    }
  }, [user, roomCode, room, players]);

  const leaveRoom = useCallback(async () => {
    if (!user || !roomCode || !room) {
      persistRoomCode(null);
      return;
    }
    const code = roomCode;
    const remaining = room.memberUids.filter((id) => id !== user.uid);
    persistRoomCode(null);
    try {
      if (remaining.length === 0) {
        await deleteDoc(doc(db, 'rooms', code, 'players', user.uid)).catch(() => {});
        await deleteDoc(doc(db, 'rooms', code));
      } else {
        const nextHost = room.hostUid === user.uid ? remaining[0] : room.hostUid;
        await deleteDoc(doc(db, 'rooms', code, 'players', user.uid)).catch(() => {});
        await updateDoc(doc(db, 'rooms', code), {
          memberUids: arrayRemove(user.uid),
          playerCount: remaining.length,
          hostUid: nextHost,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Ignore cleanup errors when leaving
    }
  }, [user, roomCode, room, persistRoomCode]);

  const clearError = useCallback(() => setError(null), []);

  return {
    authReady,
    user,
    room,
    players,
    events,
    busy,
    error,
    signIn,
    signOut,
    createRoom,
    joinRoom,
    toggleReady,
    switchTeam,
    updateSettings,
    transferHost,
    startMatch,
    promotePhaseIfNeeded,
    respawnSelf,
    finishReload,
    setBeaconActive,
    activatePowerUp,
    fireAtTarget,
    resetToLobby,
    leaveRoom,
    clearError,
  };
}
