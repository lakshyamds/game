export type TeamId = 'red' | 'blue';

export type MatchPhase = 'lobby' | 'countdown' | 'active' | 'ended';

export type ViewMode = 'camera' | 'beacon';

export type PowerUpType = 'heal' | 'shield';

export type DurationOption = 1 | 2 | 3 | 5 | 10;
export type AmmoOption = 10 | 20 | 30 | 50 | 100;
export type ReloadOption = 1 | 2 | 3 | 4 | 5;

export const DURATION_OPTIONS: DurationOption[] = [1, 2, 3, 5, 10];
export const AMMO_OPTIONS: AmmoOption[] = [10, 20, 30, 50, 100];
export const RELOAD_OPTIONS: ReloadOption[] = [1, 2, 3, 4, 5];

export const STARTING_HP = 400;
export const RESPAWN_SECONDS = 5;
export const MAX_TEAM_SIZE = 4;
export const MAX_PLAYERS = 8;
export const MIN_PLAYERS_TO_START = 2;
export const KILLS_PER_POWER = 5;
export const POWER_HEAL_AMOUNT = 150;
export const POWER_SHIELD_MS = 10_000;
export const SHOT_DAMAGE = 50; // 8 hits to KO a 400 HP player (intense, snappy mobile tag!)

export interface PlayerSlotSignature {
  slotIndex: number; // 0..3 within team
  label: string;
  accentName: string;
  accentHex: string;
  blinkMs: number; // Unique blinking frequency per player slot!
}

export const SLOT_SIGNATURES: PlayerSlotSignature[] = [
  { slotIndex: 0, label: '01', accentName: 'Lime', accentHex: '#22c55e', blinkMs: 650 },
  { slotIndex: 1, label: '02', accentName: 'Amber', accentHex: '#facc15', blinkMs: 920 },
  { slotIndex: 2, label: '03', accentName: 'Violet', accentHex: '#a855f7', blinkMs: 1200 },
  { slotIndex: 3, label: '04', accentName: 'White', accentHex: '#f8fafc', blinkMs: 1500 },
];

export interface MatchSettings {
  durationMin: DurationOption;
  maxAmmo: AmmoOption;
  reloadSec: ReloadOption;
}

export interface RoomDoc {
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
  playerCount: number;
  memberUids: string[];
}

export interface RoomPlayer {
  uid: string;
  roomCode: string;
  playerNumber: number; // 1..8 unique ID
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
}

export interface CombatEvent {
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

// Editable HUD button layout saved in localStorage
export type ControlButtonId = 'fire' | 'scope' | 'reload' | 'power';

export interface ButtonLayoutPos {
  xPct: number; // 8..92
  yPct: number; // 18..92
}

export type ButtonLayoutMap = Record<ControlButtonId, ButtonLayoutPos>;

export const DEFAULT_BUTTON_LAYOUT: ButtonLayoutMap = {
  fire: { xPct: 84, yPct: 80 },
  reload: { xPct: 64, yPct: 83 },
  scope: { xPct: 84, yPct: 60 },
  power: { xPct: 18, yPct: 76 },
};

export function loadButtonLayout(): ButtonLayoutMap {
  try {
    const raw = localStorage.getItem('lightair_button_layout');
    if (!raw) return DEFAULT_BUTTON_LAYOUT;
    const parsed = JSON.parse(raw) as Partial<ButtonLayoutMap>;
    const merged: ButtonLayoutMap = { ...DEFAULT_BUTTON_LAYOUT };
    (Object.keys(DEFAULT_BUTTON_LAYOUT) as ControlButtonId[]).forEach((key) => {
      const candidate = parsed[key];
      if (
        candidate &&
        typeof candidate.xPct === 'number' &&
        typeof candidate.yPct === 'number' &&
        Number.isFinite(candidate.xPct) &&
        Number.isFinite(candidate.yPct)
      ) {
        merged[key] = {
          xPct: Math.max(8, Math.min(92, candidate.xPct)),
          yPct: Math.max(18, Math.min(92, candidate.yPct)),
        };
      }
    });
    return merged;
  } catch {
    return DEFAULT_BUTTON_LAYOUT;
  }
}

export function saveButtonLayout(layout: ButtonLayoutMap): void {
  try {
    localStorage.setItem('lightair_button_layout', JSON.stringify(layout));
  } catch {
    // Ignore storage quota errors
  }
}
