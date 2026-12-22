import { useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  Crosshair,
  Crown,
  LogOut,
  Shield,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  AMMO_OPTIONS,
  DURATION_OPTIONS,
  MAX_TEAM_SIZE,
  MIN_PLAYERS_TO_START,
  RELOAD_OPTIONS,
  RESPAWN_SECONDS,
  SLOT_SIGNATURES,
  STARTING_HP,
  type AmmoOption,
  type DurationOption,
  type MatchSettings,
  type ReloadOption,
  type RoomDoc,
  type RoomPlayer,
  type TeamId,
} from '../types/game';

const HERO_IMAGE = '/src/assets/images/space_arena_banner_1797943960079.jpg';

interface LobbyScreenProps {
  connected: boolean;
  myUid: string | null;
  room: RoomDoc | null;
  players: RoomPlayer[];
  busy: boolean;
  error: string | null;
  initialRoomCode: string;
  muted: boolean;
  onToggleMute: () => void;
  onCreateRoom: (name: string, team: TeamId, settings: MatchSettings) => void;
  onJoinRoom: (roomCode: string, name: string, team: TeamId) => void;
  onToggleReady: (ready: boolean) => void;
  onSwitchTeam: (team: TeamId, slotIndex?: number) => void;
  onUpdateSettings: (patch: Partial<MatchSettings>) => void;
  onTransferHost: (newHostUid: string) => void;
  onStartMatch: () => void;
  onLeaveRoom: () => void;
  onClearError: () => void;
}

export function LobbyScreen({
  connected,
  myUid,
  room,
  players,
  busy,
  error,
  initialRoomCode,
  muted,
  onToggleMute,
  onCreateRoom,
  onJoinRoom,
  onToggleReady,
  onSwitchTeam,
  onUpdateSettings,
  onTransferHost,
  onStartMatch,
  onLeaveRoom,
  onClearError,
}: LobbyScreenProps) {
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem('lightair_callsign') || '';
    } catch {
      return '';
    }
  });
  const [joinCode, setJoinCode] = useState(initialRoomCode);
  const [selectedTeam, setSelectedTeam] = useState<TeamId>('red');
  const [settings, setSettings] = useState<MatchSettings>({
    durationMin: 3,
    maxAmmo: 20,
    reloadSec: 2,
  });
  const [copied, setCopied] = useState(false);

  const me = myUid ? players.find((p) => p.uid === myUid) : undefined;
  const isHost = Boolean(room && myUid && room.hostUid === myUid);
  const allReady = players.length >= MIN_PLAYERS_TO_START && players.every((p) => p.ready);

  const persistName = (value: string) => {
    setName(value);
    try {
      localStorage.setItem('lightair_callsign', value);
    } catch {
      // Ignore storage error
    }
  };

  const handleCopyInvite = async () => {
    if (!room) return;
    const url = `${window.location.origin}${window.location.pathname}?room=${room.roomCode}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const redPlayers = players.filter((p) => p.team === 'red');
  const bluePlayers = players.filter((p) => p.team === 'blue');

  const activeSettings: MatchSettings = room
    ? {
        durationMin: room.durationMin,
        maxAmmo: room.maxAmmo,
        reloadSec: room.reloadSec,
      }
    : settings;

  const updateSetting = (patch: Partial<MatchSettings>) => {
    if (room && isHost) {
      onUpdateSettings(patch);
    } else if (!room) {
      setSettings((prev) => ({ ...prev, ...patch }));
    }
  };

  return (
    <div className="h-[100dvh] lg:min-h-[100dvh] lg:h-auto starfield-bg text-[#eef2f7] flex flex-col overflow-hidden lg:overflow-visible pl-safe pr-safe">
      {/* Compact single-row header fitted for phone screens; shows room join code when in a room */}
      <header className="relative flex items-center justify-center px-3 sm:px-8 h-12 landscape:h-10 sm:h-14 border-b border-white/[0.08] bg-[#05070e]/85 backdrop-blur-md shrink-0">
        {room && me ? (
          <div className="w-full flex items-center justify-between gap-2 min-w-0">
            <div className="hidden sm:block font-display text-lg sm:text-2xl font-bold tracking-wider text-white whitespace-nowrap truncate shrink-0">
              Light Air War
            </div>
            <div className="flex items-center gap-2 sm:gap-2.5 mx-auto sm:mx-0 min-w-0">
              <span className="text-[11px] sm:text-xs font-medium text-slate-400 uppercase tracking-wider shrink-0">
                Code
              </span>
              <span className="font-display font-mono-tabular text-xl landscape:text-lg sm:text-2xl font-bold tracking-[0.18em] text-amber-300 leading-none select-all">
                {room.roomCode}
              </span>
              <button
                type="button"
                onClick={handleCopyInvite}
                className="inline-flex items-center gap-1 min-h-[30px] landscape:min-h-[28px] sm:min-h-[34px] px-2.5 rounded-lg bg-white/[0.1] hover:bg-white/[0.18] text-[11px] sm:text-xs font-medium text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? 'Unmute audio' : 'Mute audio'}
              className="min-h-[36px] min-w-[36px] landscape:min-h-[30px] landscape:min-w-[30px] sm:min-h-[42px] sm:min-w-[42px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
            >
              {muted ? <VolumeX className="w-4 h-4 sm:w-5 sm:h-5" /> : <Volume2 className="w-4 h-4 sm:w-5 sm:h-5" />}
            </button>
          </div>
        ) : (
          <>
            <div className="font-display text-xl landscape:text-lg sm:text-2xl font-bold tracking-wider text-white whitespace-nowrap truncate text-center px-10">
              Light Air War
            </div>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? 'Unmute audio' : 'Mute audio'}
              className="absolute right-3 sm:right-8 min-h-[38px] min-w-[38px] landscape:min-h-[32px] landscape:min-w-[32px] sm:min-h-[44px] sm:min-w-[44px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
            >
              {muted ? <VolumeX className="w-4 h-4 sm:w-5 sm:h-5" /> : <Volume2 className="w-4 h-4 sm:w-5 sm:h-5" />}
            </button>
          </>
        )}
      </header>

      <main className="flex-1 min-h-0 w-full max-w-6xl mx-auto px-3 sm:px-8 py-2.5 landscape:py-2 sm:py-6 flex flex-col justify-center overflow-y-auto lg:overflow-visible">
        {error && (
          <div
            role="alert"
            className="mb-5 flex items-center justify-between gap-4 px-4 py-3 rounded-xl bg-red-500/12 border border-red-500/35 text-sm text-red-200"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={onClearError}
              className="text-xs font-medium text-red-100 underline underline-offset-2 whitespace-nowrap cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* ACTIVE MULTIPLAYER ROOM LOBBY */}
        {room && me ? (
          <div className="space-y-2 landscape:space-y-1.5 sm:space-y-5">
            {/* 4v4 Team Rosters with Unique Player IDs (Player 1 – Player 8) */}
            <div className="grid grid-cols-2 gap-2 sm:gap-5 items-stretch">
              {(['red', 'blue'] as TeamId[]).map((teamId) => {
                const squad = teamId === 'red' ? redPlayers : bluePlayers;
                const isRed = teamId === 'red';
                const onThisTeam = me.team === teamId;
                const isFull = squad.length >= MAX_TEAM_SIZE && !onThisTeam;

                return (
                  <section
                    key={teamId}
                    className="rounded-xl sm:rounded-2xl bg-[#0d111d]/90 border border-white/[0.1] backdrop-blur-sm p-2.5 sm:p-5 flex flex-col min-w-0"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-3 pb-2 sm:pb-3.5 mb-2 sm:mb-3.5 border-b border-white/[0.07]">
                      <div className="min-w-0">
                        <h2
                          className={`font-display text-base sm:text-2xl font-bold tracking-wide truncate ${
                            isRed ? 'text-red-400' : 'text-sky-400'
                          }`}
                        >
                          {isRed ? 'Red (Solar)' : 'Blue (Nova)'}
                        </h2>
                        <p className="text-[10px] sm:text-xs text-slate-400 font-mono-tabular">
                          {squad.length}/{MAX_TEAM_SIZE} · {isRed ? 'P1–4' : 'P5–8'}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={onThisTeam || isFull}
                        onClick={() => onSwitchTeam(teamId)}
                        className={`min-h-[28px] sm:min-h-[40px] px-2 sm:px-4 rounded-lg text-[10px] sm:text-xs font-semibold transition-colors whitespace-nowrap ${
                          onThisTeam
                            ? isRed
                              ? 'bg-red-500/20 text-red-300 cursor-default'
                              : 'bg-sky-500/20 text-sky-300 cursor-default'
                            : isFull
                              ? 'bg-white/[0.04] text-slate-500 cursor-not-allowed'
                              : 'bg-white/[0.08] hover:bg-white/[0.14] text-white cursor-pointer'
                        }`}
                      >
                        {onThisTeam ? 'Joined' : isFull ? 'Full' : 'Join'}
                      </button>
                    </div>

                    <div className="space-y-1.5 sm:space-y-2.5 flex-1">
                      {[0, 1, 2, 3].map((slot) => {
                        const p = squad.find((item) => item.slotIndex === slot);
                        const sig = SLOT_SIGNATURES[slot];
                        const slotNum = isRed ? slot + 1 : slot + 5;
                        const playerIsHost = p && p.uid === room.hostUid;

                        if (!p) {
                          return (
                            <button
                              key={slot}
                              type="button"
                              onClick={() => onSwitchTeam(teamId, slot)}
                              className={`w-full flex items-center justify-between gap-1.5 sm:gap-3 px-2 sm:px-3.5 py-1.5 sm:py-3 rounded-lg sm:rounded-xl bg-[#05070e]/75 border border-dashed border-white/[0.14] min-h-[38px] sm:min-h-[58px] min-w-0 transition-colors cursor-pointer ${
                                isRed
                                  ? 'hover:bg-red-500/15 hover:border-red-400/60'
                                  : 'hover:bg-sky-500/15 hover:border-sky-400/60'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
                                <span
                                  className="w-1.5 sm:w-2.5 h-5 sm:h-7 rounded-sm shrink-0 opacity-75"
                                  style={{ backgroundColor: sig.accentHex }}
                                  aria-hidden="true"
                                />
                                <div className="flex items-center gap-1 sm:gap-2 min-w-0">
                                  <span className="font-mono-tabular text-[10px] sm:text-xs font-bold text-slate-400 shrink-0">
                                    P{slotNum}
                                  </span>
                                  <span className="text-[11px] sm:text-sm text-slate-400 truncate">Open</span>
                                </div>
                              </div>
                              <span
                                className={`text-[10px] sm:text-xs font-semibold px-2 py-0.5 rounded-md shrink-0 ${
                                  isRed
                                    ? 'bg-red-500/20 text-red-200'
                                    : 'bg-sky-500/20 text-sky-200'
                                }`}
                              >
                                Join
                              </span>
                            </button>
                          );
                        }

                        return (
                          <div
                            key={slot}
                            className="flex items-center justify-between gap-1.5 sm:gap-3 px-2 sm:px-3.5 py-1.5 sm:py-3 rounded-lg sm:rounded-xl bg-[#05070e]/75 border border-white/[0.06] min-h-[38px] sm:min-h-[58px] min-w-0"
                          >
                            <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
                              <span
                                className="w-1.5 sm:w-2.5 h-5 sm:h-7 rounded-sm shrink-0"
                                style={{ backgroundColor: sig.accentHex }}
                                aria-hidden="true"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1 sm:gap-2 min-w-0">
                                  <span className="font-mono-tabular text-[10px] sm:text-xs font-bold text-slate-400 shrink-0">
                                    P{slotNum}
                                  </span>
                                  <span className="text-[11px] sm:text-sm font-semibold text-white truncate">
                                    {p.name}
                                  </span>
                                  {playerIsHost && (
                                    <Crown className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-amber-400 shrink-0" aria-label="Host" />
                                  )}
                                </div>
                                <div className="hidden sm:block text-xs text-slate-400">
                                  Tag {sig.accentName} · Blink {(sig.blinkMs / 1000).toFixed(2)}s
                                  {playerIsHost ? ' · Host' : ''}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                              {isHost && p.uid !== me.uid && (
                                <button
                                  type="button"
                                  onClick={() => onTransferHost(p.uid)}
                                  className="hidden sm:inline-flex min-h-[34px] px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-[11px] font-medium text-slate-200 cursor-pointer whitespace-nowrap"
                                >
                                  Make Host
                                </button>
                              )}
                              <span
                                className={`text-[10px] sm:text-xs font-semibold ${
                                  p.ready ? 'text-emerald-400' : 'text-slate-500'
                                }`}
                              >
                                {p.ready ? 'RDY' : '•••'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>

            {/* Host Configurable Match Settings */}
            <section className="rounded-xl sm:rounded-2xl bg-[#0d111d]/90 border border-white/[0.1] backdrop-blur-sm p-3 sm:p-5">
              <div className="flex items-center justify-between gap-2 mb-2 sm:mb-4">
                <h2 className="font-display text-base sm:text-xl font-bold tracking-wide text-white">Match Settings</h2>
                <span className="text-[10px] sm:text-xs text-slate-400 font-mono-tabular truncate">
                  {STARTING_HP} HP · {RESPAWN_SECONDS}s Respawn{!isHost ? ' · Host' : ''}
                </span>
              </div>

              <div className="grid grid-cols-1 landscape:grid-cols-3 md:grid-cols-3 gap-2.5 sm:gap-5">
                <div>
                  <span className="block text-[10px] sm:text-xs text-slate-400 mb-1 sm:mb-2">Duration (min)</span>
                  <div className="grid grid-cols-5 gap-1">
                    {DURATION_OPTIONS.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        disabled={!isHost}
                        onClick={() => updateSetting({ durationMin: opt as DurationOption })}
                        className={`min-h-[32px] sm:min-h-[42px] rounded-lg border text-[11px] sm:text-xs font-mono-tabular font-semibold transition-colors ${
                          activeSettings.durationMin === opt
                            ? 'bg-sky-600/25 border-sky-400 text-white'
                            : 'bg-[#05070e] border-white/[0.08] text-slate-400'
                        } ${isHost ? 'cursor-pointer hover:text-white' : 'cursor-default'}`}
                      >
                        {opt}m
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="block text-[10px] sm:text-xs text-slate-400 mb-1 sm:mb-2">Ammo</span>
                  <div className="grid grid-cols-5 gap-1">
                    {AMMO_OPTIONS.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        disabled={!isHost}
                        onClick={() => updateSetting({ maxAmmo: opt as AmmoOption })}
                        className={`min-h-[32px] sm:min-h-[42px] rounded-lg border text-[11px] sm:text-xs font-mono-tabular font-semibold transition-colors ${
                          activeSettings.maxAmmo === opt
                            ? 'bg-sky-600/25 border-sky-400 text-white'
                            : 'bg-[#05070e] border-white/[0.08] text-slate-400'
                        } ${isHost ? 'cursor-pointer hover:text-white' : 'cursor-default'}`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="block text-[10px] sm:text-xs text-slate-400 mb-1 sm:mb-2">Reload (sec)</span>
                  <div className="grid grid-cols-5 gap-1">
                    {RELOAD_OPTIONS.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        disabled={!isHost}
                        onClick={() => updateSetting({ reloadSec: opt as ReloadOption })}
                        className={`min-h-[32px] sm:min-h-[42px] rounded-lg border text-[11px] sm:text-xs font-mono-tabular font-semibold transition-colors ${
                          activeSettings.reloadSec === opt
                            ? 'bg-sky-600/25 border-sky-400 text-white'
                            : 'bg-[#05070e] border-white/[0.08] text-slate-400'
                        } ${isHost ? 'cursor-pointer hover:text-white' : 'cursor-default'}`}
                      >
                        {opt}s
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* Bottom Lobby Action Bar (Ready · Leave · Start Match) */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 landscape:pt-1.5 sm:pt-3 border-t border-white/[0.08]">
              <p className="text-[11px] sm:text-xs text-slate-300 font-mono-tabular">
                {players.length}/8 players · Min {MIN_PLAYERS_TO_START}
              </p>

              <div className="flex flex-1 sm:flex-none items-center justify-end gap-1.5 sm:gap-2.5">
                <button
                  type="button"
                  onClick={() => onToggleReady(!me.ready)}
                  title={me.ready ? 'Tap to unready' : 'Tap to mark ready'}
                  className={`flex-1 sm:flex-none min-h-[36px] landscape:min-h-[32px] sm:min-h-[44px] px-3 sm:px-5 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap border ${
                    me.ready
                      ? 'bg-emerald-600/25 border-emerald-400 text-emerald-200 hover:bg-emerald-600/35'
                      : 'bg-white/[0.08] border-white/20 text-white hover:bg-white/[0.14]'
                  }`}
                >
                  {me.ready ? 'Ready · Unready' : 'Mark Ready'}
                </button>
                <button
                  type="button"
                  onClick={onLeaveRoom}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[36px] landscape:min-h-[32px] sm:min-h-[44px] px-3 sm:px-4 rounded-xl border border-white/[0.14] text-xs sm:text-sm font-medium text-slate-300 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  <span>Leave</span>
                </button>
                {isHost && (
                  <button
                    type="button"
                    disabled={!allReady}
                    onClick={onStartMatch}
                    className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[36px] landscape:min-h-[32px] sm:min-h-[46px] px-3 sm:px-6 rounded-xl bg-red-600 hover:bg-red-500 disabled:bg-white/10 disabled:text-slate-500 text-xs sm:text-sm font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Crosshair className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                    <span>{allReady ? 'Start Match' : 'Wait Ready'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* INSTANT NO-SIGN-IN ENTRY SPLIT VIEW */
          <div className="grid grid-cols-1 landscape:grid-cols-12 lg:grid-cols-12 gap-3 landscape:gap-3 lg:gap-10 items-stretch landscape:h-full landscape:max-h-[calc(100dvh-3.5rem)] lg:max-h-none">
            <div className="landscape:col-span-5 lg:col-span-7 flex flex-col justify-between gap-4 landscape:gap-2 lg:gap-6 min-h-0">
              <div className="relative rounded-2xl overflow-hidden bg-[#0d111d] border border-white/[0.1] h-24 sm:h-36 landscape:h-full landscape:flex-1 lg:h-auto lg:flex-1 lg:min-h-[250px]">
                <img
                  src={HERO_IMAGE}
                  alt="Orbital starship combat deck overlooking a glowing crescent planet"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#05070e] via-[#05070e]/45 to-transparent" />
                <div className="absolute inset-x-0 bottom-0 p-3.5 landscape:p-3 sm:p-6 lg:p-8">
                  <p className="text-[11px] sm:text-xs font-medium text-sky-200/90 mb-0.5 lg:mb-2">
                    8-player online 4v4 · P1–P8 · No login
                  </p>
                  <h1 className="font-display text-3xl landscape:text-2xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[0.98] [text-wrap:balance] max-w-xl">
                    Lightair Space Tag
                  </h1>
                </div>
              </div>

              <div className="hidden lg:grid grid-cols-3 gap-6 text-sm">
                <div>
                  <div className="flex items-center gap-2 text-white font-semibold mb-1">
                    <Camera className="w-4 h-4 text-sky-400 shrink-0" />
                    <span>2X Scope</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Zoom in with 2X Scope to lock onto blinking enemy beacons from farther away.
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-2 text-white font-semibold mb-1">
                    <Shield className="w-4 h-4 text-red-400 shrink-0" />
                    <span>400 HP & Powers</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Unlock +150 HP or a 10-second shield every 5 eliminations.
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-2 text-white font-semibold mb-1">
                    <Users className="w-4 h-4 text-slate-300 shrink-0" />
                    <span>Custom HUD</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Drag controls with Edit Layout and save your setup per device.
                  </p>
                </div>
              </div>
            </div>

            <div className="landscape:col-span-7 lg:col-span-5 rounded-2xl bg-[#0d111d]/90 border border-white/[0.1] backdrop-blur-sm p-4 landscape:p-3 sm:p-6 lg:p-8 flex flex-col justify-between gap-3 landscape:gap-2 sm:gap-5 min-h-0 overflow-y-auto lg:overflow-visible">
              <div className="space-y-3 landscape:space-y-2 sm:space-y-4">
                <div>
                  <h2 className="font-display text-2xl landscape:text-lg sm:text-3xl font-bold tracking-wide text-white leading-tight">
                    Play instantly
                  </h2>
                  <p className="hidden sm:block landscape:hidden lg:block text-sm text-slate-400 mt-1">
                    Enter your callsign, create or join a 4-letter room, and start on up to 8 phones.
                  </p>
                </div>

                <label className="block">
                  <span className="block text-xs landscape:text-[10px] font-medium text-slate-300 mb-1 landscape:mb-0.5">Your callsign</span>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => persistName(e.target.value)}
                    placeholder="Enter name (e.g. Vega)"
                    maxLength={18}
                    className="w-full h-10 landscape:h-8 sm:h-12 px-3.5 sm:px-4 rounded-xl bg-[#05070e] border border-white/[0.14] text-white placeholder:text-slate-500 text-sm landscape:text-xs focus:outline-none focus:border-sky-400/60"
                  />
                </label>

                <div>
                  <span className="block text-xs landscape:text-[10px] font-medium text-slate-300 mb-1 landscape:mb-0.5">Preferred team</span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedTeam('red')}
                      className={`h-10 landscape:h-8 sm:h-11 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                        selectedTeam === 'red'
                          ? 'bg-red-600/20 border-red-500 text-red-200'
                          : 'bg-[#05070e] border-white/[0.1] text-slate-400 hover:text-white'
                      }`}
                    >
                      Red (P1–4)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedTeam('blue')}
                      className={`h-10 landscape:h-8 sm:h-11 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                        selectedTeam === 'blue'
                          ? 'bg-sky-600/20 border-sky-500 text-sky-200'
                          : 'bg-[#05070e] border-white/[0.1] text-slate-400 hover:text-white'
                      }`}
                    >
                      Blue (P5–8)
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!connected || busy}
                  onClick={() => onCreateRoom(name || 'Player 1', selectedTeam, settings)}
                  className="w-full h-11 landscape:h-9 sm:h-12 rounded-xl bg-red-600 hover:bg-red-500 disabled:bg-white/10 disabled:text-slate-500 text-sm landscape:text-xs font-semibold text-white transition-colors cursor-pointer"
                >
                  {!connected ? 'Connecting…' : busy ? 'Creating room…' : 'Create 4v4 Room'}
                </button>

                <div className="pt-2.5 landscape:pt-2 sm:pt-3 border-t border-white/[0.08]">
                  <span className="block text-xs landscape:text-[10px] font-medium text-slate-300 mb-1 landscape:mb-0.5">
                    Join with room code
                  </span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={joinCode}
                      onChange={(e) =>
                        setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
                      }
                      placeholder="A7K2"
                      className="flex-1 min-w-0 h-10 landscape:h-8 sm:h-12 px-3.5 sm:px-4 rounded-xl bg-[#05070e] border border-white/[0.14] text-white placeholder:text-slate-500 font-mono-tabular text-sm landscape:text-xs sm:text-base tracking-widest uppercase focus:outline-none focus:border-sky-400/60"
                    />
                    <button
                      type="button"
                      disabled={!connected || busy || joinCode.trim().length < 4}
                      onClick={() => onJoinRoom(joinCode, name || 'Player', selectedTeam)}
                      className="h-10 landscape:h-8 sm:h-12 px-4 sm:px-5 rounded-xl bg-white/[0.1] hover:bg-white/[0.18] disabled:bg-white/[0.04] disabled:text-slate-500 text-sm landscape:text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Join Room
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
