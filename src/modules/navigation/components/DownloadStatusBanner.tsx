import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { OfflineMapStatus } from '../types/navigation.types';

interface DownloadStatusBannerProps {
  status: OfflineMapStatus;
  onRetry: () => void;
}

/**
 * Displays Karwar offline map download progress, ready confirmation (auto-hides after 3s),
 * or error/no-internet notice with an accessible Retry button.
 */
export function DownloadStatusBanner({
  status,
  onRetry,
}: DownloadStatusBannerProps) {
  const [hideReady, setHideReady] = useState(false);

  useEffect(() => {
    if (!status.isKarwarReady) {
      setHideReady(false);
      return;
    }
    const timer = setTimeout(() => setHideReady(true), 3000);
    return () => clearTimeout(timer);
  }, [status.isKarwarReady]);

  if (status.isKarwarReady) {
    if (hideReady) {
      return null;
    }
    return (
      <View style={[styles.banner, styles.readyBanner]}>
        <Text style={styles.readyText}>Karwar Offline Map Ready</Text>
      </View>
    );
  }

  if (status.isDownloading) {
    return (
      <View
        style={[styles.banner, styles.downloadingBanner]}
        accessible
        accessibilityLabel={`Downloading Karwar offline map: ${status.downloadProgressPercent} percent`}>
        <Text style={styles.bannerText}>
          Downloading Karwar Offline Map: {status.downloadProgressPercent}%
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.banner, styles.errorBanner]}>
      <Text style={styles.bannerText} numberOfLines={2}>
        {status.errorMessage ?? 'Karwar offline map not downloaded.'}
      </Text>
      <TouchableOpacity
        style={styles.retryButton}
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel="Retry Karwar offline map download">
        <Text style={styles.retryText}>Retry</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 10,
  },
  readyBanner: {
    backgroundColor: '#14532D',
  },
  downloadingBanner: {
    backgroundColor: '#1E3A8A',
  },
  errorBanner: {
    backgroundColor: '#7F1D1D',
  },
  readyText: {
    color: '#DCFCE7',
    fontSize: 13,
    fontWeight: '700',
  },
  bannerText: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  retryButton: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
  },
  retryText: {
    color: '#7F1D1D',
    fontSize: 13,
    fontWeight: '800',
  },
});

