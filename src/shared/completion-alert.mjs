// A single completion batch chooses an alert surface at delivery time.
// The custom chime uses the renderer only when it is visible and ready.
// Without a renderer, the system notification supplies the sound.
export function completionAlertPolicy({ notifications, completionSound, completionSoundVolume,
  rendererReady, focused, nativeSupported }) {
  const wantsSound = Boolean(completionSound) && Number(completionSoundVolume ?? 50) > 0;
  const toast = Boolean(notifications && rendererReady && (focused || !nativeSupported));
  const native = Boolean(notifications && nativeSupported && !toast);
  const sound = Boolean(wantsSound && rendererReady);
  return { toast, native, sound, silent: !wantsSound || sound };
}
