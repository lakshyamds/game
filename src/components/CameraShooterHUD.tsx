import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Crosshair,
  Heart,
  LogOut,
  Maximize2,
  Minimize2,
  Move,
  RefreshCw,
  Shield,
  Volume2,
  VolumeX,
  Zap,
  ZoomIn,
} from 'lucide-react';
import {
  DEFAULT_BUTTON_LAYOUT,
  KILLS_PER_POWER,
  POWER_HEAL_AMOUNT,
  SHOT_DAMAGE,
  SLOT_SIGNATURES,
  STARTING_HP,
  loadButtonLayout,
  saveButtonLayout,
  type ButtonLayoutMap,
  type CombatEvent,
  type ControlButtonId,
  type PowerUpType,
  type RoomDoc,
  type RoomPlayer,
  type TeamId,
} from '../types/game';
import {
  analyzeCameraFrame,
  isPointInsideTargetBox,
  type OpticalDetection,
} from '../lib/opticalDetector';
import { soundEngine } from '../lib/audio';
import type { IncomingHitNotice, ShotFeedback } from '../lib/useRealtimeRoom';

interface PracticeTarget {
  id: string;
  playerNumber: number;
  name: string;
  slotIndex: number;
  xPct: number;
  yPct: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  flashAt: number;
}

interface CameraShooterHUDProps {
  mode: 'multiplayer' | 'practice';
  room: RoomDoc | null;
  players: RoomPlayer[];
  me: RoomPlayer;
  events: CombatEvent[];
  maxAmmo: number;
  reloadSec: number;
  muted: boolean;
  lastIncomingHit: IncomingHitNotice | null;
  lastShotFeedback: ShotFeedback | null;
  onToggleMute: () => void;
  onFireAtTarget: (victim: RoomPlayer | null, newAmmo: number) => void;
  onFinishReload: () => void;
  onRespawnSelf: () => void;
  onPromotePhase: () => void;
  onActivatePower: (power: PowerUpType) => void;
  onExit: () => void;
  onPracticeHitSelf?: (damage: number, attacker: string) => void;
  onPracticePower?: (power: PowerUpType) => void;
  onPracticeKill?: () => void;
}

function formatClock(msLeft: number): string {
  const totalSec = Math.max(0, Math.ceil(msLeft / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function CameraShooterHUD({
  mode,
  room,
  players,
  me,
  events,
  maxAmmo,
  reloadSec,
  muted,
  lastIncomingHit,
  lastShotFeedback,
  onToggleMute,
  onFireAtTarget,
  onFinishReload,
  onRespawnSelf,
  onPromotePhase,
  onActivatePower,
  onExit,
  onPracticeHitSelf,
  onPracticePower,
  onPracticeKill,
}: CameraShooterHUDProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastLockStateRef = useRef(false);
  const detectStreakRef = useRef(0);
  const lastShotAtRef = useRef(0);
  const holdFireTimerRef = useRef<number | null>(null);
  const userExitedFsRef = useRef(false);
  const draggingIdRef = useRef<ControlButtonId | null>(null);

  const [cameraState, setCameraState] = useState<'loading' | 'active' | 'unavailable'>('loading');
  const [cameraRetryKey, setCameraRetryKey] = useState(0);
  const [cameraErrorMsg, setCameraErrorMsg] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [isHoldingFire, setIsHoldingFire] = useState(false);
  const [editLayout, setEditLayout] = useState(false);
  const [powerMenuOpen, setPowerMenuOpen] = useState(false);
  const [layout, setLayout] = useState<ButtonLayoutMap>(() => loadButtonLayout());

  const [localAmmo, setLocalAmmo] = useState(me.ammo);
  const [reloadUntilMs, setReloadUntilMs] = useState(0);
  const [optical, setOptical] = useState<OpticalDetection>({
    phoneDetected: false,
    detectedKind: null,
    detectedTeam: null,
    detectedSlotIndex: null,
    confidence: 0,
    redRatio: 0,
    blueRatio: 0,
    brightScreenRatio: 0,
    avgLuminance: 0,
    targetBox: null,
  });

  const [recoilStamp, setRecoilStamp] = useState(0);
  const [muzzleStamp, setMuzzleStamp] = useState(0);
  const [hitmarkerStamp, setHitmarkerStamp] = useState(0);
  const [hitmarkerKilled, setHitmarkerKilled] = useState(false);
  const [hitBanner, setHitBanner] = useState<string | null>(null);
  const [damageStamp, setDamageStamp] = useState(0);
  const [shaking, setShaking] = useState(false);
  const [damageBanner, setDamageBanner] = useState<string | null>(null);
  const [deathOverlayUntilMs, setDeathOverlayUntilMs] = useState(0);
  const wasAliveRef = useRef(me.alive);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [practiceScore, setPracticeScore] = useState({ red: 0, blue: 0 });
  const [practiceTargets, setPracticeTargets] = useState<PracticeTarget[]>([
    { id: 'probe-5', playerNumber: 5, name: 'Probe 05', slotIndex: 0, xPct: 30, yPct: 36, vx: 0.22, vy: 0.14, hp: STARTING_HP, maxHp: STARTING_HP, flashAt: 0 },
    { id: 'probe-6', playerNumber: 6, name: 'Probe 06', slotIndex: 1, xPct: 68, yPct: 46, vx: -0.2, vy: 0.15, hp: STARTING_HP, maxHp: STARTING_HP, flashAt: 0 },
    { id: 'probe-7', playerNumber: 7, name: 'Probe 07', slotIndex: 2, xPct: 50, yPct: 32, vx: 0.17, vy: -0.14, hp: STARTING_HP, maxHp: STARTING_HP, flashAt: 0 },
  ]);

  const enemyTeam: TeamId = me.team === 'red' ? 'blue' : 'red';
  const isEnemyRed = enemyTeam === 'red';
  const aliveEnemies = useMemo(
    () => players.filter((p) => p.team === enemyTeam && p.alive),
    [players, enemyTeam]
  );

  // Sync local ammo from Firestore when respawned or match resets
  useEffect(() => {
    if (reloadUntilMs === 0) {
      setLocalAmmo(me.ammo);
    }
  }, [me.ammo, reloadUntilMs]);

  // Track single death transition (alive -> dead) to trigger ONE 5-second overlay
  useEffect(() => {
    if (wasAliveRef.current && !me.alive) {
      setDeathOverlayUntilMs(Date.now() + 5000);
    } else if (!wasAliveRef.current && me.alive) {
      setDeathOverlayUntilMs(0);
    }
    wasAliveRef.current = me.alive;
  }, [me.alive]);

  // Transient screen shake without remounting the camera video element
  useEffect(() => {
    if (damageStamp === 0) return;
    setShaking(true);
    const t = window.setTimeout(() => setShaking(false), 300);
    return () => window.clearTimeout(t);
  }, [damageStamp]);

  // Live clock tick + auto phase promotion + auto reload finish + auto respawn
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);

      if (reloadUntilMs > 0 && now >= reloadUntilMs) {
        setReloadUntilMs(0);
        setLocalAmmo(maxAmmo);
        if (mode === 'multiplayer') onFinishReload();
      }

      if (mode === 'multiplayer' && room) {
        if (
          (room.phase === 'countdown' && now >= room.countdownEndsAtMs) ||
          (room.phase === 'active' && room.matchEndsAtMs > 0 && now >= room.matchEndsAtMs)
        ) {
          onPromotePhase();
        }
        if (!me.alive && me.respawnAtMs > 0 && now >= me.respawnAtMs) {
          onRespawnSelf();
        }
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [reloadUntilMs, maxAmmo, mode, onFinishReload, room, onPromotePhase, me.alive, me.respawnAtMs, onRespawnSelf]);

  // Practice drone movement
  useEffect(() => {
    if (mode !== 'practice') return;
    const moveId = window.setInterval(() => {
      setPracticeTargets((prev) =>
        prev.map((t) => {
          let x = t.xPct + t.vx;
          let y = t.yPct + t.vy;
          let vx = t.vx;
          let vy = t.vy;
          if (x < 18 || x > 82) vx = -vx;
          if (y < 22 || y > 62) vy = -vy;
          return { ...t, xPct: Math.max(18, Math.min(82, x)), yPct: Math.max(22, Math.min(62, y)), vx, vy };
        })
      );
    }, 45);

    const counterId = window.setInterval(() => {
      if (!onPracticeHitSelf || !me.alive || me.shieldUntilMs > Date.now()) return;
      if (Math.random() < 0.32) {
        onPracticeHitSelf(SHOT_DAMAGE, `Probe 0${5 + Math.floor(Math.random() * 3)}`);
        setDamageStamp(Date.now());
      }
    }, 7000);

    return () => {
      window.clearInterval(moveId);
      window.clearInterval(counterId);
    };
  }, [mode, me.alive, me.shieldUntilMs, onPracticeHitSelf]);

  // Track fullscreen status and auto-enter fullscreen on mount or first tap
  useEffect(() => {
    const syncFs = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', syncFs);

    const lockLandscape = () => {
      const ori = screen.orientation as (ScreenOrientation & { lock?: (o: string) => Promise<void> }) | undefined;
      void ori?.lock?.('landscape')?.catch(() => {
        // Orientation lock may not be supported (e.g., iOS Safari)
      });
    };

    const tryEnterFs = () => {
      if (userExitedFsRef.current || document.fullscreenElement) return;
      const el = document.documentElement;
      if (typeof el.requestFullscreen === 'function') {
        void el.requestFullscreen()
          .then(lockLandscape)
          .catch(() => {
            // Will retry on next user tap
          });
      }
    };

    tryEnterFs();
    const onFirstTap = () => tryEnterFs();
    window.addEventListener('pointerdown', onFirstTap, { passive: true });

    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      window.removeEventListener('pointerdown', onFirstTap);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      userExitedFsRef.current = true;
      void document.exitFullscreen?.().catch(() => {});
    } else {
      userExitedFsRef.current = false;
      const ori = screen.orientation as (ScreenOrientation & { lock?: (o: string) => Promise<void> }) | undefined;
      void document.documentElement.requestFullscreen?.()
        .then(() => ori?.lock?.('landscape')?.catch(() => {}))
        .catch(() => {});
    }
  }, []);

  // Rear / front live camera stream with resilient fallback so camera is always visible
  useEffect(() => {
    let cancelled = false;
    async function startCamera() {
      setCameraState('loading');
      setCameraErrorMsg(null);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        if (!cancelled) {
          setCameraErrorMsg('Camera access requires HTTPS or a supported mobile browser.');
          setCameraState('unavailable');
        }
        return;
      }
      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          // Fallback to any available camera (desktop/laptop/older mobile)
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.setAttribute('playsinline', 'true');
          videoRef.current.muted = true;
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraState('active');
      } catch (err) {
        if (!cancelled) {
          setCameraErrorMsg(
            err instanceof Error && err.name === 'NotAllowedError'
              ? 'Camera permission blocked — allow camera access and tap Retry.'
              : 'Could not open camera on this device.'
          );
          setCameraState('unavailable');
        }
      }
    }
    void startCamera();
    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [cameraRetryKey]);

  const aliveEnemySlots = useMemo(
    () => (mode === 'multiplayer' ? aliveEnemies.map((e) => e.slotIndex) : [0, 1, 2, 3]),
    [aliveEnemies, mode]
  );

  // Optical glowing enemy-frame scanning across the zoomed camera viewport (~11Hz)
  useEffect(() => {
    if (cameraState !== 'active') return;
    const id = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas) return;
      const res = analyzeCameraFrame(video, canvas, enemyTeam, zoom, aliveEnemySlots);
      const validHit = res.phoneDetected && res.detectedKind === 'enemy_bar';
      if (validHit) {
        detectStreakRef.current = res.confidence >= 0.45 ? 3 : Math.min(5, detectStreakRef.current + 1);
      } else {
        detectStreakRef.current = Math.max(0, detectStreakRef.current - 1);
      }
      const confirmed = validHit && (res.confidence >= 0.45 || detectStreakRef.current >= 2);
      setOptical({
        ...res,
        phoneDetected: confirmed,
        detectedKind: confirmed ? 'enemy_bar' : null,
        targetBox: confirmed ? res.targetBox : null,
      });
      if (confirmed && !lastLockStateRef.current) {
        soundEngine.playLockTick();
      }
      lastLockStateRef.current = confirmed;
    }, 90);
    return () => window.clearInterval(id);
  }, [cameraState, enemyTeam, zoom, aliveEnemySlots]);

  // Incoming hit flash & elimination notification on THIS phone
  useEffect(() => {
    if (!lastIncomingHit) return;
    setDamageStamp(lastIncomingHit.id);
    if (lastIncomingHit.eliminated) {
      setDamageBanner(`Eliminated by ${lastIncomingHit.shooterName}`);
      const t = window.setTimeout(() => setDamageBanner(null), 1600);
      return () => window.clearTimeout(t);
    }
  }, [lastIncomingHit]);

  // Outgoing shot feedback (only show notification banner on player elimination)
  useEffect(() => {
    if (!lastShotFeedback) return;
    if (lastShotFeedback.hit) {
      setHitmarkerStamp(lastShotFeedback.id);
      setHitmarkerKilled(lastShotFeedback.eliminated);
      if (lastShotFeedback.eliminated) {
        setHitBanner(`KO · ${lastShotFeedback.victimName ?? 'Target'}`);
        const t = window.setTimeout(() => setHitBanner(null), 1600);
        return () => window.clearTimeout(t);
      }
    }
  }, [lastShotFeedback]);

  // ONLY deal damage when the aim point is ON or INSIDE an enemy player's full glowing square frame!
  const crosshairOnSideBar = useMemo(() => {
    if (
      !optical.phoneDetected ||
      optical.detectedKind !== 'enemy_bar' ||
      optical.detectedSlotIndex === null
    ) {
      return false;
    }
    return isPointInsideTargetBox(optical.targetBox, 50, 50, 4);
  }, [optical.phoneDetected, optical.detectedKind, optical.detectedSlotIndex, optical.targetBox]);

  const matchedEnemy = useMemo(() => {
    if (!crosshairOnSideBar || optical.detectedSlotIndex === null) return null;
    return aliveEnemies.find((e) => e.slotIndex === optical.detectedSlotIndex) ?? null;
  }, [aliveEnemies, crosshairOnSideBar, optical.detectedSlotIndex]);

  const centeredPracticeTarget = useMemo(() => {
    if (mode !== 'practice') return null;
    const radius = 14 + zoom * 4;
    return (
      practiceTargets.find((t) => Math.hypot(t.xPct - 50, t.yPct - 50) <= radius) ?? null
    );
  }, [mode, practiceTargets, zoom]);

  const isTargetLocked =
    mode === 'practice'
      ? Boolean(centeredPracticeTarget || crosshairOnSideBar)
      : Boolean(matchedEnemy);

  const isReloading = reloadUntilMs > nowTick;
  const reloadLeftSec = isReloading ? ((reloadUntilMs - nowTick) / 1000).toFixed(1) : '0.0';
  const shielded = me.shieldUntilMs > nowTick;
  const shieldLeftSec = shielded ? Math.ceil((me.shieldUntilMs - nowTick) / 1000) : 0;
  const isCountdown = mode === 'multiplayer' && room?.phase === 'countdown';
  const countdownSec = isCountdown && room ? Math.max(1, Math.ceil((room.countdownEndsAtMs - nowTick) / 1000)) : 0;
  const showDeathOverlay = !me.alive && deathOverlayUntilMs > nowTick;
  const respawnLeftSec = showDeathOverlay
    ? Math.max(1, Math.min(5, Math.ceil((deathOverlayUntilMs - nowTick) / 1000)))
    : 0;
  const matchLeftMs = mode === 'multiplayer' && room ? room.matchEndsAtMs - nowTick : 0;

  const triggerReload = useCallback(() => {
    if (editLayout || isReloading || localAmmo >= maxAmmo || !me.alive) return;
    soundEngine.playReload();
    setReloadUntilMs(Date.now() + reloadSec * 1000);
  }, [editLayout, isReloading, localAmmo, maxAmmo, me.alive, reloadSec]);

  const handleFire = useCallback(
    (directPracticeTarget?: PracticeTarget) => {
      if (editLayout) return;
      soundEngine.unlock();
      if (isCountdown || !me.alive || isReloading) return;

      const now = Date.now();
      if (now - lastShotAtRef.current < 290) return;

      if (localAmmo <= 0) {
        soundEngine.playEmptyClick();
        triggerReload();
        return;
      }

      lastShotAtRef.current = now;
      const nextAmmo = Math.max(0, localAmmo - 1);
      setLocalAmmo(nextAmmo);
      setRecoilStamp(now);
      setMuzzleStamp(now);
      soundEngine.playShot(zoom >= 1.5);

      if (nextAmmo === 0) {
        soundEngine.playReload();
        setReloadUntilMs(now + reloadSec * 1000);
      }

      // Resolve fresh frame detection right at fire time so quick shots inside the square never miss
      let hitInsideSquare = crosshairOnSideBar;
      let resolvedEnemy: RoomPlayer | null = matchedEnemy;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && cameraState === 'active') {
        const fresh = analyzeCameraFrame(video, canvas, enemyTeam, zoom, aliveEnemySlots);
        if (
          fresh.phoneDetected &&
          fresh.detectedKind === 'enemy_bar' &&
          fresh.detectedSlotIndex !== null &&
          isPointInsideTargetBox(fresh.targetBox, 50, 50, 4)
        ) {
          hitInsideSquare = true;
          resolvedEnemy = aliveEnemies.find((e) => e.slotIndex === fresh.detectedSlotIndex) ?? resolvedEnemy;
        }
      }

      if (mode === 'practice') {
        const target = directPracticeTarget ?? centeredPracticeTarget;
        if (target) {
          const nextHp = Math.max(0, target.hp - SHOT_DAMAGE);
          const killed = nextHp === 0;
          soundEngine.playHitConfirm(killed);
          setHitmarkerStamp(now);
          setHitmarkerKilled(killed);
          if (killed) {
            setHitBanner(`KO · ${target.name}`);
            window.setTimeout(() => setHitBanner(null), 1400);
            setPracticeScore((s) => ({ ...s, [me.team]: s[me.team] + 1 }));
            onPracticeKill?.();
          }
          setPracticeTargets((prev) =>
            prev.map((t) => {
              if (t.id !== target.id) return t;
              return killed
                ? {
                    ...t,
                    hp: t.maxHp,
                    xPct: 20 + Math.random() * 60,
                    yPct: 24 + Math.random() * 36,
                    flashAt: now,
                  }
                : { ...t, hp: nextHp, flashAt: now };
            })
          );
        } else if (hitInsideSquare) {
          // Enemy player glowing square frame under crosshair in Solo Camera Practice
          soundEngine.playHitConfirm(false);
          setHitmarkerStamp(now);
          setHitmarkerKilled(false);
        }
        return;
      }

      // Always send shot so open fire drains ammo; resolvedEnemy is null unless aim is inside an enemy's glowing square
      onFireAtTarget(resolvedEnemy, nextAmmo);
    },
    [
      editLayout,
      isCountdown,
      me.alive,
      me.team,
      isReloading,
      localAmmo,
      triggerReload,
      reloadSec,
      mode,
      cameraState,
      enemyTeam,
      aliveEnemies,
      aliveEnemySlots,
      centeredPracticeTarget,
      crosshairOnSideBar,
      onPracticeKill,
      onFireAtTarget,
      matchedEnemy,
      zoom,
    ]
  );

  // Stop hold-fire cleanly on release or state change
  const stopHoldFire = useCallback(() => {
    if (holdFireTimerRef.current !== null) {
      window.clearInterval(holdFireTimerRef.current);
      holdFireTimerRef.current = null;
    }
    setIsHoldingFire(false);
  }, []);

  const handleFireRef = useRef(handleFire);
  handleFireRef.current = handleFire;

  const startHoldFire = useCallback(() => {
    if (editLayout || isCountdown || !me.alive) return;
    stopHoldFire();
    setIsHoldingFire(true);
    handleFireRef.current();
    holdFireTimerRef.current = window.setInterval(() => {
      handleFireRef.current();
    }, 300);
  }, [editLayout, isCountdown, me.alive, stopHoldFire]);

  useEffect(() => {
    if (editLayout || isCountdown || !me.alive || isReloading) {
      stopHoldFire();
    }
  }, [editLayout, isCountdown, me.alive, isReloading, stopHoldFire]);

  useEffect(() => stopHoldFire, [stopHoldFire]);

  // Drag handler for Edit Layout mode
  const handleLayoutPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const id = draggingIdRef.current;
    const container = rootRef.current;
    if (!id || !container) return;
    const rect = container.getBoundingClientRect();
    const xPct = Math.max(8, Math.min(92, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(18, Math.min(92, ((e.clientY - rect.top) / rect.height) * 100));
    setLayout((prev) => ({
      ...prev,
      [id]: { xPct, yPct },
    }));
  }, []);

  const handleLayoutPointerUp = useCallback(() => {
    if (draggingIdRef.current) {
      draggingIdRef.current = null;
      saveButtonLayout(layout);
    }
  }, [layout]);

  const usePower = (power: PowerUpType) => {
    setPowerMenuOpen(false);
    if (me.powerCharges <= 0 || !me.alive) return;
    soundEngine.playPowerUp();
    if (mode === 'practice') {
      onPracticePower?.(power);
    } else {
      onActivatePower(power);
    }
  };

  // Keyboard shortcuts for desktop testing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        handleFire();
      } else if (e.key === 'r' || e.key === 'R') {
        triggerReload();
      } else if (e.key === 'z' || e.key === 'Z') {
        setZoom((z) => (z < 2 ? 2 : z < 3 ? 3 : 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleFire, triggerReload]);

  const redScore = mode === 'practice' ? practiceScore.red : room?.redScore ?? 0;
  const blueScore = mode === 'practice' ? practiceScore.blue : room?.blueScore ?? 0;
  const hpPct = Math.max(0, Math.min(100, (me.hp / me.maxHp) * 100));
  const killsToNextPower = KILLS_PER_POWER - (me.kills % KILLS_PER_POWER);
  const targetAccent = isTargetLocked ? (isEnemyRed ? '#ff3b4e' : '#38bdf8') : '#eef2f7';
  const reticleSize = Math.round(98 + (zoom - 1) * 34);

  const makeDraggableProps = (id: ControlButtonId) => ({
    style: {
      left: `${layout[id].xPct}%`,
      top: `${layout[id].yPct}%`,
      transform: 'translate(-50%, -50%)',
    },
    onPointerDown: (e: React.PointerEvent) => {
      if (!editLayout) return;
      e.preventDefault();
      e.stopPropagation();
      draggingIdRef.current = id;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
  });

  return (
    <div
      ref={rootRef}
      onPointerMove={handleLayoutPointerMove}
      onPointerUp={handleLayoutPointerUp}
      className={`fixed inset-0 w-screen h-[100dvh] bg-[#05070e] text-[#eef2f7] overflow-hidden select-none touch-none ${
        shaking ? 'animate-screen-shake' : ''
      }`}
    >
      <canvas ref={canvasRef} className="hidden" />

      {/* Live Rear/Front Camera Feed — Full Screen & Unobstructed (tap directly inside an enemy's glowing square to hit) */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        onPointerDown={(e) => {
          if (editLayout || isCountdown || !me.alive || isReloading || localAmmo <= 0) return;
          if (cameraState !== 'active' || !videoRef.current || !canvasRef.current) return;
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          const tapX = ((e.clientX - rect.left) / rect.width) * 100;
          const tapY = ((e.clientY - rect.top) / rect.height) * 100;

          const fresh = analyzeCameraFrame(videoRef.current, canvasRef.current, enemyTeam, zoom, aliveEnemySlots);
          const candidateBox =
            fresh.phoneDetected && fresh.detectedKind === 'enemy_bar'
              ? fresh.targetBox
              : optical.phoneDetected && optical.detectedKind === 'enemy_bar'
                ? optical.targetBox
                : null;
          const candidateSlot =
            fresh.phoneDetected && fresh.detectedKind === 'enemy_bar'
              ? fresh.detectedSlotIndex
              : optical.detectedSlotIndex;

          if (!candidateBox || candidateSlot === null) return;
          if (!isPointInsideTargetBox(candidateBox, tapX, tapY, 4)) return;

          const now = Date.now();
          if (now - lastShotAtRef.current < 290) return;
          soundEngine.unlock();
          lastShotAtRef.current = now;
          const nextAmmo = Math.max(0, localAmmo - 1);
          setLocalAmmo(nextAmmo);
          setRecoilStamp(now);
          setMuzzleStamp(now);
          soundEngine.playShot(zoom >= 1.5);
          if (nextAmmo === 0) {
            soundEngine.playReload();
            setReloadUntilMs(now + reloadSec * 1000);
          }

          if (mode === 'practice') {
            soundEngine.playHitConfirm(false);
            setHitmarkerStamp(now);
            setHitmarkerKilled(false);
          } else {
            const targetEnemy = aliveEnemies.find((p) => p.slotIndex === candidateSlot) ?? null;
            if (targetEnemy) {
              onFireAtTarget(targetEnemy, nextAmmo);
            }
          }
        }}
        className={`absolute inset-0 w-full h-full object-cover transition-transform duration-200 ${
          cameraState === 'active' ? 'opacity-100' : 'opacity-0'
        }`}
        style={{
          transform: `scale(${zoom})`,
        }}
      />

      {/* Fallback starfield rangefinder backdrop with one-tap Retry Camera button */}
      {cameraState !== 'active' && (
        <div
          className="absolute inset-0 starfield-bg flex flex-col items-center justify-center px-6 text-center transition-transform duration-200"
          style={{
            transform: `scale(${1 + (zoom - 1) * 0.25})`,
          }}
        >
          <div className="mb-40 flex flex-col items-center gap-3 z-20">
            <span className="inline-flex items-center gap-2 text-xs text-sky-100/95 bg-[#05070e]/85 border border-white/15 px-3.5 py-2 rounded-xl">
              <Camera className="w-4 h-4 text-sky-400" />
              {cameraState === 'loading'
                ? 'Opening camera…'
                : cameraErrorMsg ?? 'Camera unavailable'}
            </span>
            {cameraState === 'unavailable' && (
              <button
                type="button"
                onClick={() => setCameraRetryKey((k) => k + 1)}
                className="min-h-[42px] px-5 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white cursor-pointer"
              >
                Enable Camera
              </button>
            )}
          </div>
        </div>
      )}

      {/* Unique Glowing Player Full-Square Frame (Top, Bottom, Left & Right — Team Color corners + Slot Accent centers) */}
      {me.alive && (() => {
        const mySig = SLOT_SIGNATURES[me.slotIndex] ?? SLOT_SIGNATURES[0];
        const teamHex = me.team === 'red' ? '#ff1f38' : '#00b7ff';
        const teamGlow = me.team === 'red' ? 'rgba(255,31,56,0.55)' : 'rgba(0,183,255,0.55)';
        return (
          <>
            {/* Top Bar */}
            <div
              aria-hidden="true"
              className="fixed inset-x-0 top-0 h-3.5 sm:h-4 z-20 pointer-events-none flex flex-row"
              style={{ boxShadow: `0 0 18px ${teamGlow}, inset 0 -2px 6px rgba(255,255,255,0.28)` }}
            >
              <div className="w-[28%]" style={{ backgroundColor: teamHex }} />
              <div className="w-[44%]" style={{ backgroundColor: mySig.accentHex }} />
              <div className="w-[28%]" style={{ backgroundColor: teamHex }} />
            </div>
            {/* Bottom Bar */}
            <div
              aria-hidden="true"
              className="fixed inset-x-0 bottom-0 h-3.5 sm:h-4 z-20 pointer-events-none flex flex-row"
              style={{ boxShadow: `0 0 18px ${teamGlow}, inset 0 2px 6px rgba(255,255,255,0.28)` }}
            >
              <div className="w-[28%]" style={{ backgroundColor: teamHex }} />
              <div className="w-[44%]" style={{ backgroundColor: mySig.accentHex }} />
              <div className="w-[28%]" style={{ backgroundColor: teamHex }} />
            </div>
            {/* Left Bar */}
            <div
              aria-hidden="true"
              className="fixed inset-y-0 left-0 w-3.5 sm:w-4 z-20 pointer-events-none flex flex-col"
              style={{ boxShadow: `0 0 18px ${teamGlow}, inset -2px 0 6px rgba(255,255,255,0.28)` }}
            >
              <div className="h-[28%]" style={{ backgroundColor: teamHex }} />
              <div className="h-[44%]" style={{ backgroundColor: mySig.accentHex }} />
              <div className="h-[28%]" style={{ backgroundColor: teamHex }} />
            </div>
            {/* Right Bar */}
            <div
              aria-hidden="true"
              className="fixed inset-y-0 right-0 w-3.5 sm:w-4 z-20 pointer-events-none flex flex-col"
              style={{ boxShadow: `0 0 18px ${teamGlow}, inset 2px 0 6px rgba(255,255,255,0.28)` }}
            >
              <div className="h-[28%]" style={{ backgroundColor: teamHex }} />
              <div className="h-[44%]" style={{ backgroundColor: mySig.accentHex }} />
              <div className="h-[28%]" style={{ backgroundColor: teamHex }} />
            </div>
          </>
        );
      })()}

      {/* Active 10-second Shield edge glow */}
      {shielded && (
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ boxShadow: 'inset 0 0 60px 10px rgba(56, 189, 248, 0.55)' }}
        />
      )}

      {/* Very light top/bottom edge scrim so live camera stays crisp and bright */}
      <div className="absolute inset-x-0 top-0 h-20 pointer-events-none bg-gradient-to-b from-black/45 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-24 pointer-events-none bg-gradient-to-t from-black/45 to-transparent" />

      {/* Muzzle Flash */}
      {muzzleStamp > 0 && (
        <div
          key={`mz-${muzzleStamp}`}
          className="absolute inset-0 pointer-events-none animate-muzzle"
          style={{
            background: `radial-gradient(circle at 50% 50%, ${
              me.team === 'red' ? 'rgba(255,60,80,0.34)' : 'rgba(56,189,248,0.34)'
            }, transparent 52%)`,
          }}
        />
      )}

      {/* Red Hit Flash Vignette */}
      {damageStamp > 0 && (
        <div
          key={`dmg-${damageStamp}`}
          className="absolute inset-0 pointer-events-none animate-hit-flash"
          style={{
            boxShadow: 'inset 0 0 140px 44px rgba(239, 68, 68, 0.92)',
            backgroundColor: 'rgba(220, 38, 38, 0.2)',
          }}
        />
      )}

      {/* Practice Drones over live camera */}
      {mode === 'practice' &&
        practiceTargets.map((target) => {
          const sig = SLOT_SIGNATURES[target.slotIndex];
          const hitNow = Date.now() - target.flashAt < 180;
          return (
            <button
              key={target.id}
              type="button"
              onClick={() => handleFire(target)}
              className="absolute flex flex-col items-center cursor-pointer z-10"
              style={{
                left: `${target.xPct}%`,
                top: `${target.yPct}%`,
                transform: `translate(-50%, -50%) scale(${hitNow ? 1.15 : 1 + (zoom - 1) * 0.22})`,
              }}
            >
              <div
                className="w-14 h-20 rounded-xl border-4 flex flex-col items-center justify-center shadow-xl"
                style={{
                  backgroundColor: hitNow ? '#ffffff' : isEnemyRed ? '#ef4444' : '#0ea5e9',
                  borderColor: sig.accentHex,
                }}
              >
                <span className="font-mono-tabular text-[11px] font-bold text-black bg-white/90 px-1.5 py-0.5 rounded">
                  P{target.playerNumber}
                </span>
                <span className="font-mono-tabular text-[11px] font-bold text-white mt-1">
                  {target.hp}
                </span>
              </div>
            </button>
          );
        })}

      {/* TOP SCOREBOARD BAR — inset slightly so all 4 glowing Player Frame bars stay 100% clear */}
      <header className="absolute top-4 sm:top-[1.125rem] inset-x-0 z-20 px-5 sm:px-6 flex items-center justify-between gap-1.5 sm:gap-2">
        <div className="flex items-center gap-1.5 sm:gap-3 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-xl bg-[#05070e]/75 backdrop-blur-sm border border-white/[0.12] shrink-0">
          <span className="font-display text-xl sm:text-2xl font-bold font-mono-tabular text-red-400 leading-none">
            {redScore}
          </span>
          <div className="px-2 sm:px-2.5 border-x border-white/[0.12] text-center">
            <div className="font-mono-tabular text-xs sm:text-sm font-bold text-white leading-tight">
              {mode === 'practice' ? 'Practice' : formatClock(matchLeftMs)}
            </div>
            <div className="text-[10px] text-slate-400 font-mono-tabular leading-tight whitespace-nowrap">
              P{me.playerNumber} · {me.kills}K/{me.deaths}D
            </div>
          </div>
          <span className="font-display text-xl sm:text-2xl font-bold font-mono-tabular text-sky-400 leading-none">
            {blueScore}
          </span>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit full screen' : 'Enter full screen'}
            className="min-h-[36px] min-w-[36px] sm:min-h-[40px] sm:min-w-[40px] flex items-center justify-center rounded-xl bg-[#05070e]/75 border border-white/[0.15] text-white cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => {
              if (editLayout) saveButtonLayout(layout);
              setEditLayout((prev) => !prev);
            }}
            className={`min-h-[36px] sm:min-h-[40px] px-2 sm:px-2.5 rounded-xl border text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              editLayout
                ? 'bg-amber-400 text-slate-950 border-amber-300'
                : 'bg-[#05070e]/75 text-white border-white/[0.15]'
            }`}
          >
            <Move className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{editLayout ? 'Save' : 'Edit'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            className="min-h-[36px] min-w-[36px] sm:min-h-[40px] sm:min-w-[40px] flex items-center justify-center rounded-xl bg-[#05070e]/75 border border-white/[0.15] text-white cursor-pointer"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={onExit}
            aria-label="Leave match"
            className="min-h-[36px] min-w-[36px] sm:min-h-[40px] sm:min-w-[40px] flex items-center justify-center rounded-xl bg-[#05070e]/75 border border-white/[0.15] text-white cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Edit Layout Helper Banner */}
      {editLayout && (
        <div className="absolute top-16 inset-x-0 z-30 flex justify-center px-4">
          <div className="flex items-center gap-3 px-4 py-2 rounded-xl bg-amber-400 text-slate-950 text-xs font-semibold shadow-lg">
            <span>Drag FIRE, 2X, RELOAD, and POWER anywhere. Saved automatically.</span>
            <button
              type="button"
              onClick={() => {
                setLayout(DEFAULT_BUTTON_LAYOUT);
                saveButtonLayout(DEFAULT_BUTTON_LAYOUT);
              }}
              className="underline cursor-pointer whitespace-nowrap"
            >
              Reset
            </button>
          </div>
        </div>
      )}

      {/* Kill-Only Live Notification Feed */}
      {mode === 'multiplayer' && !editLayout && (() => {
        const killEvents = events.filter((e) => e.eventType === 'ko').slice(0, 3);
        if (killEvents.length === 0) return null;
        return (
          <div className="absolute top-16 right-3 sm:right-5 z-10 flex flex-col items-end gap-1 pointer-events-none max-w-[220px]">
            {killEvents.map((e) => (
              <div
                key={e.id}
                className="px-2.5 py-1 rounded-lg bg-[#05070e]/80 text-[11px] font-medium text-white truncate max-w-full"
              >
                <span className={e.actorTeam === 'red' ? 'text-red-400' : 'text-sky-400'}>
                  {e.actorName}
                </span>
                <span className="mx-1 text-amber-300 font-semibold">KO</span>
                <span className={e.targetTeam === 'red' ? 'text-red-300' : 'text-sky-300'}>
                  {e.targetName}
                </span>
              </div>
            ))}
          </div>
        );
      })()}

      {/* Top-Left Compact HP Bar */}
      <div className="absolute top-[4.5rem] landscape:top-[4rem] left-5 sm:left-6 z-20 flex flex-col gap-2 w-40 sm:w-48">
        <div className="px-3 py-2 rounded-xl bg-[#05070e]/75 backdrop-blur-sm border border-white/[0.12]">
          <div className="flex items-baseline justify-between gap-2 mb-1">
            <span className="text-[11px] text-slate-300 font-medium truncate">
              {shielded ? `Shield ${shieldLeftSec}s` : `HP`}
            </span>
            <span className={`font-mono-tabular text-xs font-bold ${me.hp <= 100 ? 'text-red-400' : 'text-white'}`}>
              {me.hp}/{me.maxHp}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-150 ${
                shielded ? 'bg-cyan-400' : me.hp <= 100 ? 'bg-red-500' : me.team === 'red' ? 'bg-red-400' : 'bg-sky-400'
              }`}
              style={{ width: `${hpPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* CENTER OPTICAL RETICLE */}
      <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center z-10">
        <div
          key={`ret-${recoilStamp}`}
          className={`relative flex items-center justify-center ${recoilStamp > 0 ? 'animate-recoil' : ''}`}
          style={{ width: reticleSize, height: reticleSize }}
        >
          <svg viewBox="0 0 100 100" className="w-full h-full overflow-visible drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)]">
            <circle
              cx="50"
              cy="50"
              r={zoom > 1.05 ? 46 : 42}
              fill="none"
              stroke={targetAccent}
              strokeOpacity={zoom > 1.05 ? 0.85 : isTargetLocked ? 0.75 : 0.35}
              strokeWidth={zoom > 1.05 ? 1.8 : 1.2}
              strokeDasharray={zoom > 1.05 ? 'none' : '6 6'}
            />
            <path
              d="M8 28 L8 8 L28 8 M72 8 L92 8 L92 28 M92 72 L92 92 L72 92 M28 92 L8 92 L8 72"
              fill="none"
              stroke={targetAccent}
              strokeWidth={isTargetLocked ? 4.5 : 2.6}
            />
            <circle cx="50" cy="50" r={isTargetLocked ? 4 : 2.5} fill={targetAccent} />
            <line x1="50" y1="24" x2="50" y2="39" stroke={targetAccent} strokeWidth="2.2" />
            <line x1="50" y1="61" x2="50" y2="76" stroke={targetAccent} strokeWidth="2.2" />
            <line x1="24" y1="50" x2="39" y2="50" stroke={targetAccent} strokeWidth="2.2" />
            <line x1="61" y1="50" x2="76" y2="50" stroke={targetAccent} strokeWidth="2.2" />
          </svg>

          {hitmarkerStamp > 0 && (
            <svg key={`hm-${hitmarkerStamp}`} viewBox="0 0 100 100" className="absolute inset-0 w-full h-full animate-hitmarker">
              <line x1="28" y1="28" x2="42" y2="42" stroke={hitmarkerKilled ? '#ef4444' : '#facc15'} strokeWidth="5" strokeLinecap="round" />
              <line x1="72" y1="28" x2="58" y2="42" stroke={hitmarkerKilled ? '#ef4444' : '#facc15'} strokeWidth="5" strokeLinecap="round" />
              <line x1="28" y1="72" x2="42" y2="58" stroke={hitmarkerKilled ? '#ef4444' : '#facc15'} strokeWidth="5" strokeLinecap="round" />
              <line x1="72" y1="72" x2="58" y2="58" stroke={hitmarkerKilled ? '#ef4444' : '#facc15'} strokeWidth="5" strokeLinecap="round" />
            </svg>
          )}
        </div>

        <div className="mt-3 h-7 flex items-center justify-center">
          {hitBanner ? (
            <span className="px-3 py-1 rounded-lg bg-amber-400 text-slate-950 text-xs font-bold font-mono-tabular">
              {hitBanner}
            </span>
          ) : damageBanner ? (
            <span className="px-3 py-1 rounded-lg bg-red-600 text-white text-xs font-bold font-mono-tabular">
              {damageBanner}
            </span>
          ) : null}
        </div>
      </div>

      {/* Zoom Slider Popover (opened inside the Zoom button) */}
      {zoomMenuOpen && !editLayout && !isCountdown && (
        <div className="fixed inset-x-0 bottom-28 landscape:bottom-6 z-30 flex justify-center px-4">
          <div className="flex flex-col gap-2.5 p-3 rounded-2xl bg-[#0d111d]/95 border border-sky-400/50 shadow-2xl w-[260px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-200">Camera Zoom</span>
              <span className="font-mono-tabular text-xs font-bold text-sky-300">
                {zoom.toFixed(1)}×
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono-tabular text-[10px] font-bold text-slate-400">1×</span>
              <input
                type="range"
                min={1}
                max={3}
                step={0.1}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                aria-label="Camera zoom"
                className="flex-1 h-2 accent-sky-400 cursor-pointer"
              />
              <span className="font-mono-tabular text-[10px] font-bold text-slate-400">3×</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[1, 2, 3].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setZoom(preset)}
                  className={`min-h-[32px] rounded-lg border text-xs font-mono-tabular font-bold cursor-pointer ${
                    Math.abs(zoom - preset) < 0.06
                      ? 'bg-sky-500 border-white text-slate-950'
                      : 'bg-[#05070e] border-white/15 text-slate-200'
                  }`}
                >
                  {preset}×
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* DRAGGABLE CONTROL 1: FIRE (Tap or Hold to fire) */}
      <button
        type="button"
        {...makeDraggableProps('fire')}
        onPointerDown={(e) => {
          if (editLayout) {
            makeDraggableProps('fire').onPointerDown(e);
            return;
          }
          e.preventDefault();
          startHoldFire();
        }}
        onPointerUp={() => {
          if (!editLayout) stopHoldFire();
        }}
        onPointerCancel={stopHoldFire}
        onPointerLeave={stopHoldFire}
        onContextMenu={(e) => e.preventDefault()}
        disabled={!editLayout && (isCountdown || !me.alive)}
        className={`absolute z-20 w-20 h-20 sm:w-22 sm:h-22 rounded-full flex flex-col items-center justify-center border-4 shadow-2xl transition-transform select-none disabled:opacity-45 ${
          isHoldingFire ? 'scale-92 ring-4 ring-amber-300/70' : 'active:scale-92'
        } ${
          editLayout ? 'ring-2 ring-amber-400 cursor-grab active:cursor-grabbing' : 'cursor-pointer'
        } ${
          isTargetLocked
            ? 'bg-red-600 border-amber-300 text-white'
            : me.team === 'red'
              ? 'bg-red-600/90 border-white/80 text-white'
              : 'bg-sky-600/90 border-white/80 text-white'
        }`}
      >
        <Crosshair className="w-7 h-7" />
        <span className="font-display text-xs font-bold tracking-wider mt-0.5">
          {isHoldingFire ? 'FIRING' : 'FIRE'}
        </span>
      </button>

      {/* DRAGGABLE CONTROL 2: RELOAD */}
      <button
        type="button"
        {...makeDraggableProps('reload')}
        onClick={() => {
          if (!editLayout) triggerReload();
        }}
        className={`absolute z-20 min-w-[68px] h-14 px-3 rounded-2xl bg-[#05070e]/85 border border-white/25 flex flex-col items-center justify-center text-white shadow-xl ${
          editLayout ? 'ring-2 ring-amber-400 cursor-grab' : 'cursor-pointer'
        }`}
      >
        {isReloading ? (
          <div className="flex items-center gap-1 text-amber-400 text-xs font-mono-tabular">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span>{reloadLeftSec}s</span>
          </div>
        ) : (
          <>
            <span className="font-mono-tabular text-sm font-bold leading-none">
              {localAmmo}/{maxAmmo}
            </span>
            <span className="text-[10px] text-slate-300 mt-0.5">RELOAD</span>
          </>
        )}
      </button>

      {/* DRAGGABLE CONTROL 3: ZOOM (opens 1×–3× slider inside) */}
      <button
        type="button"
        {...makeDraggableProps('scope')}
        onClick={() => {
          if (editLayout) return;
          setPowerMenuOpen(false);
          setZoomMenuOpen((o) => !o);
        }}
        className={`absolute z-20 w-16 h-12 rounded-xl border flex flex-col items-center justify-center shadow-xl ${
          editLayout ? 'ring-2 ring-amber-400 cursor-grab' : 'cursor-pointer'
        } ${
          zoomMenuOpen || zoom > 1.05
            ? 'bg-sky-500 border-white text-slate-950 font-bold'
            : 'bg-[#05070e]/85 border-white/25 text-white'
        }`}
      >
        <ZoomIn className="w-4 h-4" />
        <span className="text-[10px] font-bold font-mono-tabular leading-none mt-0.5">
          {zoom.toFixed(1)}×
        </span>
      </button>

      {/* DRAGGABLE CONTROL 4: POWER (Unlocks at 5 kills!) */}
      <button
        type="button"
        {...makeDraggableProps('power')}
        onClick={() => {
          if (editLayout) return;
          if (me.powerCharges > 0) {
            setZoomMenuOpen(false);
            setPowerMenuOpen((o) => !o);
          }
        }}
        className={`absolute z-20 min-w-[74px] h-14 px-3 rounded-2xl border flex flex-col items-center justify-center shadow-xl ${
          editLayout ? 'ring-2 ring-amber-400 cursor-grab' : 'cursor-pointer'
        } ${
          me.powerCharges > 0
            ? 'bg-amber-400 border-white text-slate-950 font-bold'
            : 'bg-[#05070e]/85 border-white/20 text-slate-400'
        }`}
      >
        <Zap className="w-4 h-4" />
        <span className="text-[10px] font-bold font-mono-tabular mt-0.5">
          {me.powerCharges > 0 ? `POWER ×${me.powerCharges}` : `PWR ${me.kills % KILLS_PER_POWER}/${KILLS_PER_POWER}`}
        </span>
      </button>

      {/* Power-up choice popover (+150 HP vs 10s Shield) */}
      {powerMenuOpen && me.powerCharges > 0 && !editLayout && (
        <div className="fixed inset-x-0 bottom-28 landscape:bottom-6 z-30 flex justify-center px-4">
          <div className="flex items-center gap-2.5 p-2.5 rounded-2xl bg-[#0d111d]/95 border border-amber-400/50 shadow-2xl">
            <button
              type="button"
              onClick={() => usePower('heal')}
              className="min-h-[48px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-2 cursor-pointer"
            >
              <Heart className="w-4 h-4" />
              <span>+{POWER_HEAL_AMOUNT} HP</span>
            </button>
            <button
              type="button"
              onClick={() => usePower('shield')}
              className="min-h-[48px] px-4 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-2 cursor-pointer"
            >
              <Shield className="w-4 h-4" />
              <span>10s Shield</span>
            </button>
          </div>
        </div>
      )}

      {/* Countdown Overlay */}
      {isCountdown && (
        <div className="absolute inset-0 z-30 bg-black/55 backdrop-blur-[2px] flex flex-col items-center justify-center text-center">
          <p className="text-sm text-slate-200 mb-2">Match starting</p>
          <div className="font-display text-8xl font-bold font-mono-tabular text-white">
            {countdownSec}
          </div>
          <p className="mt-4 text-xs text-slate-300 max-w-xs px-6">
            Aim at {isEnemyRed ? 'Red Team' : 'Blue Team'} blinking beacons to score hits
          </p>
        </div>
      )}

      {/* Single 5-Second Elimination Overlay — camera stays visible underneath */}
      {showDeathOverlay && !isCountdown && (
        <div className="absolute inset-0 z-30 bg-red-950/35 backdrop-blur-[1px] flex flex-col items-center justify-center text-center px-6 pointer-events-none">
          <div className="px-7 py-6 rounded-2xl bg-[#05070e]/80 border border-red-500/45 shadow-2xl">
            <h2 className="font-display text-5xl font-bold text-red-400 leading-none">
              Eliminated
            </h2>
            <p className="mt-2.5 font-display text-6xl font-bold font-mono-tabular text-white leading-none">
              {respawnLeftSec}s
            </p>
            <p className="mt-2 text-xs text-slate-300">
              Returning to action automatically
            </p>
            {killsToNextPower > 0 && (
              <p className="mt-1 text-[11px] text-slate-400 font-mono-tabular">
                {killsToNextPower} kill{killsToNextPower === 1 ? '' : 's'} until next power-up
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
