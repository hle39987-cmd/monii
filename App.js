import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Animated, FlatList, PanResponder, Pressable, RefreshControl, SafeAreaView,
  ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as SecureStore from 'expo-secure-store';
import * as LocalAuth from 'expo-local-authentication';
import * as Haptics from 'expo-haptics';
import { fetchVercel, fetchNetlify, killProject, resumeProject, rollback } from './src/api';

const C = { bg: '#0b0d12', card: '#151922', line: '#232a37', text: '#f2f4f8', dim: '#8a93a6', ok: '#2ecc71', warn: '#f5a623', bad: '#ff4d4f', accent: '#6c8cff' };
const TABS = ['Radar', 'Grid', 'Insights', 'Settings'];

async function gate(reason) {
  try {
    const hw = await LocalAuth.hasHardwareAsync();
    const enrolled = await LocalAuth.isEnrolledAsync();
    if (!hw || !enrolled) return true;
    const r = await LocalAuth.authenticateAsync({ promptMessage: reason });
    return r.success;
  } catch { return true; }
}

function SwipeToArm({ label, onArmed }) {
  const W = 280, H = 48;
  const x = useRef(new Animated.Value(0)).current;
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderMove: (_, g) => x.setValue(Math.max(0, Math.min(g.dx, W - H))),
    onPanResponderRelease: (_, g) => {
      if (g.dx >= (W - H) * 0.85) { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning); onArmed(); }
      Animated.spring(x, { toValue: 0, useNativeDriver: false }).start();
    },
  })).current;
  return (
    <View style={[s.swipe, { width: W, height: H }]}>
      <Text style={s.swipeText}>{label}</Text>
      <Animated.View {...pan.panHandlers} style={[s.knob, { width: H, height: H, transform: [{ translateX: x }] }]}>
        <Text style={{ color: '#fff', fontSize: 20 }}>›</Text>
      </Animated.View>
    </View>
  );
}

const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

export default function App() {
  const [tab, setTab] = useState('Radar');
  const [tokens, setTokens] = useState({ vercel: '', vercelTeam: '', netlify: '' });
  const [data, setData] = useState({ projects: [], deployments: [] });
  const [filter, setFilter] = useState('all');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      try { const raw = await SecureStore.getItemAsync('tokens'); if (raw) setTokens((t) => ({ ...t, ...JSON.parse(raw) })); } catch {}
    })();
  }, []);

  const refresh = useCallback(async (t = tokens) => {
    setBusy(true); setErr('');
    const out = { projects: [], deployments: [] };
    const errs = [];
    if (t.vercel) try { const v = await fetchVercel(t.vercel, t.vercelTeam); out.projects.push(...v.projects); out.deployments.push(...v.deployments); } catch (e) { errs.push('Vercel: ' + e.message); }
    if (t.netlify) try { const n = await fetchNetlify(t.netlify); out.projects.push(...n.projects); out.deployments.push(...n.deployments); } catch (e) { errs.push('Netlify: ' + e.message); }
    out.deployments.sort((a, b) => b.created - a.created);
    setData(out); setErr(errs.join('\n')); setBusy(false);
  }, [tokens]);

  useEffect(() => { if (tokens.vercel || tokens.netlify) refresh(); }, [tokens.vercel, tokens.netlify]);
  useEffect(() => { const id = setInterval(() => refresh(), 60000); return () => clearInterval(id); }, [refresh]);

  const save = async (t) => { setTokens(t); try { await SecureStore.setItemAsync('tokens', JSON.stringify(t)); } catch {} };

  const doKill = async (p) => {
    if (!(await gate('Xác nhận tắt dự án'))) return;
    try { await killProject(p, tokens); Alert.alert('Đã tắt', p.name); refresh(); } catch (e) { Alert.alert('Lỗi', e.message); }
  };
  const doResume = async (p) => {
    try { await resumeProject(p, tokens); refresh(); } catch (e) { Alert.alert('Lỗi', e.message); }
  };
  const doRollback = async (d) => {
    if (!(await gate('Xác nhận rollback'))) return;
    try { await rollback(d, tokens); Alert.alert('Đã rollback', d.project); refresh(); } catch (e) { Alert.alert('Lỗi', e.message); }
  };

  const day = Date.now() - 86400000;
  const stats = useMemo(() => {
    const recent = data.deployments.filter((d) => d.created > day);
    const burn = {};
    recent.forEach((d) => { burn[d.project] = (burn[d.project] || 0) + 1; });
    const hot = Object.entries(burn).sort((a, b) => b[1] - a[1]).slice(0, 5);
    return {
      recent: recent.length, building: data.deployments.filter((d) => d.state === 'building').length,
      failed24: recent.filter((d) => d.state === 'failed').length, hot,
    };
  }, [data]);

  const liveCount = data.projects.filter((p) => !p.paused).length;
  const pausedCount = data.projects.length - liveCount;

  const idlePreviews = data.deployments.filter((d) => d.target !== 'production' && Date.now() - d.created > 14 * 86400000);
  const filtered = data.deployments.filter((d) => filter === 'all' || d.state === filter);

  const Card = ({ children, style }) => <View style={[s.card, style]}>{children}</View>;

  return (
    <SafeAreaView style={s.root}>
      <StatusBar style="light" />
      <View style={s.header}><Text style={s.title}>DeployWatch</Text></View>
      {!tokens.vercel && !tokens.netlify && tab !== 'Settings' && (
        <Pressable onPress={() => setTab('Settings')}><Card><Text style={s.text}>Chưa có token. Vào Settings để dán token Vercel / Netlify.</Text></Card></Pressable>
      )}
      {!!err && <Card><Text style={{ color: C.bad }}>{err}</Text></Card>}

      {tab === 'Radar' && (
        <ScrollView refreshControl={<RefreshControl refreshing={busy} onRefresh={() => refresh()} tintColor={C.accent} />} contentContainerStyle={{ padding: 16 }}>
          <Card>
            <Text style={s.dim}>Project đang chạy</Text>
            <Text style={s.hero}>{liveCount}<Text style={s.dim}> / {data.projects.length}</Text></Text>
            <Text style={s.dim}>{pausedCount ? `${pausedCount} project đang bị tắt` : 'Tất cả đang hoạt động'}</Text>
          </Card>
          <View style={s.row}>
            <Card style={s.half}><Text style={s.dim}>Deploy 24h</Text><Text style={s.big}>{stats.recent}</Text></Card>
            <Card style={s.half}><Text style={s.dim}>Đang build</Text><Text style={s.big}>{stats.building}</Text></Card>
            <Card style={s.half}><Text style={s.dim}>Lỗi 24h</Text><Text style={[s.big, stats.failed24 && { color: C.bad }]}>{stats.failed24}</Text></Card>
          </View>
          <Text style={s.section}>Project đốt nhiều nhất (số deploy 24h)</Text>
          {stats.hot.length === 0 && <Text style={s.dim}>Không có hoạt động.</Text>}
          {stats.hot.map(([name, n]) => <Card key={name}><Text style={s.text}>{name} — {n} deploy</Text></Card>)}
          <Text style={s.section}>Kill switch</Text>
          {data.projects.map((p) => (
            <Card key={p.provider + p.id}>
              <Text style={s.text}>{p.name} <Text style={s.dim}>({p.provider})</Text></Text>
              {p.paused
                ? <Pressable onPress={() => doResume(p)} style={s.btn}><Text style={s.btnText}>Đang tắt — Bật lại</Text></Pressable>
                : <View style={{ marginTop: 10 }}><SwipeToArm label="Vuốt để tắt →" onArmed={() => doKill(p)} /></View>}
            </Card>
          ))}
        </ScrollView>
      )}

      {tab === 'Grid' && (
        <View style={{ flex: 1 }}>
          <View style={[s.row, { padding: 12 }]}>
            {['all', 'live', 'building', 'failed'].map((f) => (
              <Pressable key={f} onPress={() => setFilter(f)} style={[s.chip, filter === f && { backgroundColor: C.accent }]}><Text style={s.text}>{f}</Text></Pressable>
            ))}
          </View>
          <FlatList
            data={filtered} keyExtractor={(d) => d.provider + d.id}
            refreshControl={<RefreshControl refreshing={busy} onRefresh={() => refresh()} tintColor={C.accent} />}
            contentContainerStyle={{ padding: 12 }}
            renderItem={({ item: d }) => (
              <Card>
                <Text style={s.text}>{d.project} <Text style={s.dim}>· {d.provider} · {d.target}</Text></Text>
                <Text style={{ color: d.state === 'live' ? C.ok : d.state === 'failed' ? C.bad : C.warn }}>{d.state} · {ago(d.created)} trước</Text>
                {d.state === 'live' && (
                  <Pressable onPress={() => Alert.alert('Rollback', `Về deploy này của ${d.project}?`, [{ text: 'Hủy' }, { text: 'Rollback', style: 'destructive', onPress: () => doRollback(d) }])} style={s.btn}>
                    <Text style={s.btnText}>Rollback về bản này</Text>
                  </Pressable>
                )}
              </Card>
            )}
          />
        </View>
      )}

      {tab === 'Insights' && (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          {stats.failed24 >= 3 && <Card><Text style={{ color: C.bad }}>{stats.failed24} deploy lỗi trong 24h — build có thể đang lặp lỗi và tốn build minutes.</Text></Card>}
          {stats.hot[0] && stats.hot[0][1] >= 10 && <Card><Text style={{ color: C.warn }}>{stats.hot[0][0]} deploy {stats.hot[0][1]} lần/24h — kiểm tra vòng lặp CI.</Text></Card>}
          <Card><Text style={s.text}>Preview cũ (&gt;14 ngày): {idlePreviews.length}</Text><Text style={s.dim}>Có thể dọn để giảm lưu trữ.</Text></Card>
          {stats.failed24 < 3 && <Text style={s.dim}>Chưa có cảnh báo nào.</Text>}
        </ScrollView>
      )}

      {tab === 'Settings' && (
        <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
          {[['vercel', 'Vercel token'], ['vercelTeam', 'Vercel Team ID (tùy chọn)'], ['netlify', 'Netlify token']].map(([k, label]) => (
            <View key={k} style={{ marginBottom: 14 }}>
              <Text style={s.dim}>{label}</Text>
              <TextInput
                style={s.input} value={tokens[k]} autoCapitalize="none" autoCorrect={false}
                secureTextEntry={k === 'vercel' || k === 'netlify'}
                onChangeText={(v) => setTokens({ ...tokens, [k]: v })}
              />
            </View>
          ))}
          <Pressable style={s.btn} onPress={async () => { await save(tokens); refresh(tokens); setTab('Radar'); }}><Text style={s.btnText}>Lưu & tải dữ liệu</Text></Pressable>
          <Text style={[s.dim, { marginTop: 16 }]}>Token lưu mã hóa trong Keystore của máy, chỉ gửi tới api.vercel.com / api.netlify.com.</Text>
        </ScrollView>
      )}

      <View style={s.tabbar}>
        {TABS.map((t) => (
          <Pressable key={t} onPress={() => setTab(t)} style={s.tab}><Text style={{ color: tab === t ? C.accent : C.dim, fontWeight: '600' }}>{t}</Text></Pressable>
        ))}
      </View>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingTop: 28 },
  header: { paddingHorizontal: 16, paddingVertical: 10 },
  title: { color: C.text, fontSize: 22, fontWeight: '800' },
  card: { backgroundColor: C.card, borderRadius: 14, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: C.line },
  text: { color: C.text, fontSize: 15 },
  dim: { color: C.dim, fontSize: 13 },
  hero: { color: C.text, fontSize: 40, fontWeight: '800', marginVertical: 6 },
  big: { color: C.text, fontSize: 26, fontWeight: '700' },
  section: { color: C.dim, marginTop: 10, marginBottom: 8, fontSize: 13, textTransform: 'uppercase' },
  row: { flexDirection: 'row', gap: 8 },
  half: { flex: 1 },
  bar: { height: 8, backgroundColor: C.line, borderRadius: 4, overflow: 'hidden', marginBottom: 6 },
  fill: { height: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: C.card },
  btn: { backgroundColor: C.accent, borderRadius: 10, padding: 12, alignItems: 'center', marginTop: 10 },
  btnText: { color: '#fff', fontWeight: '700' },
  input: { backgroundColor: C.card, color: C.text, borderRadius: 10, padding: 12, marginTop: 6, borderWidth: 1, borderColor: C.line },
  tabbar: { flexDirection: 'row', borderTopWidth: 1, borderColor: C.line, backgroundColor: C.card },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 14 },
  swipe: { backgroundColor: '#3a1d1f', borderRadius: 24, justifyContent: 'center', alignItems: 'center', overflow: 'hidden' },
  swipeText: { color: C.bad, fontWeight: '700' },
  knob: { position: 'absolute', left: 0, backgroundColor: C.bad, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
});
