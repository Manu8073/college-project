import { PermissionsAndroid, Platform } from 'react-native';

export interface ModulePermissionsState {
  location: boolean;
  camera: boolean;
  microphone: boolean;
}

/**
 * Requests Android runtime permissions needed by the Navigation Module.
 * Never bypasses system dialogs; returns exact per-permission status so the
 * app can stay usable for features that don't require a denied permission.
 */
export async function requestNavigationPermissions(): Promise<ModulePermissionsState> {
  if (Platform.OS !== 'android') {
    return { location: true, camera: true, microphone: true };
  }

  const results = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    PermissionsAndroid.PERMISSIONS.CAMERA,
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  ]);

  return {
    location:
      results[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] ===
      PermissionsAndroid.RESULTS.GRANTED,
    camera:
      results[PermissionsAndroid.PERMISSIONS.CAMERA] ===
      PermissionsAndroid.RESULTS.GRANTED,
    microphone:
      results[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] ===
      PermissionsAndroid.RESULTS.GRANTED,
  };
}

export async function checkNavigationPermissions(): Promise<ModulePermissionsState> {
  if (Platform.OS !== 'android') {
    return { location: true, camera: true, microphone: true };
  }

  const [location, camera, microphone] = await Promise.all([
    PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION),
    PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA),
    PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO),
  ]);

  return { location, camera, microphone };
}

