import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Maximize2, RotateCw } from 'lucide-react';
import { LobbyScreen } from './components/LobbyScreen';
import { CameraShooterHUD } from './components/CameraShooterHUD';
import { ResultsScreen } from './components/ResultsScreen';
import { soundEngine } from './lib/audio';
import {
  useRealtimeRoom,
  type IncomingHitNotice,
  type ShotFeedback,
} from './lib/useRealtimeRoom';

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

function lockLandscapeOrientation() {
  const ori = screen.orientation as
    | (ScreenOrientation & { lock?: (o: string) => Promise<void> })
    | undefined;
  if (typeof ori?.lock === 'function') {
    void ori.lock('landscape').catch(() => {
      // Fallback for stricter orientation enums
      void ori.lock?.('landscape-primary')?.catch(() => {});
    });
  }
}

async function enterFullscreenLandscape(): Promise<void> {
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  try {
    if (!document.fullscreenElement) {
      if (typeof el.requestFullscreen === 'function') {
        try {
          await el.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
        } catch {
          await el.requestFullscreen();
        }
      } else if (typeof el.webkitRequestFullscreen === 'function') {
        await Promise.resolve(el.webkitRequestFullscreen());
      }
    }
  } catch {
    // Browser may require a direct user gesture for fullscreen
  }
  lockLandscapeOrientation();
}

function isPortraitPhoneViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window.innerWidth;
  const h = window.innerHeight;
  const isTouch =
    window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window;
  return h > w && (isTouch || w <= 768);
}

function LightairApp() {
  const [muted, setMuted] = useState(false);
  const [isPortraitMobile, setIsPortraitMobile] = useState<boolean>(() =>
    isPortraitPhoneViewport()
  );
  const [portraitGateDismissed, setPortraitGateDismissed] = useState(false);

  const [lastIncomingHit, setLastIncomingHit] = useState<IncomingHitNotice | null>(null);
  const [lastShotFeedback, setLastShotFeedback] = useState<ShotFeedback | null>(null);
  const lastCountdownSecRef = useRef<number | null>(null);

  const initialRoomCode = useMemo(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    } catch {
      return '';
    }
  }, []);

  // Enter fullscreen + lock landscape right from startup, and track portrait/landscape changes
  useEffect(() => {
    const syncOrientation = () => {
      const portrait = isPortraitPhoneViewport();
      setIsPortraitMobile(portrait);
      if (!portrait) {
        setPortraitGateDismissed(false);
      }
    };

    const onFullscreenChange = () => {
      if (document.fullscreenElement) {
        lockLandscapeOrientation();
      }
      syncOrientation();
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && document.fullscreenElement) {
        lockLandscapeOrientation();
      }
    };

    // Attempt immediately on load (succeeds in PWAs / WebViews / standalone launches)
    void enterFullscreenLandscape();

    let firstGestureDone = false;
    const onFirstInteraction = () => {
      if (firstGestureDone) return;
      firstGestureDone = true;
      void enterFullscreenLandscape();
    };

    window.addEventListener('resize', syncOrientation);
    window.addEventListener('orientationchange', syncOrientation);
    window.addEventListener('pointerdown', onFirstInteraction, true);
    window.addEventListener('click', onFirstInteraction, true);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('resize', syncOrientation);
      window.removeEventListener('orientationchange', syncOrientation);
      window.removeEventListener('pointerdown', onFirstInteraction, true);
      window.removeEventListener('click', onFirstInteraction, true);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const handleActivateHorizontalFullscreen = useCallback(() => {
    soundEngine.unlock();
    void enterFullscreenLandscape().finally(() => {
      // Allow immediate play even on browsers (e.g. iOS Safari) that ignore orientation.lock()
      window.setTimeout(() => {
        if (isPortraitPhoneViewport()) {
          setPortraitGateDismissed(true);
        }
      }, 280);
    });
  }, []);

  const handleIncomingHit = useCallback((notice: IncomingHitNotice) => {
    soundEngine.playTakeDamage(notice.eliminated);
    setLastIncomingHit(notice);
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

  const handleToggleMute = useCallback(() => {
    soundEngine.unlock();
    setMuted((prev) => {
      const next = !prev;
      soundEngine.setMuted(next);
      return next;
    });
  }, []);

  const showPortraitGate = isPortraitMobile && !portraitGateDismissed;

  let content: ReactNode;
  if (rt.room && rt.room.phase === 'ended') {
    content = (
      <ResultsScreen
        room={rt.room}
        players={rt.players}
        myUid={rt.myUid}
        onBackToLobby={() => rt.resetToLobby()}
        onLeave={() => rt.leaveRoom()}
      />
    );
  } else if (rt.room && me && (rt.room.phase === 'countdown' || rt.room.phase === 'active')) {
    content = (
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
        onExit={() => rt.leaveRoom()}
      />
    );
  } else {
    content = (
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
          void enterFullscreenLandscape();
          rt.createRoom(name, team, settings);
        }}
        onJoinRoom={(code, name, team) => {
          soundEngine.unlock();
          void enterFullscreenLandscape();
          rt.joinRoom(code, name, team);
        }}
        onToggleReady={(ready) => rt.toggleReady(ready)}
        onSwitchTeam={(team, slotIndex) => rt.switchTeam(team, slotIndex)}
        onUpdateSettings={(patch) => rt.updateSettings(patch)}
        onTransferHost={(newHostUid) => rt.transferHost(newHostUid)}
        onStartMatch={() => {
          soundEngine.unlock();
          void enterFullscreenLandscape();
          rt.startMatch();
        }}
        onLeaveRoom={() => rt.leaveRoom()}
        onClearError={rt.clearError}
      />
    );
  }

  return (
    <>
      {content}
      {showPortraitGate && (
        <button
          type="button"
          onClick={handleActivateHorizontalFullscreen}
          className="fixed inset-0 z-[100] h-[100dvh] w-screen starfield-bg text-[#eef2f7] flex flex-col items-center justify-center gap-6 px-6 text-center cursor-pointer"
        >
          <div className="w-20 h-20 rounded-2xl bg-sky-500/15 border border-sky-400/40 flex items-center justify-center">
            <RotateCw className="w-10 h-10 text-sky-400" />
          </div>
          <div className="space-y-2 max-w-xs">
            <h1 className="font-display text-4xl font-bold tracking-wider text-white">
              Light Air War
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              Tap anywhere to open automatically in horizontal full screen.
            </p>
          </div>
          <div className="inline-flex items-center gap-2.5 min-h-[52px] px-7 rounded-2xl bg-red-600 text-white font-semibold text-base shadow-lg">
            <Maximize2 className="w-5 h-5" />
            <span>Start Horizontal Full Screen</span>
          </div>
        </button>
      )}
    </>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <LightairApp />
    </AppErrorBoundary>
  );
}
