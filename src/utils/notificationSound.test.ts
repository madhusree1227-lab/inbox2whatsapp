import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveSoundConfigForPriority,
  shouldPlayWhatsAppAlertSound,
} from './notificationSound';

test('resolveSoundConfigForPriority selects critical preset and flag only for CRITICAL priority', () => {
  const prefs = {
    soundPreset: 'bell' as const,
    criticalSoundPreset: 'alarm' as const,
  };

  assert.deepEqual(resolveSoundConfigForPriority('CRITICAL', prefs), {
    preset: 'alarm',
    isCritical: true,
  });

  assert.deepEqual(resolveSoundConfigForPriority('IMPORTANT', prefs), {
    preset: 'bell',
    isCritical: false,
  });

  assert.deepEqual(resolveSoundConfigForPriority('NORMAL', prefs), {
    preset: 'bell',
    isCritical: false,
  });
});

test('shouldPlayWhatsAppAlertSound plays only for confirmed, non-spam sends with sound enabled', () => {
  assert.equal(
    shouldPlayWhatsAppAlertSound({ confirmed: true, soundEnabled: true, isSpam: false }),
    true
  );
  assert.equal(
    shouldPlayWhatsAppAlertSound({ confirmed: false, soundEnabled: true, isSpam: false }),
    false
  );
  assert.equal(
    shouldPlayWhatsAppAlertSound({ confirmed: true, soundEnabled: false, isSpam: false }),
    false
  );
  assert.equal(
    shouldPlayWhatsAppAlertSound({ confirmed: true, soundEnabled: true, isSpam: true }),
    false
  );
});
