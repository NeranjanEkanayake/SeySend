import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { colors } from "./ui";

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function AudioPlayer({ url }: { url: string }) {
  const player = useAudioPlayer(url);
  const status = useAudioPlayerStatus(player);

  const toggle = () => {
    if (status.playing) return player.pause();
    if (status.didJustFinish || (status.duration && status.currentTime >= status.duration)) player.seekTo(0);
    player.play();
  };

  const progress = status.duration ? Math.min(1, status.currentTime / status.duration) : 0;
  return (
    <View style={s.row}>
      <Pressable onPress={toggle} hitSlop={8}>
        <Ionicons name={status.playing ? "pause-circle" : "play-circle"} size={36} color={colors.primary} />
      </Pressable>
      <View style={s.track}>
        <View style={[s.fill, { width: `${progress * 100}%` }]} />
      </View>
      <Text style={s.time}>{fmt(status.playing ? status.currentTime : status.duration || 0)}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", minWidth: 200 },
  track: { flex: 1, height: 4, backgroundColor: "#C9D3DD", borderRadius: 2, marginHorizontal: 8 },
  fill: { height: 4, backgroundColor: colors.primary, borderRadius: 2 },
  time: { fontSize: 12, color: colors.muted, minWidth: 34 },
});
