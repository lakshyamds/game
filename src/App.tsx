import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LobbyScreen } from './components/LobbyScreen';
import { CameraShooterHUD } from './components/CameraShooterHUD';
import { BeaconOverlay } from './components/BeaconOverlay';
import { ResultsScreen } from './components/ResultsScreen';
import { soundEngine } from './lib/audio';
import {
  useRealtimeRoom,
  type IncomingHitNotice,
  type ShotFeedback,
} from './lib/useRealtimeRoom';
import {
  KILLS_PER_POWER,
  POWER_HEAL_AMOUNT,
  POWER_SHIELD_MS,
  RESPAWN_SECONDS,
  STARTING_HP,
  type MatchSettings,
  type PowerUpType,
  type RoomPlayer,
  type TeamId,
  type ViewMode,
} from './types/game';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false, message: '' };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || 'Unexpected error' };
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[100dvh] starfield-bg text-[#eef2f7] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl bg-[#0d111d] border border-red-500/40 p-6 space-y-4 text-center">
            <h1 className="font-display text-3xl font-bold text-red-400">Connection Error</h1>
            <p className="text-sm text-slate-300 break-words">
              {this.state.message.slice(0, 240)}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-11 px-6 rounded-xl bg-red-600 hover:bg-red-500 text-sm font-semibold text-white cursor-pointer"
            >
              Reload Game
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function LightairApp() {
  const [muted, setMuted] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('camera');
  const [practiceActive, setPracticeActive] = useState(false);
  const [practiceSettings, setPracticeSettings] = useState<MatchSettings>({
    durationMin: 3,
    maxAmmo: 20,
    reloadSec: 2,
  });
  const [practiceState, setPracticeState] = useState<RoomPlayer>({
    uid: 'local-practice',
    roomCode: 'SOLO',
    playerNumber: 1,
    name: 'Player 1',
    team: 'red',
    slotIndex: 0,
    ready: true,
    hp: STARTING_HP,
    maxHp: STARTING_HP,
    ammo: 20,
    alive: true,
    respawnAtMs: 0,
    shieldUntilMs: 0,
    powerCharges: 1,
    kills: 0,
    deaths: 0,
    damageDealt: 0,
    shotsFired: 0,
    shotsHit: 0,
    beaconActive: false,
    lastHitAtMs: 0,
    lastHitDamage: 0,
    lastHitBy: '',
  });

  const [lastIncomingHit, setLastIncomingHit] = useState<IncomingHitNotice | null>(null);
  const [lastShotFeedback, setLastShotFeedback] = useState<ShotFeedback | null>(null);
  const [beaconHitStamp, setBeaconHitStamp] = useState(0);
  const [beaconHitLabel, setBeaconHitLabel] = useState<string | null>(null);
  const lastCountdownSecRef = useRef<number | null>(null);

  const initialRoomCode = useMemo(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    } catch {
      return '';
    }
  }, []);

  const handleIncomingHit = useCallback((notice: IncomingHitNotice) => {
    soundEngine.playTakeDamage(notice.eliminated);
    setLastIncomingHit(notice);
    setBeaconHitStamp(notice.id);
    if (notice.eliminated) {
      setBeaconHitLabel(`Eliminated by ${notice.shooterName}`);
      window.setTimeout(() => setBeaconHitLabel(null), 1600);
    }
  }, []);

  const handleShotFeedback = useCallback((fb: ShotFeedback) => {
    if (fb.shielded) {
      soundEngine.playShieldBlock();
    } else if (fb.hit) {
      soundEngine.playHitConfirm(fb.eliminated);
    }
    setLastShotFeedback(fb);
  }, []);

  const rt = useRealtimeRoom({
    onIncomingHit: handleIncomingHit,
    onShotFeedback: handleShotFeedback,
  });

  const me = useMemo(
    () => (rt.myUid ? rt.players.find((p) => p.uid === rt.myUid) : undefined),
    [rt.myUid, rt.players]
  );

  // Sync URL with active room code for easy link sharing
  useEffect(() => {
    if (rt.room?.roomCode) {
      const url = new URL(window.location.href);
      if (url.searchParams.get('room') !== rt.room.roomCode) {
        url.searchParams.set('room', rt.room.roomCode);
        window.history.replaceState({}, '', url.toString());
      }
    }
  }, [rt.room?.roomCode]);

  // Countdown beeps
  useEffect(() => {
    if (rt.room?.phase !== 'countdown') {
      lastCountdownSecRef.current = null;
      return;
    }
    const id = window.setInterval(() => {
      if (!rt.room) return;
      const left = Math.ceil((rt.room.countdownEndsAtMs - Date.now()) / 1000);
      if (left > 0 && left !== lastCountdownSecRef.current) {
        lastCountdownSecRef.current = left;
        soundEngine.playCountdown(left === 1);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [rt.room]);

  // Reset beacon mode when returning to lobby
  useEffect(() => {
    if (rt.room?.phase === 'lobby') {
      setViewMode('camera');
      setBeaconHitLabel(null);
    }
  }, [rt.room?.phase]);

  // Practice auto respawn (5s)
  useEffect(() => {
    if (!practiceActive || practiceState.alive) return;
    const t = window.setTimeout(() => {
      setPracticeState((prev) => ({
        ...prev,
        alive: true,
        hp: STARTING_HP,
        ammo: practiceSettings.maxAmmo,
        respawnAtMs: 0,
      }));
    }, RESPAWN_SECONDS * 1000);
    return () => window.clearTimeout(t);
  }, [practiceActive, practiceState.alive, practiceSettings.maxAmmo]);

  const toggleViewMode = useCallback(
    (next: ViewMode) => {
      setViewMode(next);
      if (!practiceActive) {
        rt.setBeaconActive(next === 'beacon');
      }
    },
    [practiceActive, rt]
  );

  const handleToggleMute = useCallback(() => {
    soundEngine.unlock();
    setMuted((prev) => {
      const next = !prev;
      soundEngine.setMuted(next);
      return next;
    });
  }, []);

  const handlePracticeHitSelf = useCallback((damage: number, attacker: string) => {
    setPracticeState((prev) => {
      const nextHp = Math.max(0, prev.hp - damage);
      const down = nextHp === 0;
      soundEngine.playTakeDamage(down);
      setBeaconHitStamp(Date.now());
      if (down) {
        setBeaconHitLabel(`Eliminated by ${attacker}`);
        window.setTimeout(() => setBeaconHitLabel(null), 1600);
      }
      return {
        ...prev,
        hp: nextHp,
        alive: !down,
        deaths: down ? prev.deaths + 1 : prev.deaths,
        respawnAtMs: down ? Date.now() + RESPAWN_SECONDS * 1000 : 0,
      };
    });
  }, []);

  const handlePracticePower = useCallback((power: PowerUpType) => {
    setPracticeState((prev) => {
      if (prev.powerCharges <= 0) return prev;
      if (power === 'heal') {
        return {
          ...prev,
          hp: Math.min(STARTING_HP, prev.hp + POWER_HEAL_AMOUNT),
          powerCharges: prev.powerCharges - 1,
        };
      }
      return {
        ...prev,
        shieldUntilMs: Date.now() + POWER_SHIELD_MS,
        powerCharges: prev.powerCharges - 1,
      };
    });
  }, []);

  const handlePracticeKill = useCallback(() => {
    setPracticeState((prev) => {
      const nextKills = prev.kills + 1;
      return {
        ...prev,
        kills: nextKills,
        powerCharges: nextKills % KILLS_PER_POWER === 0 ? prev.powerCharges + 1 : prev.powerCharges,
      };
    });
  }, []);

  if (practiceActive) {
    if (viewMode === 'beacon') {
      const left = practiceState.alive
        ? 0
        : Math.max(1, Math.ceil((practiceState.respawnAtMs - Date.now()) / 1000));
      return (
        <BeaconOverlay
          me={practiceState}
          respawnSecondsLeft={left}
          lastHitStamp={beaconHitStamp}
          lastHitLabel={beaconHitLabel}
          onExitBeacon={() => toggleViewMode('camera')}
        />
      );
    }

    return (
      <CameraShooterHUD
        mode="practice"
        room={null}
        players={[practiceState]}
        me={practiceState}
        events={[]}
        maxAmmo={practiceSettings.maxAmmo}
        reloadSec={practiceSettings.reloadSec}
        muted={muted}
        lastIncomingHit={null}
        lastShotFeedback={null}
        onToggleMute={handleToggleMute}
        onFireAtTarget={() => {}}
        onFinishReload={() => {}}
        onRespawnSelf={() => {}}
        onPromotePhase={() => {}}
        onActivatePower={handlePracticePower}
        onEnterBeacon={() => toggleViewMode('beacon')}
        onExit={() => {
          setPracticeActive(false);
          setViewMode('camera');
        }}
        onPracticeHitSelf={handlePracticeHitSelf}
        onPracticePower={handlePracticePower}
        onPracticeKill={handlePracticeKill}
      />
    );
  }

  if (rt.room && rt.room.phase === 'ended') {
    return (
      <ResultsScreen
        room={rt.room}
        players={rt.players}
        myUid={rt.myUid}
        onBackToLobby={() => rt.resetToLobby()}
        onLeave={() => rt.leaveRoom()}
      />
    );
  }

  if (rt.room && me && (rt.room.phase === 'countdown' || rt.room.phase === 'active')) {
    if (viewMode === 'beacon') {
      const left = me.alive
        ? 0
        : Math.max(1, Math.ceil((me.respawnAtMs - Date.now()) / 1000));
      return (
        <BeaconOverlay
          me={me}
          respawnSecondsLeft={left}
          lastHitStamp={beaconHitStamp}
          lastHitLabel={beaconHitLabel}
          onExitBeacon={() => toggleViewMode('camera')}
        />
      );
    }

    return (
      <CameraShooterHUD
        mode="multiplayer"
        room={rt.room}
        players={rt.players}
        me={me}
        events={rt.events}
        maxAmmo={rt.room.maxAmmo}
        reloadSec={rt.room.reloadSec}
        muted={muted}
        lastIncomingHit={lastIncomingHit}
        lastShotFeedback={lastShotFeedback}
        onToggleMute={handleToggleMute}
        onFireAtTarget={(victim, newAmmo) => rt.fireAtTarget(victim, newAmmo)}
        onFinishReload={() => rt.finishReload()}
        onRespawnSelf={() => {}}
        onPromotePhase={() => {}}
        onActivatePower={(power) => rt.activatePowerUp(power)}
        onEnterBeacon={() => toggleViewMode('beacon')}
        onExit={() => {
          rt.leaveRoom();
          setViewMode('camera');
        }}
      />
    );
  }

  return (
    <LobbyScreen
      connected={rt.connected}
      myUid={rt.myUid}
      room={rt.room}
      players={rt.players}
      busy={rt.busy}
      error={rt.error}
      initialRoomCode={initialRoomCode}
      muted={muted}
      onToggleMute={handleToggleMute}
      onCreateRoom={(name, team, settings) => {
        soundEngine.unlock();
        rt.createRoom(name, team, settings);
      }}
      onJoinRoom={(code, name, team) => {
        soundEngine.unlock();
        rt.joinRoom(code, name, team);
      }}
      onToggleReady={(ready) => rt.toggleReady(ready)}
      onSwitchTeam={(team) => rt.switchTeam(team)}
      onUpdateSettings={(patch) => rt.updateSettings(patch)}
      onTransferHost={(newHostUid) => rt.transferHost(newHostUid)}
      onStartMatch={() => {
        soundEngine.unlock();
        rt.startMatch();
      }}
      onLeaveRoom={() => rt.leaveRoom()}
      onEnterPractice={(team: TeamId, name: string, settings: MatchSettings) => {
        soundEngine.unlock();
        setPracticeSettings(settings);
        setPracticeState({
          uid: 'local-practice',
          roomCode: 'SOLO',
          playerNumber: team === 'red' ? 1 : 5,
          name: name || 'Player 1',
          team,
          slotIndex: 0,
          ready: true,
          hp: STARTING_HP,
          maxHp: STARTING_HP,
          ammo: settings.maxAmmo,
          alive: true,
          respawnAtMs: 0,
          shieldUntilMs: 0,
          powerCharges: 1,
          kills: 0,
          deaths: 0,
          damageDealt: 0,
          shotsFired: 0,
          shotsHit: 0,
          beaconActive: false,
          lastHitAtMs: 0,
          lastHitDamage: 0,
          lastHitBy: '',
        });
        setViewMode('camera');
        setPracticeActive(true);
      }}
      onClearError={rt.clearError}
    />
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <LightairApp />
    </AppErrorBoundary>
  );
}
