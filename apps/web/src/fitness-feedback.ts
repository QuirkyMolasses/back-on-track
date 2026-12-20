// Same quiet Web Audio approach as Pomodoro, with a shorter confirmation envelope.
let audio: AudioContext | undefined;
export function armFitnessSound() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  } catch {
    /* Audio is optional; browser gesture restrictions must not block saving. */
  }
}
export function playFitnessSound() {
  if (!audio || audio.state !== 'running') return;
  try {
    for (const [i, frequency] of [523.25, 659.25, 783.99].entries()) {
      const oscillator = audio.createOscillator(),
        gain = audio.createGain(),
        start = audio.currentTime + i * 0.075;
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.025, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.24);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    }
  } catch {
    /* A closed audio device must not change an already saved activity. */
  }
}
