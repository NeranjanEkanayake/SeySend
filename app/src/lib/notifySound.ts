import { createAudioPlayer, setAudioModeAsync } from "expo-audio";

let lastPlayedAt = 0;
let audioReady = false;

const messageSound = require("../../assets/sounds/message.wav");

async function ensureAudio() {
  if (audioReady) return;
  await setAudioModeAsync({
    playsInSilentMode: true,
    allowsRecording: false,
    interruptionMode: "mixWithOthers",
  });
  audioReady = true;
}

/** Play the bundled dual-chime on web, Electron, and native. */
async function playBundledTone() {
  try {
    await ensureAudio();
    const player = createAudioPlayer(messageSound);
    player.volume = 1;
    player.play();
    setTimeout(() => {
      try {
        player.remove();
      } catch {
        /* already released */
      }
    }, 1300);
  } catch {
    /* autoplay / asset issues */
  }
}

/** New-message tone. Debounced so burst updates don't stack. */
export function playMessageTone() {
  const now = Date.now();
  if (now - lastPlayedAt < 1100) return;
  lastPlayedAt = now;
  void playBundledTone();
}
