import { SLOT_SIGNATURES, type TeamId } from '../types/game';

export interface OpticalDetection {
  phoneDetected: boolean;
  detectedTeam: TeamId | null;
  detectedSlotIndex: number | null;
  confidence: number;
  redRatio: number;
  blueRatio: number;
  brightScreenRatio: number;
  avgLuminance: number;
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
  const v = max;
  return [h, s, v];
}

/**
 * Analyzes the center crosshair crop of the live camera `<video>` element
 * to detect an opposing phone screen/blinking team beacon (Red or Blue)
 * AND its unique secondary slot accent color (Lime / Amber / Violet / White).
 *
 * Tuned to work reliably across real smartphone screens (including screen glare,
 * slight motion blur, and indoor/outdoor lighting).
 */
export function analyzeCameraFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  enemyTeam: TeamId,
  sampleFraction: number = 0.28
): OpticalDetection {
  const empty: OpticalDetection = {
    phoneDetected: false,
    detectedTeam: null,
    detectedSlotIndex: null,
    confidence: 0,
    redRatio: 0,
    blueRatio: 0,
    brightScreenRatio: 0,
    avgLuminance: 0,
  };

  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return empty;
  }

  const gridSize = 56;
  if (canvas.width !== gridSize || canvas.height !== gridSize) {
    canvas.width = gridSize;
    canvas.height = gridSize;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return empty;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const cropSide = Math.max(36, Math.min(vw, vh) * sampleFraction);
  const sx = (vw - cropSide) / 2;
  const sy = (vh - cropSide) / 2;

  try {
    ctx.drawImage(video, sx, sy, cropSide, cropSide, 0, 0, gridSize, gridSize);
  } catch {
    return empty;
  }

  const frame = ctx.getImageData(0, 0, gridSize, gridSize);
  const data = frame.data;

  let totalPixels = 0;
  let redHits = 0;
  let blueHits = 0;
  let brightHits = 0;
  let lumSum = 0;
  const accentHits = [0, 0, 0, 0];

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const [h, s, v] = rgbToHsv(r, g, b);

    totalPixels += 1;
    lumSum += v;

    // Bright glowing phone screen pixel (helps confirm actual backlit display)
    if (v >= 0.72) {
      brightHits += 1;
    }

    // Glowing Red Team (Solar) phone beacon (tolerates bright OLED screen clipping/glare)
    const isRedHue = h <= 26 || h >= 334;
    if (isRedHue && s >= 0.36 && v >= 0.28 && r > g * 1.32 && r > b * 1.24) {
      redHits += 1;
      continue;
    }

    // Glowing Blue Team (Nova) phone beacon (tolerates bright cyan/blue OLED glare)
    const isBlueHue = h >= 178 && h <= 242;
    if (isBlueHue && s >= 0.34 && v >= 0.28 && b > r * 1.32) {
      blueHits += 1;
      continue;
    }

    // Secondary slot accent markers on the four corners of a beacon phone
    if (h >= 100 && h <= 160 && s >= 0.38 && v >= 0.36) {
      accentHits[0] += 1; // Slot 01: Lime
    } else if (h >= 38 && h <= 68 && s >= 0.42 && v >= 0.44) {
      accentHits[1] += 1; // Slot 02: Amber
    } else if (h >= 258 && h <= 308 && s >= 0.36 && v >= 0.32) {
      accentHits[2] += 1; // Slot 03: Violet
    } else if (s <= 0.16 && v >= 0.85) {
      accentHits[3] += 1; // Slot 04: Bright white frame
    }
  }

  if (totalPixels === 0) return empty;

  const redRatio = redHits / totalPixels;
  const blueRatio = blueHits / totalPixels;
  const brightScreenRatio = brightHits / totalPixels;
  const avgLuminance = lumSum / totalPixels;

  let detectedTeam: TeamId | null = null;
  let confidence = 0;

  if (redRatio >= 0.08 && redRatio > blueRatio * 1.35) {
    detectedTeam = 'red';
    confidence = Math.min(1, (redRatio + brightScreenRatio * 0.15) / 0.38);
  } else if (blueRatio >= 0.08 && blueRatio > redRatio * 1.35) {
    detectedTeam = 'blue';
    confidence = Math.min(1, (blueRatio + brightScreenRatio * 0.15) / 0.38);
  }

  const phoneDetected = detectedTeam === enemyTeam && confidence >= 0.2;

  let detectedSlotIndex: number | null = null;
  if (phoneDetected) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < SLOT_SIGNATURES.length; i++) {
      const ratio = accentHits[i] / totalPixels;
      const threshold = i === 3 ? 0.16 : 0.038;
      if (ratio >= threshold && ratio > bestScore) {
        bestScore = ratio;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      detectedSlotIndex = bestIdx;
    }
  }

  return {
    phoneDetected,
    detectedTeam,
    detectedSlotIndex,
    confidence,
    redRatio,
    blueRatio,
    brightScreenRatio,
    avgLuminance,
  };
}
