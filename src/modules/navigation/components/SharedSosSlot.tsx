import React from 'react';
import { StyleSheet, Text, TouchableOpacity, Vibration, View } from 'react-native';
import type { GpsCoordinate } from '../types/navigation.types';
import type { SosServiceInterface } from '../types/integration.types';
import { palette } from '../../../ui/colors';

interface SharedSosSlotProps {
  sosService: SosServiceInterface;
  currentLocation: GpsCoordinate | null;
  renderGlobalSosButton?: () => React.ReactNode;
  onSosResult?: (summary: string) => void;
}

/**
 * Renders the main app's global SOS button if provided; otherwise renders a
 * high-contrast accessible SOS button wired directly to the shared SosServiceInterface.
 */
export function SharedSosSlot({
  sosService,
  currentLocation,
  renderGlobalSosButton,
  onSosResult,
}: SharedSosSlotProps) {
  if (renderGlobalSosButton) {
    return <View style={styles.wrapper}>{renderGlobalSosButton()}</View>;
  }

  const handlePress = async () => {
    Vibration.vibrate(40);
    const result = await sosService.triggerSos(currentLocation);
    if (result.errorMessage) {
      onSosResult?.(`SOS issue: ${result.errorMessage}`);
      return;
    }
    onSosResult?.(
      `SOS triggered (Call: ${result.callInitiated ? 'yes' : 'no'}, SMS: ${
        result.smsInitiated ? 'yes' : 'no'
      }).`,
    );
  };

  return (
    <TouchableOpacity
      style={styles.sosButton}
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel="Emergency SOS"
      accessibilityHint="Calls your emergency contact and sends your current GPS location">
      <Text style={styles.sosText}>SOS</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosButton: {
    backgroundColor: palette.danger,
    borderWidth: 2,
    borderColor: palette.text,
    borderRadius: 12,
    minHeight: 72,
    minWidth: 74,
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 6,
  },
  sosText: {
    color: palette.text,
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: 1.5,
  },
});

