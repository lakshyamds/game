import type { TeamId } from '../types/game';

export interface TargetBox {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

export type DetectionKind = 'enemy_bar' | null;

export interface OpticalDetection {
  phoneDetected: boolean;
  detectedKind: DetectionKind;
  detectedTeam: TeamId | null;
  detectedSlotIndex: number | null;
  confidence: number;
  redRatio: number;
  blueRatio: number;
  brightScreenRatio: number;
  avgLuminance: number;
  targetBox: TargetBox | null;
}

/**
 * Checks whether a viewport point (in percent 0..100, e.g. crosshair 50,50
 * or a direct screen tap) lies inside the detected glowing square area
 * (including a small tolerance margin for direct hits on the glowing bars).
 */
export function isPointInsideTargetBox(
  box: TargetBox | null,
  xPct: number,
  yPct: number,
  marginPct: number = 4
): boolean {
  if (!box) return false;
  return (
    xPct >= box.xPct - marginPct &&
    xPct <= box.xPct + box.wPct + marginPct &&
    yPct >= box.yPct - marginPct &&
    yPct <= box.yPct + box.hPct + marginPct
  );
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) {
      h = ((gn - bn) / d) % 6;
    } else if (max === gn) {
      h = (bn - rn) / d + 2;
    } else {
      h = (rn - gn) / d + 4;
    }
    h *= 60;
    if (h < 0) h += 360;
  }

  const s = max === 0 ? 0 : d / max;
  return [h, s, max];
}

function getVisibleVideoRect(video: HTMLVideoElement, zoom: number) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const cw = video.clientWidth || vw;
  const ch = video.clientHeight || vh;

  const videoAspect = vw / vh;
  const containerAspect = cw / ch;

  let coverW = vw;
  let coverH = vh;
  if (videoAspect > containerAspect) {
    coverW = vh * containerAspect;
  } else {
    coverH = vw / containerAspect;
  }

  const clampedZoom = Math.max(1, Math.min(3, zoom));
  const visW = coverW / clampedZoom;
  const visH = coverH / clampedZoom;
  return {
    sx: (vw - visW) / 2,
    sy: (vh - visH) / 2,
    sw: visW,
    sh: visH,
  };
}

function trimmedBounds(coords: number[], lowPct: number, highPct: number): [number, number] {
  const sorted = coords.slice().sort((a, b) => a - b);
  const loIdx = Math.max(0, Math.floor((sorted.length - 1) * lowPct));
  const hiIdx = Math.min(sorted.length - 1, Math.ceil((sorted.length - 1) * highPct));
  return [sorted[loIdx], sorted[hiIdx]];
}

/**
 * Full-square player frame detector (96×96 grid):
 * Each player phone renders a full glowing border covering all 4 edges:
 *   - All 4 corners (28% of each side): Team color (Red #ff1f38 or Blue #00b7ff)
 *   - Middle 44% of each side: Unique Slot accent (Lime / Amber / Violet / White)
 *
 * Uses camera-calibrated HSV thresholds and percentile-trimmed bounds so stray
 * room reflections do not break the detected square, while reliably detecting
 * the entire enclosed screen area from real playing distance (1–3m).
 */
function detectPlayerFrame(
  data: Uint8ClampedArray,
  gridSize: number,
  enemyTeam: TeamId,
  allowedSlots?: number[]
): { box: TargetBox; slotIndex: number; confidence: number } | null {
  const pad = 1;
  const x0 = pad;
  const x1 = gridSize - pad;
  const y0 = pad;
  const y1 = gridSize - pad;

  const total = (x1 - x0) * (y1 - y0);
  if (total <= 0) return null;

  const isEnemyRed = enemyTeam === 'red';
  const cellCount = gridSize * gridSize;
  const teamMask = new Uint8Array(cellCount);
  const slotMask = new Int8Array(cellCount).fill(-1);

  const allowedSet = allowedSlots && allowedSlots.length > 0 ? new Set(allowedSlots) : null;

  const teamXs: number[] = [];
  const teamYs: number[] = [];
  let darkHits = 0;

  const slotXs: number[][] = [[], [], [], []];
  const slotYs: number[][] = [[], [], [], []];

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = y * gridSize + x;
      const o = idx * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const [h, s, v] = rgbToHsv(r, g, b);

      if (v <= 0.34) {
        darkHits += 1;
      }

      if (isEnemyRed) {
        // Accounts for phone camera bloom & auto-exposure on glowing red borders
        const isRed =
          (h <= 22 || h >= 338) &&
          s >= 0.36 &&
          v >= 0.44 &&
          r >= 115 &&
          r > g * 1.28 &&
          r > b * 1.22;
        if (isRed) {
          teamMask[idx] = 1;
          teamXs.push(x);
          teamYs.push(y);
          continue;
        }
      } else {
        // Accounts for cyan/blue shift on OLED/LCD glowing borders
        const isBlue =
          h >= 178 &&
          h <= 242 &&
          s >= 0.34 &&
          v >= 0.42 &&
          b >= 110 &&
          b > r * 1.28;
        if (isBlue) {
          teamMask[idx] = 1;
          teamXs.push(x);
          teamYs.push(y);
          continue;
        }
      }

      let matchedSlot = -1;
      if (h >= 94 && h <= 168 && s >= 0.30 && v >= 0.42 && g >= 108) {
        matchedSlot = 0; // Lime (#22c55e)
      } else if (h >= 34 && h <= 72 && s >= 0.34 && v >= 0.50 && r >= 130 && g >= 115) {
        matchedSlot = 1; // Amber (#facc15)
      } else if (h >= 250 && h <= 314 && s >= 0.28 && v >= 0.40 && b >= 104) {
        matchedSlot = 2; // Violet (#a855f7)
      } else if (s <= 0.18 && v >= 0.85) {
        matchedSlot = 3; // White (#f8fafc)
      }

      if (matchedSlot >= 0 && (!allowedSet || allowedSet.has(matchedSlot))) {
        slotMask[idx] = matchedSlot;
        slotXs[matchedSlot].push(x);
        slotYs[matchedSlot].push(y);
      }
    }
  }

  const teamHits = teamXs.length;
  const teamRatio = teamHits / total;
  if (teamHits < 18 || teamRatio < 0.0028) return null;

  const [tMinX, tMaxX] = trimmedBounds(teamXs, 0.04, 0.96);
  const [tMinY, tMaxY] = trimmedBounds(teamYs, 0.04, 0.96);

  const proxPad = gridSize * 0.16;
  let bestSlot = -1;
  let bestRatio = 0;
  let bestSlotBounds: [number, number, number, number] = [0, 0, 0, 0];

  for (let i = 0; i < 4; i++) {
    const count = slotXs[i].length;
    if (count < (i === 3 ? 28 : 14)) continue;
    const ratio = count / total;
    const minNeeded = i === 3 ? 0.008 : 0.0024;
    if (ratio < minNeeded || ratio <= bestRatio) continue;

    const [sMinX, sMaxX] = trimmedBounds(slotXs[i], 0.04, 0.96);
    const [sMinY, sMaxY] = trimmedBounds(slotYs[i], 0.04, 0.96);

    // Slot accent must lie within or adjacent to the opposing team's frame
    const overlaps =
      sMaxX >= tMinX - proxPad &&
      sMinX <= tMaxX + proxPad &&
      sMaxY >= tMinY - proxPad &&
      sMinY <= tMaxY + proxPad;
    if (overlaps) {
      bestSlot = i;
      bestRatio = ratio;
      bestSlotBounds = [sMinX, sMaxX, sMinY, sMaxY];
    }
  }

  if (bestSlot < 0) return null;

  const [sMinX, sMaxX, sMinY, sMaxY] = bestSlotBounds;
  const minX = Math.max(0, Math.min(tMinX, sMinX));
  const maxX = Math.min(gridSize - 1, Math.max(tMaxX, sMaxX));
  const minY = Math.max(0, Math.min(tMinY, sMinY));
  const maxY = Math.min(gridSize - 1, Math.max(tMaxY, sMaxY));

  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  if (boxW < gridSize * 0.11 || boxH < gridSize * 0.09) return null;

  // Verify glowing pixels form a perimeter covering multiple edges of the square
  const bandX = Math.max(3, Math.floor(boxW * 0.24));
  const bandY = Math.max(3, Math.floor(boxH * 0.24));
  let topCount = 0;
  let bottomCount = 0;
  let leftCount = 0;
  let rightCount = 0;
  let teamLeft = 0;
  let teamRight = 0;
  let teamTop = 0;
  let teamBottom = 0;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const idx = y * gridSize + x;
      const isTeam = teamMask[idx] === 1;
      const isSlot = slotMask[idx] === bestSlot;
      if (!isTeam && !isSlot) continue;

      if (y <= minY + bandY) {
        topCount += 1;
        if (isTeam) teamTop += 1;
      }
      if (y >= maxY - bandY) {
        bottomCount += 1;
        if (isTeam) teamBottom += 1;
      }
      if (x <= minX + bandX) {
        leftCount += 1;
        if (isTeam) teamLeft += 1;
      }
      if (x >= maxX - bandX) {
        rightCount += 1;
        if (isTeam) teamRight += 1;
      }
    }
  }

  const minEdgeHits = 4;
  const activeEdges =
    (topCount >= minEdgeHits ? 1 : 0) +
    (bottomCount >= minEdgeHits ? 1 : 0) +
    (leftCount >= minEdgeHits ? 1 : 0) +
    (rightCount >= minEdgeHits ? 1 : 0);

  const teamOppositePair =
    (teamLeft >= 2 && teamRight >= 2) || (teamTop >= 2 && teamBottom >= 2);
  const darkRatio = darkHits / total;

  // Require cohesive multi-edge frame (stricter for White slot to avoid bright walls)
  if (bestSlot === 3) {
    if (activeEdges < 3 || (!teamOppositePair && darkRatio < 0.08)) return null;
  } else if (activeEdges < 2 || (!teamOppositePair && darkRatio < 0.06)) {
    return null;
  }

  const confidence = Math.min(
    1,
    teamRatio * 14 + bestRatio * 14 + (activeEdges / 4) * 0.42
  );
  if (confidence < 0.24) return null;

  // Return full enclosed square area (slight margin so hitting bars or interior both count)
  const xPct = Math.max(0, (minX / gridSize) * 100 - 2.5);
  const yPct = Math.max(0, (minY / gridSize) * 100 - 2.5);
  const rightPct = Math.min(100, ((maxX + 1) / gridSize) * 100 + 2.5);
  const bottomPct = Math.min(100, ((maxY + 1) / gridSize) * 100 + 2.5);

  return {
    box: {
      xPct,
      yPct,
      wPct: rightPct - xPct,
      hPct: bottomPct - yPct,
    },
    slotIndex: bestSlot,
    confidence,
  };
}

export function analyzeCameraFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  enemyTeam: TeamId,
  zoom: number = 1,
  allowedSlots?: number[]
): OpticalDetection {
  const empty: OpticalDetection = {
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
  };

  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return empty;
  }

  const gridSize = 96;
  if (canvas.width !== gridSize || canvas.height !== gridSize) {
    canvas.width = gridSize;
    canvas.height = gridSize;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return empty;

  const { sx, sy, sw, sh } = getVisibleVideoRect(video, zoom);
  try {
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, gridSize, gridSize);
  } catch {
    return empty;
  }

  const frame = ctx.getImageData(0, 0, gridSize, gridSize);
  const data = frame.data;
  const frameHit = detectPlayerFrame(data, gridSize, enemyTeam, allowedSlots);

  if (frameHit) {
    return {
      phoneDetected: true,
      detectedKind: 'enemy_bar',
      detectedTeam: enemyTeam,
      detectedSlotIndex: frameHit.slotIndex,
      confidence: frameHit.confidence,
      redRatio: 0,
      blueRatio: 0,
      brightScreenRatio: 0,
      avgLuminance: 0,
      targetBox: frameHit.box,
    };
  }

  return empty;
}
