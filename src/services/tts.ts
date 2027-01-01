/**
 * Offline Web Speech API wrapper that prioritizes zh-HK (Cantonese) voices.
 * No network is used: only voices already installed on the device.
 */

export const DEFAULT_TTS_RATE = 0.95;
export const TTS_LANG = 'zh-HK';

export function isTtsSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

export function getAvailableVoices(): SpeechSynthesisVoice[] {
  if (!isTtsSupported()) return [];
  return window.speechSynthesis.getVoices();
}

function normLang(voice: SpeechSynthesisVoice): string {
  return voice.lang.replace('_', '-').toLowerCase();
}

function isCantonese(voice: SpeechSynthesisVoice): boolean {
  const lang = normLang(voice);
  return lang === 'zh-hk' || lang === 'yue-hk' || lang === 'yue' || lang.startsWith('yue-');
}

/**
 * Priority: local zh-HK/yue → any zh-HK/yue → local zh-TW → any zh-TW.
 * Returns null when none exist (caller still speaks with `lang = zh-HK`).
 */
export function pickPreferredZhHkVoice(
  voices: readonly SpeechSynthesisVoice[],
  preferredVoiceURI?: string | null,
): SpeechSynthesisVoice | null {
  if (preferredVoiceURI) {
    const chosen = voices.find((v) => v.voiceURI === preferredVoiceURI);
    if (chosen) return chosen;
  }
  const isTw = (v: SpeechSynthesisVoice) => normLang(v) === 'zh-tw';
  return (
    voices.find((v) => isCantonese(v) && v.localService) ??
    voices.find((v) => isCantonese(v)) ??
    voices.find((v) => isTw(v) && v.localService) ??
    voices.find((v) => isTw(v)) ??
    null
  );
}

/** Voices load asynchronously on many browsers; returns an unsubscribe fn. */
export function subscribeVoicesChanged(callback: () => void): () => void {
  if (!isTtsSupported()) return () => undefined;
  const synth = window.speechSynthesis;
  synth.addEventListener('voiceschanged', callback);
  return () => synth.removeEventListener('voiceschanged', callback);
}

export interface SpeakOptions {
  rate?: number;
  voiceURI?: string | null;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

/** Cancels any queued speech first, then speaks `text` in zh-HK. */
export function speakZhHk(text: string, options: SpeakOptions = {}): boolean {
  if (!isTtsSupported() || text.trim() === '') return false;
  const synth = window.speechSynthesis;
  synth.cancel();

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = TTS_LANG;
  utterance.rate = options.rate ?? DEFAULT_TTS_RATE;
  const voice = pickPreferredZhHkVoice(synth.getVoices(), options.voiceURI);
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang || TTS_LANG;
  }
  utterance.onend = () => options.onEnd?.();
  utterance.onerror = (event) => options.onError?.(event.error);
  synth.speak(utterance);
  return true;
}

export function stopSpeaking(): void {
  if (isTtsSupported()) window.speechSynthesis.cancel();
}
