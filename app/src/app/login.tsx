import { useState } from "react";
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Redirect } from "expo-router";
import { useAuth } from "@/lib/auth";
import { Button, colors, ErrorText, Field, KeyboardAvoid } from "@/components/ui";

const LEGAL_LINKS = [
  { label: "Privacy Policy", url: "https://seyquantalabs.com/seysend/privacy" },
  { label: "Terms of Service", url: "https://seyquantalabs.com/seysend/terms" },
  { label: "Data Deletion", url: "https://seyquantalabs.com/seysend/data-deletion" },
] as const;

export default function LoginScreen() {
  const { user, signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (user) return <Redirect href="/" />;

  const submit = async () => {
    setLoading(true);
    setError(null);
    try {
      await signIn(email.trim(), password);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoid style={s.container}>
      <ScrollView
        contentContainerStyle={s.scroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={s.card}>
          <Image
            source={require("../../assets/brand/seysend-app-light-512.png")}
            style={s.logoImg}
            resizeMode="contain"
            accessibilityLabel="SeySend logo"
          />
          <Text style={s.title}>SeySend</Text>
          <Text style={s.subtitle}>Sign in with your SeySend account</Text>
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            placeholder="you@company.com"
          />
          <Field
            label="Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="password"
            placeholder="••••••••••"
            onSubmitEditing={submit}
          />
          <ErrorText>{error}</ErrorText>
          <Button title="Sign in" onPress={submit} loading={loading} disabled={!email || !password} />

          <View style={s.legalWrap}>
            <View style={s.legalRow}>
              {LEGAL_LINKS.map((item, idx) => (
                <View key={item.url} style={s.legalItem}>
                  {idx > 0 ? <Text style={s.legalDot}>·</Text> : null}
                  <Pressable
                    onPress={() => void Linking.openURL(item.url)}
                    accessibilityRole="link"
                    hitSlop={6}
                  >
                    <Text style={s.legalLink}>{item.label}</Text>
                  </Pressable>
                </View>
              ))}
            </View>
            <Text style={s.vendor}>Seyquanta Labs (Pvt) Ltd</Text>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoid>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.primaryDark },
  scroll: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: 16 },
  card: { backgroundColor: colors.card, borderRadius: 16, padding: 24, width: "100%", maxWidth: 420 },
  logoImg: {
    width: 68,
    height: 68,
    alignSelf: "center",
    marginBottom: 12,
  },
  title: { fontSize: 24, fontWeight: "700", textAlign: "center", color: colors.primaryDark },
  subtitle: { fontSize: 14, color: colors.muted, textAlign: "center", marginBottom: 20, marginTop: 4 },
  legalWrap: {
    marginTop: 20,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    alignItems: "center",
    gap: 6,
  },
  legalRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
  },
  legalItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  legalDot: { fontSize: 12, color: colors.muted },
  legalLink: { fontSize: 12, color: colors.primary, fontWeight: "500" },
  vendor: { fontSize: 11, color: colors.muted },
});
