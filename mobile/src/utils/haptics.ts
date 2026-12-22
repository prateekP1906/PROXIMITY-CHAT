import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

export async function hapticZoneShift(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.selectionAsync();
  } catch {
    // Haptics unavailable on this device/simulator.
  }
}

export async function hapticWaveSent(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  } catch {
    // Haptics unavailable on this device/simulator.
  }
}

export async function hapticWaveMatched(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } catch {
    // Haptics unavailable on this device/simulator.
  }
}
