import { useEffect, useState } from 'react';
import { Camera, Shield } from 'lucide-react';
import { SLOT_SIGNATURES, type RoomPlayer } from '../types/game';

interface BeaconOverlayProps {
  me: RoomPlayer;
  respawnSecondsLeft: number;
  lastHitStamp: number;
  lastHitLabel: string | null;
  onExitBeacon: () => void;
}

/**
 * Unique blinking team-colored beacon screen so opposing phones' rear cameras
 * can identify both team color (Red vs Blue) and unique slot rhythm (P1-P8).
 */
export function BeaconOverlay({
  me,
  respawnSecondsLeft,
  lastHitStamp,
  lastHitLabel,
  onExitBeacon,
}: BeaconOverlayProps) {
  const isRed = me.team === 'red';
  const sig = SLOT_SIGNATURES[me.slotIndex] ?? SLOT_SIGNATURES[0];
  const [blinkOn, setBlinkOn] = useState(true);
  const [shaking, setShaking] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [deathUntilMs, setDeathUntilMs] = useState(0);
  const [wasAlive, setWasAlive] = useState(me.alive);

  useEffect(() => {
    if (wasAlive && !me.alive) {
      setDeathUntilMs(Date.now() + 5000);
    } else if (!wasAlive && me.alive) {
      setDeathUntilMs(0);
    }
    setWasAlive(me.alive);
  }, [me.alive, wasAlive]);

  useEffect(() => {
    if (lastHitStamp === 0) return;
    setShaking(true);
    const t = window.setTimeout(() => setShaking(false), 300);
    return () => window.clearTimeout(t);
  }, [lastHitStamp]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setBlinkOn((prev) => !prev);
      setNowMs(Date.now());
    }, sig.blinkMs / 2);
    return () => window.clearInterval(id);
  }, [sig.blinkMs]);

  const shielded = me.shieldUntilMs > nowMs;
  const shieldLeft = shielded ? Math.ceil((me.shieldUntilMs - nowMs) / 1000) : 0;
  const activeHex = isRed ? (blinkOn ? '#ff1f38' : '#b80f24') : blinkOn ? '#00b7ff' : '#0068a8';
  const hpPercent = Math.max(0, Math.min(100, (me.hp / me.maxHp) * 100));
  const showDeathOverlay = !me.alive && deathUntilMs > nowMs;
  const deathCountdown = showDeathOverlay
    ? Math.max(1, Math.min(5, Math.ceil((deathUntilMs - nowMs) / 1000)))
    : respawnSecondsLeft;

  return (
    <div
      className={`fixed inset-0 w-screen h-[100dvh] z-50 flex flex-col justify-between p-5 select-none transition-colors duration-100 ${
        shaking ? 'animate-screen-shake' : ''
      }`}
      style={{
        backgroundColor: activeHex,
        border: `16px solid ${shielded ? '#38bdf8' : sig.accentHex}`,
      }}
    >
      {lastHitStamp > 0 && (
        <div
          key={`flash-${lastHitStamp}`}
          className="fixed inset-0 pointer-events-none bg-white animate-hit-flash"
        />
      )}

      {/* Corner marker & Player ID */}
      <div className="flex items-center justify-between gap-3">
        <div className="bg-[#05070e]/90 border border-white/20 px-4 py-2 rounded-xl text-white">
          <div className="text-xs text-white/80 font-mono-tabular">
            Player {me.playerNumber} · {isRed ? 'Red Team' : 'Blue Team'} · Tag {sig.accentName}
          </div>
          <div className="font-display text-2xl font-bold tracking-wide leading-tight">
            {me.name}
          </div>
        </div>

        <div
          className="w-16 h-16 rounded-2xl border-4 border-black/85 shadow-lg flex items-center justify-center font-display text-2xl font-bold text-black"
          style={{ backgroundColor: sig.accentHex }}
        >
          P{me.playerNumber}
        </div>
      </div>

      {/* Center orbital blinking core */}
      <div className="flex flex-col items-center justify-center text-center my-auto relative">
        <div className="flex flex-col items-center">
          <div
            className={`w-56 h-56 sm:w-64 sm:h-64 rounded-full border-[12px] flex items-center justify-center transition-transform duration-150 ${
              blinkOn ? 'scale-105 border-white' : 'scale-95 border-black/75'
            } ${shielded ? 'ring-8 ring-cyan-300/80' : ''}`}
            style={{ backgroundColor: 'rgba(5, 7, 14, 0.35)' }}
          >
            <div className="w-36 h-36 rounded-full border-[8px] border-dashed border-white flex flex-col items-center justify-center bg-[#05070e]/65">
              <span className="font-display text-5xl font-bold text-white font-mono-tabular leading-none">
                {me.hp}
              </span>
              <span className="text-[11px] font-mono-tabular text-white/75 mt-1">
                /{me.maxHp} HP
              </span>
            </div>
          </div>

          {shielded && (
            <div className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-cyan-400 text-slate-950 text-xs font-bold font-mono-tabular">
              <Shield className="w-3.5 h-3.5" />
              <span>Shield active · {shieldLeft}s</span>
            </div>
          )}

          <p className="mt-4 px-4 py-1.5 rounded-lg bg-[#05070e]/85 text-white text-sm font-semibold">
            {lastHitLabel ?? `Blinking Beacon P${me.playerNumber} (${(sig.blinkMs / 1000).toFixed(2)}s)`}
          </p>
        </div>

        {showDeathOverlay && (
          <div className="fixed inset-0 z-40 bg-red-950/35 backdrop-blur-[1px] flex items-center justify-center px-6 pointer-events-none">
            <div className="px-6 py-7 rounded-2xl bg-[#05070e]/85 border border-red-500/45 text-white max-w-xs w-full text-center shadow-2xl">
              <div className="font-display text-5xl font-bold tracking-wide text-red-400 leading-none">
                Eliminated
              </div>
              <p className="mt-2.5 font-display text-6xl font-bold font-mono-tabular text-white leading-none">
                {deathCountdown}s
              </p>
              <p className="mt-2 text-xs text-slate-300">
                Returning to action automatically
              </p>
            </div>
          </div>
        )}

        <div className="mt-6 w-full max-w-xs h-5 rounded-full bg-black/70 p-1 border border-white/25">
          <div
            className="h-full rounded-full bg-white transition-all duration-150"
            style={{ width: `${hpPercent}%` }}
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 pb-safe">
        <div
          className="w-12 h-12 rounded-xl border-4 border-black/80 shrink-0"
          style={{ backgroundColor: sig.accentHex }}
          aria-hidden="true"
        />
        <button
          type="button"
          onClick={onExitBeacon}
          className="flex-1 h-14 rounded-2xl bg-[#05070e]/90 hover:bg-black border border-white/20 text-white font-semibold text-sm flex items-center justify-center gap-2.5 cursor-pointer"
        >
          <Camera className="w-5 h-5" />
          <span>Back to Camera View</span>
        </button>
        <div
          className="w-12 h-12 rounded-xl border-4 border-black/80 shrink-0"
          style={{ backgroundColor: sig.accentHex }}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
