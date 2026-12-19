/** Keep presets at similar playback levels while leaving headroom for loud syllables. */
export function voiceGain(samples: Float32Array): number {
  let peak = 0;
  let energy = 0;
  let count = 0;
  for (const sample of samples) {
    const amplitude = Math.abs(sample);
    peak = Math.max(peak, amplitude);
    if (amplitude > 0.003) {
      energy += sample * sample;
      count++;
    }
  }
  if (!count || !Number.isFinite(peak)) return 1;
  const rms = Math.sqrt(energy / count);
  return Math.min(4, 0.94 / peak, 0.12 / rms);
}
