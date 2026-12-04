import React, { useEffect, useState } from 'react';
import { SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

const API_BASE = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3000';

export default function App() {
  const [tab, setTab] = useState<'feed' | 'explore' | 'shorts' | 'messages' | 'profile'>('feed');
  const [posts, setPosts] = useState<any[]>([]);

  useEffect(() => {
    fetch(`${API_BASE}/api/posts`)
      .then((r) => r.json())
      .then((d) => setPosts(d.posts || []))
      .catch(() => {});
  }, []);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Wheel of Words</Text>
        <Text style={styles.subtitle}>Connect. Create. Share. Express.</Text>
      </View>

      <ScrollView style={styles.body}>
        {posts.map((p) => (
          <View key={p.id} style={styles.card}>
            <Text style={styles.author}>@{p.author?.username}</Text>
            <Text style={styles.caption}>{p.caption}</Text>
          </View>
        ))}
      </ScrollView>

      <View style={styles.tabBar}>
        {(['feed', 'explore', 'shorts', 'messages', 'profile'] as const).map((t) => (
          <TouchableOpacity key={t} onPress={() => setTab(t)} style={styles.tabBtn}>
            <Text style={[styles.tabText, tab === t && styles.tabTextActive]}>{t.toUpperCase()}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#090B10' },
  header: { padding: 16, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.08)' },
  title: { color: '#FFFFFF', fontSize: 18, fontWeight: '700' },
  subtitle: { color: '#9699A5', fontSize: 12, marginTop: 2 },
  body: { flex: 1, padding: 16 },
  card: { backgroundColor: '#111318', borderRadius: 18, padding: 14, marginBottom: 12 },
  author: { color: '#B9A5FF', fontSize: 12, fontWeight: '600', marginBottom: 4 },
  caption: { color: '#FFFFFF', fontSize: 14 },
  tabBar: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 12, backgroundColor: '#111318' },
  tabBtn: { paddingHorizontal: 8, paddingVertical: 6 },
  tabText: { color: '#9699A5', fontSize: 11, fontWeight: '600' },
  tabTextActive: { color: '#8B5CF6' },
});
