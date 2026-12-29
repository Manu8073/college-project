/**
 * SettingsScreen - Stitch-faithful full-screen Settings + Theme Picker.
 * Groups:
 *   1. Voice & Auditory Feedback (Speech speed, Volume, Vibration, Hey Netra)
 *   2. Vision & Perception (Online questions, Navigation camera)
 *   3. System & Safety (Theme, Emergency contact, Reduce motion, About and privacy)
 * Bottom: Floating pill tab bar with Settings selected.
 */

import React, { useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NetraAppSettings, WakeSensitivity } from '../core/AppSettings';
import {
  CurrencyIcon,
  DetectIcon,
  NavigateIcon,
  ReadIcon,
  SettingsIcon,
} from '../ui/TabIcons';
import type { NetraTheme, ThemeKey } from '../ui/theme/tokens';
import { R, S } from '../ui/theme/spacing';

const pkg = require('../../package.json') as { version?: string };
const APP_VERSION = pkg.version ?? '1.0.0';
const SAFETY_DISCLAIMER = 'Netra assists but does not replace your cane or guide.';

export interface SettingsScreenProps {
  theme: NetraTheme;
  themeKey: ThemeKey;
  reduceMotion: boolean;
  settings: NetraAppSettings;
  navCameraEnabled: boolean;
  wakeEngineStatus: 'active' | 'disabled';
  onClose: () => void;
  onSpeechSlower: () => void;
  onSpeechFaster: () => void;
  onVolumeDown: () => void;
  onVolumeUp: () => void;
  onToggleVibration: (value: boolean) => void;
  onToggleWakeWord: (value: boolean) => void;
  onChangeWakeSensitivity: (level: WakeSensitivity) => void;
  onToggleListenWhileSpeaking: (value: boolean) => void;
  onToggleOnlineQuestions: (value: boolean) => void;
  onToggleNavCamera: (value: boolean) => void;
  onSelectTheme: (key: ThemeKey) => void;
  onToggleReduceMotion: (value: boolean) => void;
  onSetContactByVoice: () => void;
  onSaveContact: (name: string, phone: string) => void;
  onClearContact: () => void;
  onTestSosCountdown: () => void;
  onTabDetect: () => void;
  onTabRead: () => void;
  onTabCurrency: () => void;
  onTabNavigate: () => void;
}

const THEME_OPTIONS: Array<{ key: ThemeKey; label: string; sub?: string }> = [
  { key: 'auto', label: 'Auto', sub: 'Matches system' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' },
  { key: 'hc', label: 'High contrast' },
];

function themeDisplayName(key: ThemeKey): string {
  return THEME_OPTIONS.find((o) => o.key === key)?.label ?? 'Auto';
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  theme,
  themeKey,
  reduceMotion,
  settings,
  navCameraEnabled,
  wakeEngineStatus,
  onClose,
  onSpeechSlower,
  onSpeechFaster,
  onVolumeDown,
  onVolumeUp,
  onToggleVibration,
  onToggleWakeWord,
  onChangeWakeSensitivity,
  onToggleListenWhileSpeaking,
  onToggleOnlineQuestions,
  onToggleNavCamera,
  onSelectTheme,
  onToggleReduceMotion,
  onSetContactByVoice,
  onSaveContact,
  onClearContact,
  onTestSosCountdown,
  onTabDetect,
  onTabRead,
  onTabCurrency,
  onTabNavigate,
}) => {
  const [themePickerOpen, setThemePickerOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [nameInput, setNameInput] = useState(settings.sosContact?.name ?? '');
  const [phoneInput, setPhoneInput] = useState(settings.sosContact?.phone ?? '');

  const s = makeStyles(theme);
  const vib = (ms = 25) => {
    if (settings.vibrationEnabled) Vibration.vibrate(ms);
  };

  const tabs = [
    { key: 'detect', label: 'Detect', a11y: 'Detect objects', onPress: onTabDetect, Icon: DetectIcon },
    { key: 'read', label: 'Read', a11y: 'Read text', onPress: onTabRead, Icon: ReadIcon },
    { key: 'currency', label: 'Currency', a11y: 'Check currency', onPress: onTabCurrency, Icon: CurrencyIcon },
    { key: 'navigate', label: 'Navigate', a11y: 'Navigate', onPress: onTabNavigate, Icon: NavigateIcon },
    { key: 'settings', label: 'Settings', a11y: 'Settings, selected', onPress: onClose, Icon: SettingsIcon },
  ];

  return (
    <SafeAreaView style={s.root}>
      {/* Top Bar */}
      <View style={s.topBar}>
        <TouchableOpacity
          style={s.backBtn}
          onPress={() => {
            vib();
            onClose();
          }}
          accessibilityRole="button"
          accessibilityLabel="Back to Home"
        >
          <Text style={s.backGlyph} accessibilityElementsHidden>
            {'←'}
          </Text>
        </TouchableOpacity>
        <Text style={s.topTitle} accessibilityRole="header">
          Settings
        </Text>
        <View style={s.voiceReadyPill}>
          <View style={s.voiceDot} />
          <Text style={s.voiceReadyText}>Voice Ready</Text>
        </View>
      </View>

      <ScrollView
        style={s.scroll}
        contentContainerStyle={s.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <Text style={s.pageSub}>
          Personalize acoustic cadence, sensory haptics, and intelligence controls.
        </Text>

        {/* GROUP 1: VOICE & AUDITORY FEEDBACK */}
        <Text style={s.sectionLabel} accessibilityRole="header">
          VOICE &amp; AUDITORY FEEDBACK
        </Text>
        <View style={s.groupCard}>
          {/* Speech speed */}
          <View
            style={s.row}
            accessible={true}
            accessibilityLabel="Speech speed"
            accessibilityValue={{ text: `${settings.speechRateMultiplier.toFixed(1)} times` }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Speech speed</Text>
              <Text style={s.rowSub}>{settings.speechRateMultiplier.toFixed(1)}x rate cadence</Text>
            </View>
            <View style={s.stepperGroup}>
              <TouchableOpacity
                style={s.stepperBtn}
                onPress={() => {
                  vib();
                  onSpeechSlower();
                }}
                accessibilityRole="button"
                accessibilityLabel="Speech speed slower"
              >
                <Text style={s.stepperText}>−</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={s.stepperBtn}
                onPress={() => {
                  vib();
                  onSpeechFaster();
                }}
                accessibilityRole="button"
                accessibilityLabel="Speech speed faster"
              >
                <Text style={s.stepperText}>+</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={s.divider} />

          {/* Volume */}
          <View
            style={s.row}
            accessible={true}
            accessibilityLabel="Volume"
            accessibilityValue={{ text: `${Math.round(settings.speechVolume * 100)} percent` }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Volume</Text>
              <Text style={s.rowSub}>Synthesizer output</Text>
            </View>
            <View style={s.stepperGroup}>
              <TouchableOpacity
                style={s.stepperBtn}
                onPress={() => {
                  vib();
                  onVolumeDown();
                }}
                accessibilityRole="button"
                accessibilityLabel="Volume softer"
              >
                <Text style={s.stepperText}>−</Text>
              </TouchableOpacity>
              <Text style={s.volPct}>{Math.round(settings.speechVolume * 100)}%</Text>
              <TouchableOpacity
                style={s.stepperBtn}
                onPress={() => {
                  vib();
                  onVolumeUp();
                }}
                accessibilityRole="button"
                accessibilityLabel="Volume louder"
              >
                <Text style={s.stepperText}>+</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={s.divider} />

          {/* Vibration */}
          <View
            style={s.row}
            accessible={true}
            accessibilityLabel="Vibration"
            accessibilityValue={{ text: settings.vibrationEnabled ? 'On' : 'Off' }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Vibration</Text>
              <Text style={s.rowSub}>Tactile spatial cues</Text>
            </View>
            <Switch
              value={settings.vibrationEnabled}
              onValueChange={onToggleVibration}
              accessibilityLabel="Toggle vibration"
            />
          </View>

          <View style={s.divider} />

          {/* Hey Netra */}
          <View
            style={s.row}
            accessible={true}
            accessibilityLabel="Hey Netra"
            accessibilityValue={{ text: settings.wakeWordEnabled ? 'On' : 'Off' }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Hey Netra</Text>
              <Text style={s.rowSub}>
                {wakeEngineStatus === 'active'
                  ? 'Always-on wake phrase (active)'
                  : 'Always-on wake phrase'}
              </Text>
            </View>
            <Switch
              value={settings.wakeWordEnabled}
              onValueChange={onToggleWakeWord}
              accessibilityLabel="Toggle Hey Netra wake word"
            />
          </View>

          {settings.wakeWordEnabled ? (
            <>
              <View style={s.divider} />
              <View style={s.row}>
                <View style={s.rowInfo}>
                  <Text style={s.rowTitle}>Wake sensitivity</Text>
                  <Text style={s.rowSub}>{settings.wakeWordSensitivity}</Text>
                </View>
                <View style={s.stepperGroup}>
                  {(['low', 'medium', 'high'] as WakeSensitivity[]).map((lvl) => {
                    const active = settings.wakeWordSensitivity === lvl;
                    return (
                      <TouchableOpacity
                        key={lvl}
                        style={[s.chipBtn, active && s.chipBtnActive]}
                        onPress={() => {
                          vib();
                          onChangeWakeSensitivity(lvl);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Wake sensitivity ${lvl}`}
                      >
                        <Text style={[s.chipText, active && s.chipTextActive]}>
                          {lvl[0].toUpperCase()}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
              <View style={s.divider} />
              <View style={s.row}>
                <View style={s.rowInfo}>
                  <Text style={s.rowTitle}>Listen while speaking</Text>
                  <Text style={s.rowSub}>Allow wake word during speech</Text>
                </View>
                <Switch
                  value={settings.listenWhileSpeaking}
                  onValueChange={onToggleListenWhileSpeaking}
                  accessibilityLabel="Toggle listen while speaking"
                />
              </View>
            </>
          ) : null}
        </View>

        {/* GROUP 2: VISION & PERCEPTION */}
        <Text style={s.sectionLabel} accessibilityRole="header">
          VISION &amp; PERCEPTION
        </Text>
        <View style={s.groupCard}>
          {/* Online questions */}
          <View
            style={s.row}
            accessible={true}
            accessibilityLabel="Online questions"
            accessibilityValue={{ text: settings.onlineQuestionsEnabled ? 'On' : 'Off' }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Online questions</Text>
              <Text style={s.rowSub}>AI answers via server</Text>
            </View>
            <Switch
              value={settings.onlineQuestionsEnabled}
              onValueChange={onToggleOnlineQuestions}
              accessibilityLabel="Toggle online questions"
            />
          </View>

          <View style={s.divider} />

          {/* Navigation camera */}
          <View
            style={s.row}
            accessible={true}
            accessibilityLabel="Navigation camera"
            accessibilityValue={{ text: navCameraEnabled ? 'On' : 'Off' }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Navigation camera</Text>
              <Text style={s.rowSub}>Obstacle &amp; curb alerts</Text>
            </View>
            <Switch
              value={navCameraEnabled}
              onValueChange={onToggleNavCamera}
              accessibilityLabel="Toggle navigation camera"
            />
          </View>
        </View>

        {/* GROUP 3: SYSTEM & SAFETY */}
        <Text style={s.sectionLabel} accessibilityRole="header">
          SYSTEM &amp; SAFETY
        </Text>
        <View style={s.groupCard}>
          {/* Theme */}
          <TouchableOpacity
            style={s.row}
            onPress={() => {
              vib();
              setThemePickerOpen(true);
            }}
            accessibilityRole="button"
            accessibilityLabel="Theme"
            accessibilityValue={{ text: themeDisplayName(themeKey) }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Theme</Text>
              <Text style={s.rowSub}>Display brightness palette</Text>
            </View>
            <Text style={s.rowValue}>{themeDisplayName(themeKey)} ›</Text>
          </TouchableOpacity>

          <View style={s.divider} />

          {/* Emergency contact */}
          <TouchableOpacity
            style={s.row}
            onPress={() => {
              vib();
              setContactOpen((v) => !v);
            }}
            accessibilityRole="button"
            accessibilityLabel="Emergency contact"
            accessibilityValue={{
              text: settings.sosContact
                ? `${settings.sosContact.name}, ${settings.sosContact.phone}`
                : 'Not set',
            }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Emergency contact</Text>
              <Text style={s.rowSub}>
                {settings.sosContact
                  ? `${settings.sosContact.name} (${settings.sosContact.phone})`
                  : 'Not set'}
              </Text>
            </View>
            <Text style={s.rowValue}>{contactOpen ? 'Hide' : 'Edit ›'}</Text>
          </TouchableOpacity>

          {contactOpen ? (
            <View style={s.expandBox}>
              <View style={s.expandBtnRow}>
                <TouchableOpacity
                  style={s.primarySmallBtn}
                  onPress={() => {
                    vib();
                    onSetContactByVoice();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Set emergency contact by voice"
                >
                  <Text style={s.primarySmallText}>Set by voice</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={s.dangerSmallBtn}
                  onPress={() => {
                    vib();
                    onClearContact();
                    setNameInput('');
                    setPhoneInput('');
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Clear emergency contact"
                >
                  <Text style={s.dangerSmallText}>Clear</Text>
                </TouchableOpacity>
              </View>
              <TextInput
                style={s.input}
                value={nameInput}
                onChangeText={setNameInput}
                placeholder="Contact Name"
                placeholderTextColor={theme.onSurfaceVariant}
                accessibilityLabel="Emergency contact name"
              />
              <TextInput
                style={s.input}
                value={phoneInput}
                onChangeText={setPhoneInput}
                placeholder="Phone Number"
                placeholderTextColor={theme.onSurfaceVariant}
                keyboardType="phone-pad"
                accessibilityLabel="Emergency contact phone number"
              />
              <TouchableOpacity
                style={s.primarySmallBtn}
                onPress={() => {
                  vib();
                  onSaveContact(nameInput, phoneInput);
                }}
                accessibilityRole="button"
                accessibilityLabel="Save emergency contact"
              >
                <Text style={s.primarySmallText}>Save</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          <View style={s.divider} />

          {/* Reduce motion */}
          <View
            style={s.row}
            accessible={true}
            accessibilityLabel="Reduce motion"
            accessibilityValue={{ text: reduceMotion ? 'On' : 'Off' }}
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Reduce motion</Text>
              <Text style={s.rowSub}>Minimize UI animation effects</Text>
            </View>
            <Switch
              value={reduceMotion}
              onValueChange={onToggleReduceMotion}
              accessibilityLabel="Toggle reduce motion"
            />
          </View>

          <View style={s.divider} />

          {/* Test SOS countdown */}
          <TouchableOpacity
            style={s.row}
            onPress={() => {
              vib();
              onTestSosCountdown();
            }}
            accessibilityRole="button"
            accessibilityLabel="Test SOS countdown"
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>Test SOS countdown</Text>
              <Text style={s.rowSub}>5 second cancelable alert</Text>
            </View>
            <Text style={s.rowValue}>Test ›</Text>
          </TouchableOpacity>

          <View style={s.divider} />

          {/* About and privacy */}
          <TouchableOpacity
            style={s.row}
            onPress={() => {
              vib();
              setAboutOpen((v) => !v);
            }}
            accessibilityRole="button"
            accessibilityLabel="About and privacy"
          >
            <View style={s.rowInfo}>
              <Text style={s.rowTitle}>About and privacy</Text>
              <Text style={s.rowSub}>v{APP_VERSION}</Text>
            </View>
            <Text style={s.rowValue}>{aboutOpen ? 'Hide' : 'View ›'}</Text>
          </TouchableOpacity>

          {aboutOpen ? (
            <View style={s.expandBox}>
              <Text style={s.aboutText}>{SAFETY_DISCLAIMER}</Text>
              <Text style={s.aboutText}>
                Online questions: Your question text goes through the Netra server to Google&apos;s
                service. Nothing is stored by Netra except daily request counts.
              </Text>
              <Text style={s.aboutText}>
                Weather data provided by the Norwegian Meteorological Institute (MET Norway) under
                the CC BY 4.0 license (api.met.no).
              </Text>
            </View>
          ) : null}
        </View>
      </ScrollView>

      {/* Bottom Floating Pill Tab Bar (Settings selected) */}
      <View style={s.tabWrap}>
        <View style={s.tabBar} accessibilityRole="tablist">
          {tabs.map((tab) => {
            const isSelected = tab.key === 'settings';
            const color = isSelected ? theme.tabActive : theme.tabInactive;
            const IconComp = tab.Icon;
            return (
              <TouchableOpacity
                key={tab.key}
                style={s.tabItem}
                onPress={tab.onPress}
                accessibilityRole="button"
                accessibilityLabel={tab.a11y}
                accessibilityState={{ selected: isSelected }}
              >
                <View
                  style={[
                    s.tabIconWrap,
                    isSelected && {
                      backgroundColor: theme.surfaceHigh,
                      borderRadius: 14,
                      paddingHorizontal: 10,
                    },
                  ]}
                >
                  <IconComp color={color} />
                </View>
                <Text
                  style={[s.tabLabel, { color }, isSelected && s.tabLabelSelected]}
                  numberOfLines={1}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Theme Picker Modal */}
      <Modal
        visible={themePickerOpen}
        transparent={true}
        animationType={reduceMotion ? 'none' : 'fade'}
        onRequestClose={() => setThemePickerOpen(false)}
      >
        <View style={s.pickerBackdrop}>
          <View style={s.pickerCard}>
            <View style={s.pickerHeader}>
              <Text style={s.pickerTitle} accessibilityRole="header">
                Choose Theme
              </Text>
              <TouchableOpacity
                style={s.pickerCloseBtn}
                onPress={() => {
                  vib();
                  setThemePickerOpen(false);
                }}
                accessibilityRole="button"
                accessibilityLabel="Close theme picker"
              >
                <Text style={s.pickerCloseText}>✕</Text>
              </TouchableOpacity>
            </View>

            {THEME_OPTIONS.map((opt) => {
              const selected = themeKey === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[s.pickerRow, selected && s.pickerRowSelected]}
                  onPress={() => {
                    vib();
                    onSelectTheme(opt.key);
                  }}
                  accessibilityRole="radio"
                  accessibilityLabel={opt.label}
                  accessibilityState={{ checked: selected }}
                >
                  <View style={s.pickerSwatchWrap}>
                    <View
                      style={[
                        s.pickerSwatch,
                        opt.key === 'light' && { backgroundColor: '#F7F9FF', borderColor: '#005CAD' },
                        opt.key === 'dark' && { backgroundColor: '#1C1C1E', borderColor: '#4DA3FF' },
                        opt.key === 'hc' && { backgroundColor: '#000000', borderColor: '#FFD400', borderWidth: 3 },
                        opt.key === 'auto' && { backgroundColor: '#8EC5FF', borderColor: '#005CAD' },
                      ]}
                    />
                  </View>
                  <View style={s.rowInfo}>
                    <Text style={s.rowTitle}>{opt.label}</Text>
                    {opt.sub ? <Text style={s.rowSub}>{opt.sub}</Text> : null}
                  </View>
                  <View style={[s.tickCircle, selected && s.tickCircleSelected]}>
                    <Text style={[s.tickText, selected && s.tickTextSelected]}>
                      {selected ? '✓' : ''}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}

            <TouchableOpacity
              style={s.applyBtn}
              onPress={() => {
                vib();
                setThemePickerOpen(false);
              }}
              accessibilityRole="button"
              accessibilityLabel="Apply Theme"
            >
              <Text style={s.applyBtnText}>Apply Theme</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

function makeStyles(t: NetraTheme) {
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: t.background,
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingVertical: 10,
      gap: 10,
    },
    backBtn: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: t.surface,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: t.useBorderElevation ? 2 : 1,
      borderColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
    },
    backGlyph: {
      fontSize: 24,
      fontWeight: '700',
      color: t.onSurface,
    },
    topTitle: {
      flex: 1,
      fontSize: 26,
      fontWeight: '700',
      color: t.onSurface,
    },
    voiceReadyPill: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: t.surfaceHigh,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: R.full,
      gap: 6,
    },
    voiceDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: t.success,
    },
    voiceReadyText: {
      fontSize: 16,
      fontWeight: '600',
      color: t.primary,
    },
    scroll: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: 16,
      paddingBottom: 24,
    },
    pageSub: {
      fontSize: 17,
      color: t.onSurfaceVariant,
      lineHeight: 24,
      marginBottom: 16,
    },
    sectionLabel: {
      fontSize: 16,
      fontWeight: '700',
      color: t.primary,
      letterSpacing: 0.6,
      marginTop: 8,
      marginBottom: 8,
    },
    groupCard: {
      backgroundColor: t.surface,
      borderRadius: 24,
      borderWidth: t.useBorderElevation ? 2 : 1,
      borderColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
      marginBottom: 14,
      overflow: 'hidden',
    },
    row: {
      minHeight: 68,
      paddingHorizontal: 16,
      paddingVertical: 12,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    rowInfo: {
      flex: 1,
    },
    rowTitle: {
      fontSize: 18,
      fontWeight: '700',
      color: t.onSurface,
    },
    rowSub: {
      fontSize: 16,
      color: t.onSurfaceVariant,
      marginTop: 2,
    },
    rowValue: {
      fontSize: 17,
      fontWeight: '700',
      color: t.primary,
    },
    divider: {
      height: 1,
      backgroundColor: t.outlineVariant,
      marginHorizontal: 16,
    },
    stepperGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    stepperBtn: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: t.surfaceHigh,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: t.useBorderElevation ? 2 : 0,
      borderColor: t.borderElevation,
    },
    stepperText: {
      fontSize: 22,
      fontWeight: '700',
      color: t.onSurface,
    },
    volPct: {
      fontSize: 17,
      fontWeight: '700',
      color: t.onSurface,
      minWidth: 46,
      textAlign: 'center',
    },
    chipBtn: {
      minWidth: 48,
      height: 48,
      borderRadius: 16,
      backgroundColor: t.surfaceHigh,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chipBtnActive: {
      backgroundColor: t.primary,
    },
    chipText: {
      fontSize: 16,
      fontWeight: '700',
      color: t.onSurface,
    },
    chipTextActive: {
      color: t.onPrimary,
    },
    expandBox: {
      paddingHorizontal: 16,
      paddingBottom: 14,
      gap: 8,
    },
    expandBtnRow: {
      flexDirection: 'row',
      gap: 8,
    },
    primarySmallBtn: {
      flex: 1,
      minHeight: 48,
      borderRadius: 14,
      backgroundColor: t.primary,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 12,
    },
    primarySmallText: {
      fontSize: 16,
      fontWeight: '700',
      color: t.onPrimary,
    },
    dangerSmallBtn: {
      minWidth: 88,
      minHeight: 48,
      borderRadius: 14,
      backgroundColor: t.error,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 12,
    },
    dangerSmallText: {
      fontSize: 16,
      fontWeight: '700',
      color: '#FFFFFF',
    },
    input: {
      minHeight: 52,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: t.outline,
      backgroundColor: t.background,
      color: t.onSurface,
      paddingHorizontal: 12,
      fontSize: 17,
    },
    aboutText: {
      fontSize: 16,
      lineHeight: 22,
      color: t.onSurfaceVariant,
    },
    tabWrap: {
      paddingHorizontal: 12,
      paddingBottom: S.sm,
      paddingTop: 6,
      backgroundColor: t.background,
    },
    tabBar: {
      width: '100%',
      minHeight: 80,
      backgroundColor: t.tabBackground,
      borderRadius: R.full,
      paddingHorizontal: 10,
      paddingVertical: 6,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      borderWidth: t.useBorderElevation ? 2 : 1,
      borderColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
    },
    tabItem: {
      minHeight: 64,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabIconWrap: {
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabLabel: {
      fontSize: 16,
      fontWeight: '600',
      lineHeight: 20,
      marginTop: 2,
      textAlign: 'center',
    },
    tabLabelSelected: {
      fontWeight: '700',
    },
    // Theme Picker Modal
    pickerBackdrop: {
      flex: 1,
      backgroundColor: 'rgba(11, 18, 32, 0.65)',
      justifyContent: 'center',
      padding: 20,
    },
    pickerCard: {
      backgroundColor: t.surface,
      borderRadius: 28,
      padding: 20,
      borderWidth: t.useBorderElevation ? 2 : 1,
      borderColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
    },
    pickerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 14,
    },
    pickerTitle: {
      fontSize: 24,
      fontWeight: '700',
      color: t.onSurface,
    },
    pickerCloseBtn: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: t.surfaceHigh,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pickerCloseText: {
      fontSize: 20,
      fontWeight: '700',
      color: t.onSurface,
    },
    pickerRow: {
      minHeight: 68,
      borderRadius: 20,
      paddingHorizontal: 14,
      paddingVertical: 10,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginBottom: 8,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    pickerRowSelected: {
      backgroundColor: t.surfaceHigh,
      borderColor: t.primary,
      borderWidth: 2,
    },
    pickerSwatchWrap: {
      width: 36,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pickerSwatch: {
      width: 30,
      height: 30,
      borderRadius: 15,
      borderWidth: 2,
    },
    tickCircle: {
      width: 32,
      height: 32,
      borderRadius: 16,
      borderWidth: 2,
      borderColor: t.outlineVariant,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tickCircleSelected: {
      backgroundColor: t.primary,
      borderColor: t.primary,
    },
    tickText: {
      fontSize: 18,
      fontWeight: '800',
      color: 'transparent',
    },
    tickTextSelected: {
      color: t.onPrimary,
    },
    applyBtn: {
      minHeight: 64,
      borderRadius: 32,
      backgroundColor: t.primary,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 10,
    },
    applyBtnText: {
      fontSize: 18,
      fontWeight: '700',
      color: t.onPrimary,
    },
  });
}
