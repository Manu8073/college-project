import { loadTensorflowModel, ModelSource, TensorflowModel } from 'react-native-fast-tflite';
import { File, Paths } from 'expo-file-system';
import {
  CameraPermissionError,
  CameraService,
  FrameStreamPayload,
  TfliteModelLike,
  cameraService,
} from '../core/CameraService';
import {
  FeatureContext,
  FeatureModule,
  ModulePauseToken,
  SpeechMessage,
} from '../core/FeatureModule';
import {
  ALERT_TTS_RATE,
  AUTO_EVERYDAY_CLASS_IDS,
  DEFAULT_CONFIDENCE_THRESHOLD,
  EVERYDAY_ANNOUNCE_INTERVAL_MS,
  EVERYDAY_OUT_OF_VIEW_MS,
  FIND_CONFIDENT_THRESHOLD,
  FIND_MODE_TIMEOUT_MS,
  GUIDANCE_STALE_DROP_MS,
  OBSTACLE_ALERT_COOLDOWN_MS,
  OBSTACLE_AUTO_STOP_MS,
  OBSTACLE_AUTO_STOP_WARN_LEAD_MS,
  OBSTACLE_CLASS_NAMES,
  OBSTACLE_DEBUG_SAVE_FRAMES,
  OBSTACLE_MODEL_INPUT_SIZE,
  OBSTACLE_NMS_IOU_THRESHOLD,
  SAME_ALERT_SUPPRESS_MS,
} from './obstacle/obstacleConstants';
import { encodeRgbToPng } from './obstacle/pngDebug';

const ALL_DETECTOR_LABELS: string[] = require('../../assets/models/detector_labels.json');
import {
  ObstacleDetection,
  ObstacleDistance,
  ObstacleTracker,
  ParsedFindQuery,
  checkBoxOnSurface,
  decodeYoloDetections,
  formatObstacleAlert,
  isWhatOnSurfaceQuery,
  nhwcToNchwFloat32,
  parseFindQuery,
} from './obstacle/obstacleUtils';
import { LaneGuidanceResult, LaneGuidanceTracker } from './obstacle/laneGuidance';
import { GuidanceSpeaker } from './obstacle/GuidanceSpeaker';
import { vibrateForGuidance } from './obstacle/obstacleVibration';

export interface ObstacleOverlayState {
  detections: ObstacleDetection[];
  frameWidth: number;
  frameHeight: number;
  laneResult: LaneGuidanceResult | null;
}

type OverlayListener = (state: ObstacleOverlayState | null) => void;
const overlayListeners = new Set<OverlayListener>();

export function subscribeObstacleOverlay(listener: OverlayListener): () => void {
  overlayListeners.add(listener);
  return () => {
    overlayListeners.delete(listener);
  };
}

function notifyObstacleOverlay(state: ObstacleOverlayState | null): void {
  for (const l of overlayListeners) {
    l(state);
  }
}

export class ObstacleModelLoadError extends Error {
  constructor(message: string = 'Obstacle detector model is not available') {
    super(message);
    this.name = 'ObstacleModelLoadError';
  }
}

export interface ObstacleDetector {
  load(): Promise<void>;
  isLoaded(): boolean;
  getModel?: () => TfliteModelLike | null;
  detect(payload: FrameStreamPayload): Promise<ObstacleDetection[]>;
}

function getDefaultDetectorSource(): ModelSource {
  return require('../../assets/models/detector.tflite') as ModelSource;
}

/**
 * On-device YOLO26n TFLite detector backed by react-native-fast-tflite.
 * Handles both NCHW [1, 3, 320, 320] and NHWC [1, 320, 320, 3] input layouts.
 */
export class TfliteObstacleDetector implements ObstacleDetector {
  private model: TensorflowModel | null = null;
  private modelSource: ModelSource | null | undefined;
  private isNchw = true;
  private iouThreshold: number;

  constructor(
    modelSource: ModelSource | null | undefined = undefined,
    _legacyThreshold?: number, // unused — per-class thresholds applied in decodeYoloDetections
    iouThreshold: number = OBSTACLE_NMS_IOU_THRESHOLD
  ) {
    this.modelSource = modelSource;
    this.iouThreshold = iouThreshold;
  }

  public isLoaded(): boolean {
    if (!this.model) return false;
    try {
      // Touching .inputs verifies the Nitro HybridObject still has a valid NativeState.
      // If it was disposed or GC'd, this throws and we clear this.model so load() reloads it.
      void this.model.inputs;
      return true;
    } catch {
      this.model = null;
      return false;
    }
  }

  public getModel(): TfliteModelLike | null {
    return this.model as unknown as TfliteModelLike | null;
  }

  public async load(): Promise<void> {
    if (this.model) return;
    if (this.modelSource === null) {
      throw new ObstacleModelLoadError('Missing assets/models/detector.tflite');
    }

    const source = this.modelSource ?? getDefaultDetectorSource();
    try {
      this.model = await loadTensorflowModel(source, []);
      const inputShape = this.model.inputs?.[0]?.shape;
      if (Array.isArray(inputShape) && inputShape.length === 4) {
        // [1, 3, H, W] -> NCHW; [1, H, W, 3] -> NHWC
        this.isNchw = inputShape[1] === 3 && inputShape[3] !== 3;
      } else {
        this.isNchw = true;
      }
      // Warm up with one dummy inference so first real frame is fast
      const dummy = new Float32Array(OBSTACLE_MODEL_INPUT_SIZE * OBSTACLE_MODEL_INPUT_SIZE * 3);
      await this.model.run([dummy.buffer as ArrayBuffer]);
    } catch (err) {
      this.model = null;
      const msg = err instanceof Error ? err.message : 'Model load failed';
      throw new ObstacleModelLoadError(`Obstacle model not loaded: ${msg}`);
    }
  }

  public async detect(payload: FrameStreamPayload): Promise<ObstacleDetection[]> {
    const transform = {
      frameWidth: payload.frameWidth,
      frameHeight: payload.frameHeight,
      modelSize: OBSTACLE_MODEL_INPUT_SIZE,
      cropX: payload.cropX,
      cropY: payload.cropY,
      cropWidth: payload.cropWidth,
      cropHeight: payload.cropHeight,
      rotationDeg: payload.rotationDeg,
    };

    if (payload.rawBoxes) {
      return decodeYoloDetections(
        new Float32Array(payload.rawBoxes),
        transform,
        undefined,
        this.iouThreshold
      );
    }

    if (!this.model) {
      throw new ObstacleModelLoadError('Obstacle detector not loaded');
    }

    if (!payload.rgbFloat32) {
      return [];
    }

    const inputTensor = this.isNchw
      ? nhwcToNchwFloat32(payload.rgbFloat32, OBSTACLE_MODEL_INPUT_SIZE, OBSTACLE_MODEL_INPUT_SIZE)
      : payload.rgbFloat32;

    const outputs = await this.model.run([inputTensor.buffer as ArrayBuffer]);
    if (!outputs || outputs.length === 0) {
      return [];
    }

    const outFloat = new Float32Array(outputs[0]);
    return decodeYoloDetections(outFloat, transform, undefined, this.iouThreshold);
  }
}

export interface ObstacleModuleOptions {
  camera?: CameraService;
  detector?: ObstacleDetector;
  alertCooldownMs?: number;
  autoStopMs?: number;
  now?: () => number;
}

function isPathClearQuery(transcript: string): boolean {
  return /\b(path\s*clear|clear\s*path|is\s*(the\s*)?path\s*clear|anything\s*ahead)\b/i.test(
    transcript
  );
}

function isWhatAroundQuery(transcript: string): boolean {
  return /\b(what('?s|\s+is)\s+(around|nearby|here|in front)|surroundings|around\s*me)\b/i.test(
    transcript
  );
}

export function createObstacleModule(options: ObstacleModuleOptions = {}): FeatureModule {
  const cam = options.camera ?? cameraService;
  const detector = options.detector ?? new TfliteObstacleDetector();
  const alertCooldownMs = options.alertCooldownMs ?? OBSTACLE_ALERT_COOLDOWN_MS;
  const autoStopMs = options.autoStopMs ?? OBSTACLE_AUTO_STOP_MS;
  const nowFn = options.now ?? (() => Date.now());

  let autoStopTimer: NodeJS.Timeout | null = null;
  let autoStopWarnTimer: NodeJS.Timeout | null = null;
  let scanning = false;

  // Hazard tracking
  let lastHazardAlertAt = 0;

  // Everyday tracking: keyed by `${friendlyName}:${direction}`
  let lastEverydayAnnounceAt = 0;
  const everydayState = new Map<
    string,
    { distance: ObstacleDistance; lastSeenAt: number }
  >();

  // Same-alert suppression: keyed by `${friendlyName}:${direction}:${distance}` -> lastSpokenAt
  const recentAlerts = new Map<string, number>();

  // Large surface suppression: keyed by `${friendlyName}:${direction}`
  const largeSurfaceState = new Map<
    string,
    { distance: ObstacleDistance; lastAlertAt: number }
  >();

  // Frame stats
  let lastFrameAt = 0;
  let lastStatsLogAt = 0;
  let lastRelFpsLogAt = 0;
  let frameCount = 0;
  let savedDebugCount = 0;
  let firstFrameLogged = false;
  let pathClearPending = false;

  // "what's around me" / "what's on the table/bed" tracking
  let whatAroundMode = false;
  let whatAroundEverydayOnly = false;
  let whatAroundTimer: NodeJS.Timeout | null = null;
  const whatAroundSeen = new Map<string, ObstacleDetection>(); // key="classId:dir"

  // "find <object>" mode
  let findTarget: ParsedFindQuery | null = null;
  let bestLowConfMatch: ObstacleDetection | null = null;
  let findTimerDeadlineAt = 0;
  let findPausedRemainingMs = 0;
  let activeSpeakCue: FeatureContext['speakCue'] | undefined;

  // Walking lane guidance ("which way is clear") & navigation walking mode ("nav_walk")
  let walkingGuidanceMode = false;
  let navWalkMode = false;
  const laneTracker = new LaneGuidanceTracker();
  const guidanceSpeaker = new GuidanceSpeaker();

  const tracker = new ObstacleTracker();

  const logObs = (msg: string) => {
    const ts = new Date().toISOString();
    console.log(`[OBS] ${ts} ${msg}`);
  };

  const logObsVerbose = (msg: string) => {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      logObs(msg);
    }
  };

  /**
   * Shared guidance + vibration step used by both Navigation (nav_walk) and Detect.
   */
  const speakUnifiedGuidance = (
    confirmed: ObstacleDetection[],
    frameWidth: number,
    frameHeight: number,
    fps: number,
    t0: number,
    t1: number,
    speakCue?: FeatureContext['speakCue']
  ): { spoke: boolean; hasHazard: boolean } => {
    const guide = guidanceSpeaker.evaluate(confirmed, frameWidth, frameHeight, fps, t1);
    if (!guide.sentence) {
      return { spoke: false, hasHazard: false };
    }
    const lagMs = Math.max(0, Math.round(nowFn() - t0));
    if (lagMs > GUIDANCE_STALE_DROP_MS) {
      logObs(`DROPPED_STALE lag_ms=${lagMs} sentence="${guide.sentence}"`);
      return { spoke: false, hasHazard: false };
    }
    guide.commit(t1);
    console.log(
      `[WALK] sentence="${guide.sentence}" lanes=${guide.scores.left.toFixed(2)}/${guide.scores.centre.toFixed(2)}/${guide.scores.right.toFixed(2)} lag_ms=${lagMs}`
    );
    logObs(`ALERT group=guidance "${guide.sentence}"`);
    vibrateForGuidance(guide);
    const pri = guide.isStop || guide.primaryDistance === 'very close' ? 'CRITICAL' : 'HIGH';
    const subPriority = guide.isStop ? 4 : guide.hasPersonOrAnimal ? 3 : 2;
    const mode = navWalkMode ? 'navigation' : 'detect';
    const group = guide.primaryDistance !== null || guide.isStop ? 'hazard' : 'everyday';
    console.log(`[REL] ALERT_LATENCY ms=${lagMs} mode=${mode}`);
    console.log(`[REL] ALERT_SPOKEN group=${group} latency_ms=${lagMs} mode=${mode}`);
    speakCue?.(guide.sentence, pri, {
      subPriority,
      rate: ALERT_TTS_RATE,
      id: '__guidance__',
      maxAgeMs: GUIDANCE_STALE_DROP_MS,
    });
    return { spoke: true, hasHazard: guide.primaryDistance !== null || guide.isStop };
  };

  const clearAutoStopTimers = () => {
    if (autoStopTimer) {
      clearTimeout(autoStopTimer);
      autoStopTimer = null;
    }
    if (autoStopWarnTimer) {
      clearTimeout(autoStopWarnTimer);
      autoStopWarnTimer = null;
    }
  };

  const scheduleDetectAutoStop = (speakCue?: FeatureContext['speakCue']) => {
    clearAutoStopTimers();
    const warnMs =
      autoStopMs > OBSTACLE_AUTO_STOP_WARN_LEAD_MS
        ? autoStopMs - OBSTACLE_AUTO_STOP_WARN_LEAD_MS
        : Math.floor(autoStopMs * 0.9);
    autoStopWarnTimer = setTimeout(() => {
      if (!scanning || navWalkMode || findTarget) return;
      speakCue?.('Scan will stop in 30 seconds. Say continue to keep going.', 'HIGH');
    }, warnMs);
    autoStopTimer = setTimeout(() => {
      stopScan('auto_5m', speakCue);
    }, autoStopMs);
  };

  const stopScan = (
    reason?: string,
    speakCue?: FeatureContext['speakCue']
  ) => {
    if (whatAroundTimer) {
      clearTimeout(whatAroundTimer);
      whatAroundTimer = null;
    }
    clearAutoStopTimers();
    if (!scanning) return;
    scanning = false;
    pathClearPending = false;
    whatAroundMode = false;
    whatAroundEverydayOnly = false;
    whatAroundSeen.clear();
    findTarget = null;
    bestLowConfMatch = null;
    walkingGuidanceMode = false;
    laneTracker.reset();
    notifyObstacleOverlay(null);
    cam.setDebugLogger?.(null);
    cam.stopFrameStream();
    if (reason) {
      logObs(`SCAN_STOP reason=${reason}`);
    }
    if (reason === 'auto_5m' || reason === 'auto_60s') {
      speakCue?.('Obstacle scan stopped after 5 minutes.');
    }
  };

  return {
    id: 'obstacle',
    intents: ['detect_objects', 'obstacle', 'watch out', 'ahead', 'path clear'],
    pause(): ModulePauseToken | null {
      if (!scanning) return null;
      if (findTarget && autoStopTimer) {
        clearTimeout(autoStopTimer);
        autoStopTimer = null;
        findPausedRemainingMs = Math.max(1000, findTimerDeadlineAt - Date.now());
      }
      return {
        moduleId: 'obstacle',
        pausedAt: Date.now(),
        position: findTarget ? `find:${findTarget.targetName}` : 'scanning',
        data: {
          findTarget: findTarget?.targetName ?? null,
          remainingMs: findPausedRemainingMs,
        },
      };
    },
    resume(token: ModulePauseToken): void {
      if (!scanning) return;
      const data = token.data as { findTarget?: string | null; remainingMs?: number } | undefined;
      if (findTarget && data?.remainingMs && !autoStopTimer) {
        const activeTarget = findTarget;
        const rem = Math.max(1000, data.remainingMs);
        findTimerDeadlineAt = Date.now() + rem;
        autoStopTimer = setTimeout(() => {
          const lowMatch = bestLowConfMatch;
          stopScan('find_timeout');
          if (lowMatch) {
            activeSpeakCue?.(
              `I think I see ${activeTarget.targetName} ${lowMatch.direction}`,
              'HIGH',
              { rate: ALERT_TTS_RATE }
            );
          } else {
            activeSpeakCue?.(
              `I couldn't find ${activeTarget.targetName}, try moving the camera.`,
              'HIGH'
            );
          }
        }, rem);
      }
    },
    async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
      if (
        scanning &&
        !navWalkMode &&
        !findTarget &&
        /^\s*(continue|keep going)\s*$/i.test(ctx.transcript)
      ) {
        scheduleDetectAutoStop(ctx.speakCue);
        logObs('SCAN_CONTINUE timer_restarted');
        return [{ text: 'Continuing obstacle scan.', priority: 'HIGH', lang: ctx.lang }];
      }
      try {
        logObs(`SCAN_START transcript="${ctx.transcript}"`);

        // Handle "find <object>" for objects not supported by the model before starting camera
        const parsedFind = parseFindQuery(ctx.transcript);
        if (parsedFind && parsedFind.classIds === null) {
          const msg = parsedFind.closestSupported
            ? `I can't detect ${parsedFind.targetName}, the closest I can find is ${parsedFind.closestSupported}`
            : `I can't detect ${parsedFind.targetName}`;
          ctx.speakCue?.(msg, 'HIGH');
          return [];
        }

        const granted = await cam.ensurePermission();
        logObsVerbose(`PERM_CHECK granted=${granted}`);
        if (!granted) {
          return [
            {
              text: 'Camera permission is needed to detect obstacles.',
              priority: 'HIGH',
              lang: 'en-IN',
            },
          ];
        }

        if (!detector.isLoaded()) {
          const loadStart = nowFn();
          try {
            await detector.load();
          } catch (loadErr) {
            const msg = loadErr instanceof Error ? loadErr.message : String(loadErr);
            logObs(`MODEL_LOAD_FAIL ${msg}`);
            ctx.speakCue?.('Obstacle detection is not available');
            return [
              {
                text: 'Obstacle detection is not available',
                priority: 'HIGH',
                lang: 'en-IN',
              },
            ];
          }
          const loadMs = Math.max(0, nowFn() - loadStart);
          logObsVerbose(`MODEL_LOADED ms=${loadMs}`);
        } else {
          logObsVerbose('MODEL_LOADED cached=true ms=0');
        }

        // Reset session state for a fresh scan
        stopScan(undefined);
        scanning = true;
        tracker.reset();
        lastHazardAlertAt = 0;
        lastEverydayAnnounceAt = 0;
        everydayState.clear();
        recentAlerts.clear();
        largeSurfaceState.clear();
        lastFrameAt = 0;
        lastStatsLogAt = 0;
        lastRelFpsLogAt = 0;
        frameCount = 0;
        savedDebugCount = 0;
        firstFrameLogged = false;
        pathClearPending = isPathClearQuery(ctx.transcript);
        const surfaceQuery = isWhatOnSurfaceQuery(ctx.transcript);
        whatAroundEverydayOnly = surfaceQuery !== null;
        whatAroundMode = surfaceQuery !== null || isWhatAroundQuery(ctx.transcript);
        whatAroundSeen.clear();
        findTarget = parsedFind;
        bestLowConfMatch = null;
        navWalkMode = ctx.transcript.trim().toLowerCase() === 'nav_walk';
        walkingGuidanceMode =
          !navWalkMode && /\b(which way is clear|walking guidance)\b/i.test(ctx.transcript);
        laneTracker.reset();
        guidanceSpeaker.reset();

        // Speak "Scanning" before camera starts (skip in navWalkMode so route instruction speaks cleanly)
        if (!navWalkMode) {
          const startCue = findTarget
            ? `Looking for ${findTarget.targetName}.`
            : 'Scanning for obstacles.';
          ctx.speakCue?.(startCue, 'HIGH');
        }

        if (findTarget) {
          const activeTarget = findTarget;
          activeSpeakCue = ctx.speakCue;
          const findTimeoutMs = Math.min(autoStopMs, FIND_MODE_TIMEOUT_MS);
          findTimerDeadlineAt = Date.now() + findTimeoutMs;
          autoStopTimer = setTimeout(() => {
            const lowMatch = bestLowConfMatch;
            stopScan('find_timeout');
            if (lowMatch) {
              ctx.speakCue?.(
                `I think I see ${activeTarget.targetName} ${lowMatch.direction}`,
                'HIGH',
                { rate: ALERT_TTS_RATE }
              );
            } else {
              ctx.speakCue?.(
                `I couldn't find ${activeTarget.targetName}, try moving the camera.`,
                'HIGH'
              );
            }
          }, findTimeoutMs);
        } else if (!navWalkMode) {
          scheduleDetectAutoStop(ctx.speakCue);
        }

        if (whatAroundMode) {
          // After 5s, summarise up to 5 confirmed nearby items (everyday only for "what's on the table/bed")
          whatAroundTimer = setTimeout(() => {
            whatAroundMode = false;
            const items = Array.from(whatAroundSeen.values())
              .sort((a, b) => {
                const rankA = a.distance === 'very close' ? 3 : a.distance === 'close' ? 2 : 1;
                const rankB = b.distance === 'very close' ? 3 : b.distance === 'close' ? 2 : 1;
                if (rankB !== rankA) return rankB - rankA;
                return b.heightRatio - a.heightRatio;
              })
              .slice(0, 5);
            if (items.length === 0) {
              ctx.speakCue?.('Nothing detected nearby.');
            } else {
              const summary = items.map((d) => formatObstacleAlert(d)).join('. ');
              ctx.speakCue?.(summary);
            }
          }, 5000);
        }

        await cam.startFrameStream(
          async (payload: FrameStreamPayload) => {
            if (!scanning) return;
            frameCount++;

            const t0 = nowFn();
            let rawDetections: ObstacleDetection[];
            try {
              rawDetections = await detector.detect(payload);
            } catch (detErr) {
              const errMsg = detErr instanceof Error ? detErr.message : String(detErr);
              logObs(`DETECT_ERROR ${errMsg}`);
              stopScan('error', ctx.speakCue);
              ctx.speakCue?.('Obstacle detection failed. Please try again.', 'HIGH');
              return;
            }
            const t1 = nowFn();
            const decodeMs = Math.max(0, t1 - t0);
            const totalMs = (payload.resizeMs ?? 0) + (payload.tfliteMs ?? 0) + decodeMs;
            const fps = lastFrameAt > 0 ? 1000 / Math.max(1, t1 - lastFrameAt) : 0;
            lastFrameAt = t1;

            if (!firstFrameLogged) {
              firstFrameLogged = true;
              logObsVerbose(
                `FIRST_FRAME w=${payload.frameWidth} h=${payload.frameHeight} resizeMs=${payload.resizeMs ?? 0} tfliteMs=${payload.tfliteMs ?? 0} rawDets=${rawDetections.length}`
              );
            }

            // Debug PNG saving (only when OBSTACLE_DEBUG_SAVE_FRAMES is enabled)
            if (
              OBSTACLE_DEBUG_SAVE_FRAMES &&
              payload.debugResizedRgb &&
              payload.debugRawRgb &&
              savedDebugCount < 3
            ) {
              const idx = savedDebugCount++;
              try {
                const rawPng = encodeRgbToPng(
                  new Uint8Array(payload.debugRawRgb),
                  payload.debugRawWidth ?? 640,
                  payload.debugRawHeight ?? 480
                );
                const resizedPng = encodeRgbToPng(
                  new Uint8Array(payload.debugResizedRgb),
                  OBSTACLE_MODEL_INPUT_SIZE,
                  OBSTACLE_MODEL_INPUT_SIZE
                );
                const rawFile = new File(Paths.cache, `raw_${idx}.png`);
                const resFile = new File(Paths.cache, `resized_${idx}.png`);
                rawFile.write(rawPng);
                resFile.write(resizedPng);
                logObsVerbose(`DEBUG_SAVED ${rawFile.uri} ${resFile.uri}`);
              } catch (saveErr) {
                logObsVerbose(`DEBUG_SAVE_ERR ${String(saveErr)}`);
              }
            }

            // Push raw detections into tracker; get temporally-confirmed list
            tracker.pushFrame(rawDetections);
            const confirmed = tracker.getConfirmed(rawDetections);

            const laneResult = laneTracker.evaluate(
              confirmed,
              payload.frameWidth,
              payload.frameHeight,
              fps,
              t1
            );
            const emitOverlay = () => {
              notifyObstacleOverlay({
                detections: confirmed,
                frameWidth: payload.frameWidth,
                frameHeight: payload.frameHeight,
                laneResult,
              });
            };

            if (navWalkMode) {
              speakUnifiedGuidance(
                confirmed,
                payload.frameWidth,
                payload.frameHeight,
                fps,
                t0,
                t1,
                ctx.speakCue
              );
              emitOverlay();
              return;
            }

            if (walkingGuidanceMode && laneResult.guidance) {
              console.log(
                `[WALK] left=${laneResult.scores.left.toFixed(2)} centre=${laneResult.scores.centre.toFixed(2)} right=${laneResult.scores.right.toFixed(2)} fps=${fps.toFixed(1)} guidance="${laneResult.guidance}"`
              );
              ctx.speakCue?.(
                laneResult.guidance,
                laneResult.isStop ? 'CRITICAL' : 'HIGH',
                { subPriority: 1, rate: ALERT_TTS_RATE }
              );
            }

            // ── Release-safe FPS log every 5s ───────────────────────────────
            if (lastRelFpsLogAt === 0 || t1 - lastRelFpsLogAt >= 5000) {
              lastRelFpsLogAt = t1;
              console.log(`[REL] OBS_FPS fps=${fps.toFixed(1)} ms=${totalMs.toFixed(0)}`);
            }

            // ── Heartbeat log every 2s (DEV only) ────────────────────────────
            if (
              typeof __DEV__ !== 'undefined' &&
              __DEV__ &&
              (lastStatsLogAt === 0 || t1 - lastStatsLogAt >= 2000)
            ) {
              lastStatsLogAt = t1;
              const rawRows = payload.rawBoxes ?? [];
              const rawCount = Math.floor(rawRows.length / 6);
              let afterClassCount = 0;
              const rawParsed: Array<{ label: string; id: number; conf: number; box: string }> = [];
              for (let r = 0; r < rawCount; r++) {
                const b = r * 6;
                const clsId = Math.round(rawRows[b + 5]);
                const conf = rawRows[b + 4];
                if (OBSTACLE_CLASS_NAMES[clsId]) afterClassCount++;
                rawParsed.push({
                  label: ALL_DETECTOR_LABELS[clsId] ?? `cls_${clsId}`,
                  id: clsId,
                  conf,
                  box: `(${rawRows[b].toFixed(0)},${rawRows[b + 1].toFixed(0)},${rawRows[b + 2].toFixed(0)},${rawRows[b + 3].toFixed(0)})`,
                });
              }
              rawParsed.sort((a, b) => b.conf - a.conf);
              const top5Raw = rawParsed
                .slice(0, 5)
                .map((p) => `${p.label}(${p.id}):${p.conf.toFixed(2)}@${p.box}`)
                .join(', ');

              logObsVerbose(
                `HEARTBEAT fps=${fps.toFixed(1)} ms=${totalMs.toFixed(0)} resizeMs=${payload.resizeMs ?? 0} tfliteMs=${payload.tfliteMs ?? 0} frames=${frameCount} raw>0.1=${rawCount} afterClass=${afterClassCount} afterThresh=${rawDetections.length} afterConfirm=${confirmed.length} top5raw=[${top5Raw || 'none'}]`
              );
            }

            // ── "find <object>" mode: look ONLY for target class ─────────────
            if (findTarget && findTarget.classIds) {
              const targetIds = new Set(findTarget.classIds);
              const matches = rawDetections.filter((d) => targetIds.has(d.classId));
              if (matches.length > 0) {
                matches.sort((a, b) => b.confidence - a.confidence);
                const best = matches[0];
                if (best.confidence >= FIND_CONFIDENT_THRESHOLD) {
                  let surfaceSuffix = '';
                  if (findTarget.surfaceHint) {
                    const surfaceIds =
                      findTarget.surfaceHint === 'bed' ? new Set([49]) : new Set([11, 30, 45]);
                    const surfaceBoxes = rawDetections
                      .filter((d) => surfaceIds.has(d.classId))
                      .map((d) => d.box);
                    if (checkBoxOnSurface(best.box, surfaceBoxes)) {
                      surfaceSuffix = ` on the ${findTarget.surfaceHint}`;
                    }
                  }
                  const capName =
                    findTarget.targetName.charAt(0).toUpperCase() + findTarget.targetName.slice(1);
                  const msg = `${capName} ${best.direction}, ${best.distance}${surfaceSuffix}`;
                  logObs(`ALERT find "${msg}"`);
                  stopScan('find_hit');
                  ctx.speakCue?.(msg, 'HIGH', { rate: ALERT_TTS_RATE });
                } else if (!bestLowConfMatch || best.confidence > bestLowConfMatch.confidence) {
                  bestLowConfMatch = best;
                }
              }
              emitOverlay();
              return; // never announce other hazards or everyday items during find mode
            }

            // ── "what's around me" / "what's on the table/bed" mode ──────────
            if (whatAroundMode) {
              for (const det of confirmed) {
                if (whatAroundEverydayOnly && det.group !== 'everyday') continue;
                const key = `${det.classId}:${det.direction}`;
                const existing = whatAroundSeen.get(key);
                if (!existing || det.heightRatio > existing.heightRatio) {
                  whatAroundSeen.set(key, det);
                }
              }
              emitOverlay();
              return; // no per-frame alerts in this mode
            }

            // ── Path-clear check ─────────────────────────────────────────────
            if (pathClearPending && confirmed.length === 0) {
              pathClearPending = false;
              lastHazardAlertAt = t1;
              logObs('ALERT "Path looks clear"');
              ctx.speakCue?.('Path looks clear');
              emitOverlay();
              return;
            }
            pathClearPending = false;

            // ── Split hazard vs allowed everyday items ───────────────────────
            const everydayItems = confirmed.filter(
              (d) => d.group === 'everyday' && AUTO_EVERYDAY_CLASS_IDS.has(d.classId)
            );

            // ── C11/C12: Structured walking/lane guidance from shared engine ──
            const guidanceResult = speakUnifiedGuidance(
              confirmed,
              payload.frameWidth,
              payload.frameHeight,
              fps,
              t0,
              t1,
              ctx.speakCue
            );
            if (guidanceResult.spoke && guidanceResult.hasHazard) {
              lastHazardAlertAt = t1;
              emitOverlay();
              return; // hazard guidance spoke — skip everyday this frame
            }

            // ── Everyday items (NORMAL, never interrupts, max 1 per 2s) ───────
            // Update lastSeenAt for all visible everyday items first
            const everydayLagMs = Math.max(0, Math.round(nowFn() - t0));
            for (const det of everydayItems) {
              const key = `${det.friendlyName}:${det.direction}`;
              const prev = everydayState.get(key);
              const outOfViewTooLong =
                prev !== undefined && t1 - prev.lastSeenAt >= EVERYDAY_OUT_OF_VIEW_MS;
              const distChanged = prev !== undefined && prev.distance !== det.distance;
              const shouldAnnounce = prev === undefined || outOfViewTooLong || distChanged;

              const suppressKey = `${det.friendlyName}:${det.direction}:${det.distance}`;
              const lastSpokenAt = recentAlerts.get(suppressKey) ?? 0;
              const notRecentlySpoken =
                lastSpokenAt === 0 || t1 - lastSpokenAt >= SAME_ALERT_SUPPRESS_MS;
              const hazardActive =
                lastHazardAlertAt > 0 && t1 - lastHazardAlertAt < alertCooldownMs;
              const intervalOk =
                lastEverydayAnnounceAt === 0 ||
                t1 - lastEverydayAnnounceAt >= EVERYDAY_ANNOUNCE_INTERVAL_MS;

              if (
                shouldAnnounce &&
                notRecentlySpoken &&
                !hazardActive &&
                intervalOk &&
                everydayLagMs <= 3000
              ) {
                everydayState.set(key, { distance: det.distance, lastSeenAt: t1 });
                recentAlerts.set(suppressKey, t1);
                lastEverydayAnnounceAt = t1;
                const msg = formatObstacleAlert(det);
                logObs(`ALERT everyday "${msg}"`);
                console.log(`[REL] ALERT_SPOKEN group=everyday latency_ms=${everydayLagMs} mode=detect`);
                ctx.speakCue?.(msg, 'NORMAL', { rate: ALERT_TTS_RATE });
                break; // max 1 new everyday item per interval
              } else if (prev) {
                // Keep item marked as still in view
                prev.lastSeenAt = t1;
              }
            }
            emitOverlay();
          },
          (reason = 'user_stop') => {
            stopScan(reason, ctx.speakCue);
          },
          {
            model: detector.getModel?.() ?? null,
            confidenceThreshold: DEFAULT_CONFIDENCE_THRESHOLD,
            onNoFrames: () => {
              logObs('NO_FRAMES_SPEAK');
              ctx.speakCue?.('Camera is not giving images');
            },
            onFatalError: () => {
              logObs('FATAL_ERROR_SPEAK');
              stopScan('error', ctx.speakCue);
              ctx.speakCue?.('Obstacle detection failed. Please try again.', 'HIGH');
            },
          }
        );

        // Note: "Scanning for obstacles." was already spoken before startFrameStream.
        return [];
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        logObs(`SCAN_ERROR ${errMsg}`);
        stopScan('error', ctx.speakCue);
        if (err instanceof CameraPermissionError) {
          return [
            {
              text: 'Camera permission is needed to detect obstacles.',
              priority: 'HIGH',
              lang: 'en-IN',
            },
          ];
        }
        if (err instanceof ObstacleModelLoadError) {
          return [
            {
              text: 'Obstacle detection is not available',
              priority: 'HIGH',
              lang: 'en-IN',
            },
          ];
        }
        return [
          {
            text: 'Obstacle detection is not available',
            priority: 'HIGH',
            lang: 'en-IN',
          },
        ];
      }
    },
  };
}

const defaultDetector = new TfliteObstacleDetector();

export function warmupObstacleDetector(): Promise<void> {
  return defaultDetector.load();
}

export const ObstacleModule: FeatureModule = createObstacleModule({
  detector: defaultDetector,
});
