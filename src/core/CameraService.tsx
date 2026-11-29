import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import { Camera } from 'expo-camera';
import {
  Camera as VisionCamera,
  useCameraDevice,
  useFrameProcessor,
} from 'react-native-vision-camera';
import { useResizePlugin } from 'vision-camera-resize-plugin';
import { Worklets, useSharedValue } from 'react-native-worklets-core';
import { HybridObject, NitroModules } from 'react-native-nitro-modules';
import { File } from 'expo-file-system';
import { Frame } from './FeatureModule';
import { OBSTACLE_DEBUG_SAVE_FRAMES } from '../modules/obstacle/obstacleConstants';

const PERMISSION_TIMEOUT_MS = 10000;
const CAPTURE_TIMEOUT_MS = 6000;
const OBSTACLE_MODEL_SIZE = 320;
const OBSTACLE_FRAME_INTERVAL_MS = 200; // 5 FPS cap

export interface TfliteModelLike {
  inputs?: Array<{ shape?: number[] }>;
  runSync?: (inputs: ArrayBuffer[]) => ArrayBuffer[];
}

export interface FrameStreamPayload {
  rgbFloat32?: Float32Array;
  rawBoxes?: number[];
  debugRawRgb?: number[];
  debugRawWidth?: number;
  debugRawHeight?: number;
  debugResizedRgb?: number[];
  resizeLen?: number;
  resizeMs?: number;
  tfliteMs?: number;
  frameWidth: number;
  frameHeight: number;
  cropX: number;
  cropY: number;
  cropWidth: number;
  cropHeight: number;
  rotationDeg: 0 | 90 | 180 | 270;
  timestamp: number;
}

export interface FrameStreamOptions {
  model?: TfliteModelLike | null;
  confidenceThreshold?: number;
  onNoFrames?: () => void;
  onFatalError?: () => void;
}

export type FrameStreamHandler = (payload: FrameStreamPayload) => Promise<void> | void;

export class CameraPermissionError extends Error {
  constructor(message: string = 'Camera permission denied') {
    super(message);
    this.name = 'CameraPermissionError';
  }
}

export class CameraCaptureError extends Error {
  constructor(message: string = 'The camera could not take a photo') {
    super(message);
    this.name = 'CameraCaptureError';
  }
}

export interface CameraRefLike {
  takePictureAsync: (options?: {
    quality?: number;
    shutterSound?: boolean;
  }) => Promise<{ uri: string; width: number; height: number } | undefined>;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout: ${label} (${ms}ms)`)), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * CameraService is the sole owner of expo-camera (permission, capture, release).
 * Architecture Rule: No feature module may import expo-camera.
 */
export class CameraService {
  private cameraRef: CameraRefLike | null = null;
  private active = true;
  private streamActive = false;
  private frameHandler: FrameStreamHandler | null = null;
  private streamStopCallback: ((reason?: string) => void) | null = null;
  private streamOptions: FrameStreamOptions = {};
  private streamListeners: Set<(active: boolean) => void> = new Set();
  private photoCaptureActive = false;
  private photoListeners: Set<(active: boolean) => void> = new Set();
  private debugLogCallback: ((msg: string) => void) | null = null;
  private hostMounted = false;
  private cameraInitialized = false;
  private cameraStarted = false;
  private readyWaiters: Array<() => void> = [];

  public logCam(msg: string): void {
    const ts = new Date().toISOString();
    console.log(`[CAM] ${ts} ${msg}`);
  }

  public markHostMounted(mounted: boolean): void {
    this.hostMounted = mounted;
    if (!mounted) {
      this.cameraInitialized = false;
      this.cameraStarted = false;
    }
  }

  public markCameraInitialized(initialized: boolean): void {
    this.cameraInitialized = initialized;
    if (initialized && this.cameraStarted) {
      this.flushReadyWaiters();
    }
  }

  public markCameraStarted(started: boolean): void {
    this.cameraStarted = started;
    if (started && this.cameraInitialized) {
      this.flushReadyWaiters();
    }
  }

  private flushReadyWaiters(): void {
    const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
    for (const resolve of waiters) {
      resolve();
    }
  }

  private waitForCameraReady(timeoutMs: number = 3000): Promise<boolean> {
    if (!this.hostMounted) {
      return Promise.resolve(true);
    }
    if (this.cameraInitialized && this.cameraStarted && this.cameraRef) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let done = false;
      const onReady = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        this.readyWaiters = this.readyWaiters.filter((w) => w !== onReady);
        resolve(false);
      }, timeoutMs);
      this.readyWaiters.push(onReady);
    });
  }

  public subscribePhotoState(listener: (active: boolean) => void): () => void {
    this.photoListeners.add(listener);
    listener(this.photoCaptureActive);
    return () => {
      this.photoListeners.delete(listener);
    };
  }

  private setPhotoCaptureActive(active: boolean): void {
    if (this.photoCaptureActive === active) return;
    this.photoCaptureActive = active;
    for (const listener of this.photoListeners) {
      listener(active);
    }
  }

  public setDebugLogger(logger: ((msg: string) => void) | null): void {
    this.debugLogCallback = logger;
  }

  public logObs(msg: string): void {
    const isEssential =
      msg.startsWith('CAMERA_ERROR') ||
      msg.startsWith('FATAL') ||
      msg.startsWith('NO_FRAMES');
    if (!isEssential && (typeof __DEV__ === 'undefined' || !__DEV__)) {
      return;
    }
    const ts = new Date().toISOString();
    const line = `[OBS] ${ts} ${msg}`;
    console.log(line);
  }

  public subscribeStreamState(listener: (active: boolean) => void): () => void {
    this.streamListeners.add(listener);
    listener(this.streamActive);
    return () => {
      this.streamListeners.delete(listener);
    };
  }

  private notifyStreamState(): void {
    for (const listener of this.streamListeners) {
      listener(this.streamActive);
    }
  }

  public isStreaming(): boolean {
    return this.streamActive;
  }

  public getFrameHandler(): FrameStreamHandler | null {
    return this.frameHandler;
  }

  public getStreamOptions(): FrameStreamOptions {
    return this.streamOptions;
  }

  public async startFrameStream(
    onFrame: FrameStreamHandler,
    onStop?: (reason?: string) => void,
    options: FrameStreamOptions = {}
  ): Promise<void> {
    const granted = await this.ensurePermission();
    if (!granted) {
      throw new CameraPermissionError('Camera permission is needed to stream frames.');
    }
    this.frameHandler = onFrame;
    this.streamStopCallback = onStop ?? null;
    this.streamOptions = options;
    this.streamActive = true;
    this.active = true;
    this.notifyStreamState();
  }

  public stopFrameStream(silent: boolean = false, reason: string = 'user_stop'): void {
    const wasActive = this.streamActive;
    const stopCb = this.streamStopCallback;
    this.streamActive = false;
    this.frameHandler = null;
    this.streamStopCallback = null;
    this.streamOptions = {};
    if (wasActive) {
      this.notifyStreamState();
      if (!silent) {
        stopCb?.(reason);
      }
    }
  }

  public attachCameraRef(ref: CameraRefLike | null): void {
    this.cameraRef = ref;
    this.active = Boolean(ref);
  }

  public isReady(): boolean {
    return this.active && this.cameraRef !== null;
  }

  public async ensurePermission(): Promise<boolean> {
    try {
      const current = await withTimeout(
        Camera.getCameraPermissionsAsync(),
        PERMISSION_TIMEOUT_MS,
        'getCameraPermissionsAsync'
      );
      if (current.granted) return true;

      const requested = await withTimeout(
        Camera.requestCameraPermissionsAsync(),
        PERMISSION_TIMEOUT_MS,
        'requestCameraPermissionsAsync'
      );
      return requested.granted;
    } catch {
      return false;
    }
  }

  /**
   * Capture a single photo frame. Throws CameraPermissionError if permission is denied.
   */
  public async capturePhoto(): Promise<Frame> {
    this.logCam('CAPTURE_START');
    const granted = await this.ensurePermission();
    if (!granted) {
      this.logCam('TAKE_PHOTO_ERR permission_denied');
      throw new CameraPermissionError('Camera permission is needed to take a photo.');
    }

    if (!this.cameraRef) {
      this.logCam('TAKE_PHOTO_ERR cameraRef_null');
      throw new CameraCaptureError('Camera is not ready.');
    }

    this.active = true;
    if (!this.streamActive) {
      // Ensure waitForCameraReady waits for a fresh onStarted after isActive -> true
      this.cameraStarted = false;
    }
    this.setPhotoCaptureActive(true);
    try {
      const ready = await this.waitForCameraReady(3000);
      this.logCam(
        ready
          ? `CAMERA_READY initialized=${this.cameraInitialized} started=${this.cameraStarted}`
          : `CAMERA_READY_TIMEOUT initialized=${this.cameraInitialized} started=${this.cameraStarted}`
      );
      if (this.hostMounted && !this.cameraInitialized) {
        throw new CameraCaptureError('Camera did not initialize in time.');
      }
      if (this.hostMounted) {
        this.logCam('SETTLE 400ms');
        await new Promise<void>((resolve) => setTimeout(resolve, 400));
      }

      const photo = await withTimeout(
        this.cameraRef.takePictureAsync({
          quality: 0.7,
          shutterSound: false,
        }),
        CAPTURE_TIMEOUT_MS,
        'takePictureAsync'
      );

      if (!photo || !photo.uri) {
        this.logCam('TAKE_PHOTO_ERR empty_photo');
        throw new CameraCaptureError('Failed to capture photo.');
      }

      let sizeBytes = -1;
      try {
        const f = new File(photo.uri);
        sizeBytes = typeof f.size === 'number' ? f.size : -1;
      } catch {
        // ignore size lookup errors
      }
      this.logCam(
        `TAKE_PHOTO_OK uri=${photo.uri} w=${photo.width} h=${photo.height} sizeBytes=${sizeBytes}`
      );

      return {
        uri: photo.uri,
        width: photo.width,
        height: photo.height,
        timestamp: Date.now(),
      };
    } catch (err) {
      if (err instanceof CameraPermissionError || err instanceof CameraCaptureError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.logCam(`TAKE_PHOTO_ERR ${msg}`);
      throw new CameraCaptureError(msg);
    } finally {
      this.setPhotoCaptureActive(false);
    }
  }

  /**
   * Release / pause camera usage when stop is requested.
   */
  public release(reason: string = 'user_stop'): void {
    this.stopFrameStream(false, reason);
    this.active = false;
  }
}

export const cameraService = new CameraService();

const VisionFrameHost: React.FC<{ streaming: boolean; capturingPhoto: boolean }> = ({
  streaming,
  capturingPhoto,
}) => {
  const device = useCameraDevice('back');
  const { resize } = useResizePlugin();
  const isBusy = useSharedValue(false);
  const lastDispatchMs = useSharedValue(0);
  const workletFirstFrameLogged = useSharedValue(false);
  const debugFrameDumpCount = useSharedValue(0);
  const firstFrameSeenRef = useRef(false);
  const consecutiveErrorsRef = useRef(0);
  const visionRef = useRef<VisionCamera | null>(null);

  const streamOpts = cameraService.getStreamOptions();
  const workletModel = streamOpts.model ?? null;
  // Keep a strong JS reference to the active TFLite model for the lifetime of the scan
  // so it is never garbage-collected while the worklet holds a boxed reference.
  const activeModelRef = useRef<TfliteModelLike | null>(null);
  activeModelRef.current = workletModel;

  // TfliteModel is a Nitro HybridObject (jsi::NativeState); box it for VisionCamera v4 worklet
  const boxedModel = useMemo(
    () =>
      workletModel != null
        ? NitroModules.box(workletModel as unknown as HybridObject<Record<string, never>>)
        : undefined,
    [workletModel]
  );

  const logWorkletFirstCall = useRef(
    Worklets.createRunOnJS((w: number, h: number, pf: string, ori: string) => {
      firstFrameSeenRef.current = true;
      cameraService.logObs(`FP_FIRST_CALL w=${w} h=${h} pixelFormat=${pf} orientation=${ori}`);
    })
  ).current;

  const logWorkletError = useRef(
    Worklets.createRunOnJS((stage: string, msg: string) => {
      consecutiveErrorsRef.current += 1;
      cameraService.logObs(
        `WORKLET_ERR (${consecutiveErrorsRef.current}) stage=${stage} msg=${msg}`
      );
      if (cameraService.isStreaming()) {
        const onFatal = cameraService.getStreamOptions().onFatalError;
        cameraService.stopFrameStream(true);
        onFatal?.();
      }
    })
  ).current;

  const dispatchFrameToJs = useRef(
    Worklets.createRunOnJS(
      async (
        rawBoxes: number[],
        debugRawRgb: number[] | undefined,
        debugRawWidth: number | undefined,
        debugRawHeight: number | undefined,
        debugResizedRgb: number[] | undefined,
        resizeLen: number,
        resizeMs: number,
        tfliteMs: number,
        frameWidth: number,
        frameHeight: number,
        cropX: number,
        cropY: number,
        cropWidth: number,
        cropHeight: number,
        timestamp: number
      ) => {
        try {
          firstFrameSeenRef.current = true;
          consecutiveErrorsRef.current = 0;
          const handler = cameraService.getFrameHandler();
          if (handler) {
            await handler({
              rawBoxes,
              debugRawRgb,
              debugRawWidth,
              debugRawHeight,
              debugResizedRgb,
              resizeLen,
              resizeMs,
              tfliteMs,
              frameWidth,
              frameHeight,
              cropX,
              cropY,
              cropWidth,
              cropHeight,
              rotationDeg: 0,
              timestamp,
            });
          }
        } finally {
          isBusy.value = false;
        }
      }
    )
  ).current;

  const frameProcessor = useFrameProcessor(
    (frame) => {
      'worklet';
      try {
        if (!workletFirstFrameLogged.value) {
          workletFirstFrameLogged.value = true;
          logWorkletFirstCall(frame.width, frame.height, frame.pixelFormat, frame.orientation);
        }

        if (isBusy.value) return;
        const now = Date.now();
        if (now - lastDispatchMs.value < OBSTACLE_FRAME_INTERVAL_MS) return;

        isBusy.value = true;
        lastDispatchMs.value = now;

        let rotation: '0deg' | '90deg' | '180deg' | '270deg' = '0deg';
        let rotW = frame.width;
        let rotH = frame.height;
        if (frame.orientation === 'landscape-right') {
          rotation = '90deg';
          rotW = frame.height;
          rotH = frame.width;
        } else if (frame.orientation === 'portrait-upside-down') {
          rotation = '180deg';
        } else if (frame.orientation === 'landscape-left') {
          rotation = '270deg';
          rotW = frame.height;
          rotH = frame.width;
        }

        const cropSize = Math.min(rotW, rotH);
        const cropX = (rotW - cropSize) / 2;
        const cropY = (rotH - cropSize) / 2;

        const r0 = Date.now();
        const resized = resize(frame, {
          scale: {
            width: OBSTACLE_MODEL_SIZE,
            height: OBSTACLE_MODEL_SIZE,
          },
          rotation,
          pixelFormat: 'rgb',
          dataType: 'float32',
        });
        const resizeMs = Date.now() - r0;

        const resizeLen = resized.length;
        const rawBoxes: number[] = [];
        let tfliteMs = 0;

        if (boxedModel != null) {
          const tflite = boxedModel.unbox() as unknown as TfliteModelLike;
          if (!tflite || !tflite.runSync) {
            isBusy.value = false;
            return;
          }

          // Hardcoded NCHW [1, 3, 320, 320] layout matching assets/models/detector.tflite
          const planeSize = OBSTACLE_MODEL_SIZE * OBSTACLE_MODEL_SIZE;
          const nchw = new Float32Array(planeSize * 3);
          for (let i = 0; i < planeSize; i++) {
            const base = i * 3;
            nchw[i] = resized[base];
            nchw[planeSize + i] = resized[base + 1];
            nchw[2 * planeSize + i] = resized[base + 2];
          }
          const inputBuf = nchw.buffer as ArrayBuffer;

          const t0 = Date.now();
          const outputs = tflite.runSync([inputBuf]);
          tfliteMs = Date.now() - t0;

          // Hardcoded YOLO26n output shape [1, 300, 6]: [x1, y1, x2, y2, conf, classId]
          if (outputs && outputs.length > 0 && outputs[0]) {
            const out = new Float32Array(outputs[0]);
            const rows = Math.floor(out.length / 6);
            for (let r = 0; r < rows; r++) {
              const b = r * 6;
              if (out[b + 4] > 0.1) {
                rawBoxes.push(out[b], out[b + 1], out[b + 2], out[b + 3], out[b + 4], out[b + 5]);
              }
            }
          }
        }

        let debugRawRgb: number[] | undefined;
        let debugRawWidth: number | undefined;
        let debugRawHeight: number | undefined;
        let debugResizedRgb: number[] | undefined;
        if (OBSTACLE_DEBUG_SAVE_FRAMES && debugFrameDumpCount.value < 3) {
          debugFrameDumpCount.value += 1;
          const rawU8 = resize(frame, {
            scale: { width: frame.width, height: frame.height },
            rotation: '0deg',
            pixelFormat: 'rgb',
            dataType: 'uint8',
          });
          debugRawRgb = Array.from(rawU8);
          debugRawWidth = frame.width;
          debugRawHeight = frame.height;
          debugResizedRgb = new Array<number>(resized.length);
          for (let i = 0; i < resized.length; i++) {
            debugResizedRgb[i] = Math.max(0, Math.min(255, Math.round(resized[i] * 255)));
          }
        }

        dispatchFrameToJs(
          rawBoxes,
          debugRawRgb,
          debugRawWidth,
          debugRawHeight,
          debugResizedRgb,
          resizeLen,
          resizeMs,
          tfliteMs,
          rotW,
          rotH,
          cropX,
          cropY,
          cropSize,
          cropSize,
          frame.timestamp
        );
      } catch (err) {
        logWorkletError('frame_processor', String(err));
        isBusy.value = false;
      }
    },
    [
      resize,
      dispatchFrameToJs,
      logWorkletFirstCall,
      logWorkletError,
      isBusy,
      lastDispatchMs,
      workletFirstFrameLogged,
      debugFrameDumpCount,
      boxedModel,
    ]
  );

  // Bridge VisionCamera takePhoto() as CameraRefLike for ReadTextModule and CurrencyModule
  useEffect(() => {
    cameraService.attachCameraRef({
      takePictureAsync: async () => {
        if (!visionRef.current) return undefined;
        const photo = await visionRef.current.takePhoto({});
        return {
          uri: photo.path.startsWith('file://') ? photo.path : `file://${photo.path}`,
          width: photo.width,
          height: photo.height,
        };
      },
    });
    return () => {
      cameraService.attachCameraRef(null);
    };
  }, []);

  useEffect(() => {
    cameraService.markHostMounted(true);
    cameraService.logObs(`CAMERA_MOUNTED device=${device?.id ?? 'none'}`);
    return () => {
      cameraService.markHostMounted(false);
      cameraService.logObs('CAMERA_UNMOUNTED');
    };
  }, [device?.id]);

  const isActive = (streaming || capturingPhoto) && Boolean(device);
  const attachedFrameProcessor = streaming && isActive ? frameProcessor : undefined;

  useEffect(() => {
    const hasFp = Boolean(attachedFrameProcessor);
    cameraService.logObs(
      `CAMERA_IS_ACTIVE isActive=${isActive} frameProcessorAttached=${hasFp}`
    );
    if (streaming && isActive && !hasFp) {
      cameraService.logObs('ERROR frameProcessor NOT attached while streaming isActive=true');
    }
    if (streaming) {
      cameraService.logObs('OVERLAY_SHOWN');
      firstFrameSeenRef.current = false;
      workletFirstFrameLogged.value = false;
      const noFrameTimer = setTimeout(() => {
        if (!firstFrameSeenRef.current && cameraService.isStreaming()) {
          cameraService.logObs(
            `NO_FRAMES isActive=${isActive} device=${device?.id ?? 'none'} pixelFormat=yuv frameProcessorAttached=${hasFp}`
          );
          cameraService.getStreamOptions().onNoFrames?.();
        }
      }, 3000);
      return () => clearTimeout(noFrameTimer);
    } else {
      cameraService.logObs('OVERLAY_HIDDEN');
    }
  }, [isActive, attachedFrameProcessor, streaming, device?.id, workletFirstFrameLogged]);

  if (!device) {
    return null;
  }

  return (
    <View style={isActive ? StyleSheet.absoluteFill : styles.hiddenCamera}>
      <VisionCamera
        ref={visionRef}
        style={StyleSheet.absoluteFill}
        device={device}
        isActive={isActive}
        photo={true}
        pixelFormat="yuv"
        frameProcessor={attachedFrameProcessor}
        onInitialized={() => {
          cameraService.markCameraInitialized(true);
          cameraService.logObs(
            `CAMERA_ON_INITIALIZED device=${device.id} streaming=${cameraService.isStreaming()}`
          );
        }}
        onStarted={() => {
          cameraService.markCameraStarted(true);
          cameraService.logObs(
            `CAMERA_ON_STARTED device=${device.id} streaming=${cameraService.isStreaming()}`
          );
        }}
        onStopped={() => {
          cameraService.markCameraStarted(false);
          cameraService.logObs(`CAMERA_ON_STOPPED device=${device.id}`);
        }}
        onError={(err) => {
          cameraService.logObs(`CAMERA_ERROR code=${err.code} msg=${err.message}`);
          if (cameraService.isStreaming()) {
            const onFatal = cameraService.getStreamOptions().onFatalError;
            cameraService.stopFrameStream(true);
            onFatal?.();
          }
        }}
      />
    </View>
  );
};

/**
 * Single Camera host mounted once so CameraService owns VisionCamera
 * for live obstacle frames, navigation obstacle preview, and still photo capture.
 * Renders full-bleed preview when active, and a clear "Camera off" card when idle.
 */
export const CameraHost: React.FC<{
  hasPermission: boolean;
  style?: ViewStyle;
  children?: React.ReactNode;
}> = ({ hasPermission, style, children }) => {
  const [streaming, setStreaming] = useState(cameraService.isStreaming());
  const [capturingPhoto, setCapturingPhoto] = useState(false);

  useEffect(() => {
    const unsubStream = cameraService.subscribeStreamState(setStreaming);
    const unsubPhoto = cameraService.subscribePhotoState(setCapturingPhoto);
    return () => {
      unsubStream();
      unsubPhoto();
    };
  }, []);

  const isCameraActive = hasPermission && (streaming || capturingPhoto);

  return (
    <View
      style={[styles.hostContainer, style]}
      accessible={true}
      accessibilityLabel={isCameraActive ? 'Live camera preview' : 'Camera off'}
    >
      {hasPermission ? (
        <VisionFrameHost streaming={streaming} capturingPhoto={capturingPhoto} />
      ) : null}

      {!isCameraActive ? (
        <View style={styles.cameraOffCard}>
          <Text style={styles.cameraOffText}>
            {hasPermission ? 'Camera off' : 'Camera permission needed'}
          </Text>
        </View>
      ) : null}

      {isCameraActive ? children : null}
    </View>
  );
};

const styles = StyleSheet.create({
  hostContainer: {
    width: '100%',
    flex: 1,
    backgroundColor: '#000000',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: '#FFD400',
    justifyContent: 'center',
    alignItems: 'center',
  },
  hiddenCamera: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0,
    overflow: 'hidden',
  },
  cameraOffCard: {
    paddingHorizontal: 24,
    paddingVertical: 16,
    borderRadius: 12,
    backgroundColor: '#121212',
    borderWidth: 1,
    borderColor: '#FFD400',
  },
  cameraOffText: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '700',
    textAlign: 'center',
  },
});
