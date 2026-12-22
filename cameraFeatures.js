import React, { memo, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  FlatList,
  Image,
  Modal,
  Platform,
  ScrollView,
  Settings,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import * as ImageManipulator from 'expo-image-manipulator';
import * as MediaLibrary from 'expo-media-library';
import * as Haptics from 'expo-haptics';
import { critiquePhoto } from './geminiService';

// Load expo-video only when compiled into the IPA
let ExpoVideo = null;
try {
  const { requireOptionalNativeModule } = require('expo-modules-core');
  if (requireOptionalNativeModule('ExpoVideo')) {
    ExpoVideo = require('expo-video');
  }
} catch {
  ExpoVideo = null;
}

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

const PREFS_KEY = 'framecoach_prefs_v1';
const PRESETS_KEY = 'framecoach_presets_v2';

// Your exact default photo & video settings
export const DEFAULT_PREFS = {
  aspectKey: '16:9',
  resolutionKey: '48',
  videoRes: '1080p',
  videoFps: 60,
  flashMode: 'off',
  timerSec: 0,
  evIndex: 20, // 0.0 EV
  gridType: 'thirds',
  spiralFlip: 0,
  levelEnabled: true,
  lowLightBoost: false,
  autoShoot: true,
  fullBleed: false, // True FOV ON
  coachMode: 'fast',
  scenePreset: 'auto',
  ghostPack: 'none',
  ghostOpacityIdx: 5, // 35%
};

export const DEFAULT_CUSTOM_PRESETS = [
  {
    id: 'travel',
    name: 'Travel',
    settings: {
      ...DEFAULT_PREFS,
      aspectKey: '16:9',
      resolutionKey: '48',
      scenePreset: 'landscape',
      gridType: 'thirds',
      ghostPack: 'none',
      fullBleed: false,
      autoShoot: true,
    },
  },
  {
    id: 'night',
    name: 'Night Street',
    settings: {
      ...DEFAULT_PREFS,
      aspectKey: '16:9',
      resolutionKey: '48',
      lowLightBoost: true,
      scenePreset: 'street',
      gridType: 'thirds',
      ghostPack: 'none',
      videoRes: '1080p',
      videoFps: 24,
      fullBleed: false,
    },
  },
  {
    id: 'portrait',
    name: 'Portrait',
    settings: {
      ...DEFAULT_PREFS,
      aspectKey: '4:3',
      resolutionKey: '48',
      scenePreset: 'portrait',
      gridType: 'thirds',
      ghostPack: 'none',
      autoShoot: true,
      fullBleed: false,
    },
  },
];

export const SCENE_PRESETS = [
  { key: 'auto', label: 'AUTO', icon: 'sparkles-outline' },
  { key: 'portrait', label: 'PORTRAIT', icon: 'person-outline' },
  { key: 'landscape', label: 'LANDSCAPE', icon: 'image-outline' },
  { key: 'street', label: 'STREET', icon: 'walk-outline' },
  { key: 'flatlay', label: 'FLAT-LAY', icon: 'cafe-outline' },
];

export const GHOST_PACKS = [
  { key: 'none', label: 'OFF' },
  { key: 'solo', label: 'SOLO' },
  { key: 'couple', label: 'COUPLE' },
  { key: 'arch', label: 'ARCH' },
  { key: 'flatlay', label: 'FLAT-LAY' },
];

export function loadSavedPrefs() {
  if (Platform.OS !== 'ios') return { ...DEFAULT_PREFS };
  try {
    const raw = Settings.get(PREFS_KEY);
    if (typeof raw === 'string' && raw.length > 2) {
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_PREFS, ...parsed };
    }
  } catch {
    // Fallback cleanly to defaults
  }
  return { ...DEFAULT_PREFS };
}

export function savePrefs(prefs) {
  if (Platform.OS !== 'ios') return;
  try {
    Settings.set({ [PREFS_KEY]: JSON.stringify(prefs) });
  } catch {
    // Ignore storage write errors
  }
}

export function loadCustomPresets() {
  if (Platform.OS !== 'ios') return DEFAULT_CUSTOM_PRESETS;
  try {
    const raw = Settings.get(PRESETS_KEY);
    if (typeof raw === 'string' && raw.length > 2) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length === 3) return parsed;
    }
  } catch {
    // Fallback to starter presets
  }
  return DEFAULT_CUSTOM_PRESETS;
}

export function saveCustomPresets(presets) {
  if (Platform.OS !== 'ios') return;
  try {
    Settings.set({ [PRESETS_KEY]: JSON.stringify(presets) });
  } catch {
    // Ignore storage write errors
  }
}

// Built-in minimalist vector pose & framing overlays
export const GhostPackOverlay = memo(function GhostPackOverlay({ pack, opacity }) {
  if (!pack || pack === 'none') return null;

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity }]}>
      {pack === 'solo' && (
        <Svg width="100%" height="100%" viewBox="0 0 100 160" preserveAspectRatio="xMidYMid meet">
          <Line x1="12" y1="42" x2="88" y2="42" stroke="#FFD60A" strokeWidth="0.6" strokeDasharray="3 3" />
          <Line x1="34" y1="22" x2="66" y2="22" stroke="#FFFFFF" strokeWidth="0.45" strokeDasharray="2 2" />
          <Circle cx="50" cy="44" r="13.5" fill="none" stroke="#FFFFFF" strokeWidth="1.0" />
          <Path
            d="M 18 118 C 20 82 32 70 50 70 C 68 70 80 82 82 118"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.0"
          />
          <Line x1="50" y1="18" x2="50" y2="142" stroke="rgba(255,255,255,0.35)" strokeWidth="0.45" strokeDasharray="2 3" />
        </Svg>
      )}

      {pack === 'couple' && (
        <Svg width="100%" height="100%" viewBox="0 0 100 160" preserveAspectRatio="xMidYMid meet">
          <Line x1="10" y1="46" x2="90" y2="46" stroke="#FFD60A" strokeWidth="0.55" strokeDasharray="3 3" />
          <Circle cx="36" cy="47" r="11" fill="none" stroke="#FFFFFF" strokeWidth="0.95" />
          <Path d="M 12 118 C 14 86 22 72 36 72 C 44 72 49 77 52 84" fill="none" stroke="#FFFFFF" strokeWidth="0.95" />
          <Circle cx="64" cy="49" r="11" fill="none" stroke="#FFFFFF" strokeWidth="0.95" />
          <Path d="M 48 84 C 51 77 56 72 64 72 C 78 72 86 86 88 118" fill="none" stroke="#FFFFFF" strokeWidth="0.95" />
          <Circle cx="50" cy="48" r="1.4" fill="#FFD60A" />
        </Svg>
      )}

      {pack === 'arch' && (
        <Svg width="100%" height="100%" viewBox="0 0 100 160" preserveAspectRatio="none">
          <Line x1="15" y1="0" x2="15" y2="160" stroke="#FFFFFF" strokeWidth="0.6" />
          <Line x1="85" y1="0" x2="85" y2="160" stroke="#FFFFFF" strokeWidth="0.6" />
          <Line x1="50" y1="0" x2="50" y2="160" stroke="#FFD60A" strokeWidth="0.55" strokeDasharray="3 3" />
          <Line x1="50" y1="80" x2="0" y2="0" stroke="rgba(255,255,255,0.65)" strokeWidth="0.55" />
          <Line x1="50" y1="80" x2="100" y2="0" stroke="rgba(255,255,255,0.65)" strokeWidth="0.55" />
          <Line x1="50" y1="80" x2="0" y2="160" stroke="rgba(255,255,255,0.65)" strokeWidth="0.55" />
          <Line x1="50" y1="80" x2="100" y2="160" stroke="rgba(255,255,255,0.65)" strokeWidth="0.55" />
          <Circle cx="50" cy="80" r="3.2" fill="none" stroke="#FFD60A" strokeWidth="0.85" />
        </Svg>
      )}

      {pack === 'flatlay' && (
        <Svg width="100%" height="100%" viewBox="0 0 100 160" preserveAspectRatio="xMidYMid meet">
          <Rect x="10" y="16" width="80" height="128" rx="4" fill="none" stroke="#FFFFFF" strokeWidth="0.7" strokeDasharray="3 3" />
          <Circle cx="50" cy="80" r="24" fill="none" stroke="#FFD60A" strokeWidth="0.95" />
          <Circle cx="76" cy="40" r="9.5" fill="none" stroke="#FFFFFF" strokeWidth="0.75" />
          <Rect x="18" y="114" width="22" height="18" rx="3" fill="none" stroke="#FFFFFF" strokeWidth="0.75" />
          <Line x1="46" y1="80" x2="54" y2="80" stroke="#FFD60A" strokeWidth="0.7" />
          <Line x1="50" y1="76" x2="50" y2="84" stroke="#FFD60A" strokeWidth="0.7" />
        </Svg>
      )}
    </View>
  );
});

const InlineVideoPlayer = memo(function InlineVideoPlayer({ uri }) {
  const player = ExpoVideo.useVideoPlayer(uri, (p) => {
    p.loop = true;
    p.play();
  });

  return (
    <ExpoVideo.VideoView
      player={player}
      style={styles.reviewFullVideo}
      contentFit="contain"
      nativeControls={true}
    />
  );
});

function getImageDims(uri) {
  return new Promise((resolve) => {
    Image.getSize(
      uri,
      (width, height) => resolve({ width, height }),
      () => resolve({ width: 0, height: 0 })
    );
  });
}

function hasMeaningfulCrop(box) {
  if (!Array.isArray(box) || box.length !== 4) return false;
  const [ymin, xmin, ymax, xmax] = box;
  return ymin > 18 || xmin > 18 || ymax < 982 || xmax < 982;
}

export const GalleryReviewModal = memo(function GalleryReviewModal({
  visible,
  items,
  activeIndex,
  coachMode,
  onSelectIndex,
  onClose,
  onShare,
  onDelete,
  onSaveCroppedItem,
}) {
  const flatListRef = useRef(null);
  const safeIndex = Math.max(0, Math.min(activeIndex, Math.max(0, items.length - 1)));
  const current = items[safeIndex];

  const [critiqueByUri, setCritiqueByUri] = useState({});
  const [isScoring, setIsScoring] = useState(false);
  const [isCropping, setIsCropping] = useState(false);

  useEffect(() => {
    if (visible && flatListRef.current && items.length > 0) {
      flatListRef.current.scrollToIndex({ index: safeIndex, animated: false });
    }
  }, [visible]);

  if (!visible || !current) return null;

  const activeCritique = critiqueByUri[current.uri] || null;

  const jumpToIndex = (idx) => {
    onSelectIndex(idx);
    flatListRef.current?.scrollToIndex({ index: idx, animated: true });
  };

  const resolveLocalFileUri = async (item) => {
    if (item.uri && item.uri.startsWith('file://')) return item.uri;
    if (item.assetId) {
      try {
        const info = await MediaLibrary.getAssetInfoAsync(item.assetId);
        if (info?.localUri) return info.localUri;
      } catch {
        // Use original URI fallback
      }
    }
    return item.uri;
  };

  const handleRunCritique = async () => {
    if (current.isVideo || isScoring) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setIsScoring(true);

    try {
      const localUri = await resolveLocalFileUri(current);
      const prepared = await ImageManipulator.manipulateAsync(
        localUri,
        [{ resize: { width: 512 } }],
        { compress: 0.72, format: ImageManipulator.SaveFormat.JPEG, base64: true }
      );

      const res = await critiquePhoto(prepared.base64, coachMode);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setCritiqueByUri((prev) => ({ ...prev, [current.uri]: res }));
    } catch (err) {
      console.warn('AI Critique failed:', err.message);
      Alert.alert('AI Score Unavailable', 'Could not analyze this photo right now. Check your connection and try again.');
    } finally {
      setIsScoring(false);
    }
  };

  const handleApplySmartCrop = async () => {
    if (!activeCritique || !hasMeaningfulCrop(activeCritique.crop_box_2d) || isCropping) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setIsCropping(true);

    try {
      const localUri = await resolveLocalFileUri(current);
      const { width: imgW, height: imgH } = await getImageDims(localUri);
      if (imgW <= 0 || imgH <= 0) throw new Error('Unable to read image dimensions');

      const [ymin, xmin, ymax, xmax] = activeCritique.crop_box_2d;
      const originX = Math.max(0, Math.min(imgW - 64, Math.round((xmin / 1000) * imgW)));
      const originY = Math.max(0, Math.min(imgH - 64, Math.round((ymin / 1000) * imgH)));
      const cropW = Math.max(64, Math.min(imgW - originX, Math.round(((xmax - xmin) / 1000) * imgW)));
      const cropH = Math.max(64, Math.min(imgH - originY, Math.round(((ymax - ymin) / 1000) * imgH)));

      const cropped = await ImageManipulator.manipulateAsync(
        localUri,
        [{ crop: { originX, originY, width: cropW, height: cropH } }],
        { compress: 0.97, format: ImageManipulator.SaveFormat.JPEG }
      );

      await onSaveCroppedItem(cropped.uri);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      jumpToIndex(0);
    } catch (err) {
      console.warn('Smart Crop error:', err.message);
      Alert.alert('Smart Crop Failed', 'Could not apply crop to this image.');
    } finally {
      setIsCropping(false);
    }
  };

  const scoreColor =
    activeCritique?.score >= 8
      ? '#30D158'
      : activeCritique?.score >= 6.5
      ? '#FFD60A'
      : '#FF9F0A';

  return (
    <Modal visible={visible} animationType="fade" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={styles.reviewRoot}>
        <StatusBar barStyle="light-content" />

        <View style={styles.reviewTopBar}>
          <TouchableOpacity activeOpacity={0.75} onPress={onClose} style={styles.reviewIconBtn}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </TouchableOpacity>

          <Text style={styles.reviewCounterText}>
            {current.isVideo ? 'VIDEO' : 'PHOTO'} · {safeIndex + 1}/{items.length}
          </Text>

          <View style={{ width: 40 }} />
        </View>

        <View style={styles.reviewCanvas}>
          <FlatList
            ref={flatListRef}
            data={items}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            keyExtractor={(item, idx) => `${item.assetId || item.uri}-${idx}`}
            getItemLayout={(_, index) => ({ length: SCREEN_W, offset: SCREEN_W * index, index })}
            initialScrollIndex={safeIndex}
            onMomentumScrollEnd={(e) => {
              const nextIdx = Math.round(e.nativeEvent.contentOffset.x / SCREEN_W);
              if (nextIdx >= 0 && nextIdx < items.length && nextIdx !== safeIndex) {
                Haptics.selectionAsync();
                onSelectIndex(nextIdx);
              }
            }}
            renderItem={({ item, index }) => {
              const isCurrent = index === safeIndex;
              if (item.isVideo) {
                return (
                  <View style={styles.reviewSlide}>
                    {ExpoVideo && isCurrent ? (
                      <InlineVideoPlayer uri={item.uri} />
                    ) : (
                      <View style={styles.reviewVideoCard}>
                        <Ionicons name="videocam-outline" size={44} color="#FFD60A" />
                        <Text style={styles.reviewVideoTitle}>
                          {ExpoVideo ? 'Swipe to Play Video' : 'Rebuild IPA Once for Inline Video'}
                        </Text>
                        <Text style={styles.reviewVideoSub}>
                          {ExpoVideo
                            ? 'Video pauses automatically while swiping.'
                            : 'expo-video is ready in JS — run 1 build on GitHub Actions to enable inline playback, or tap Share below.'}
                        </Text>
                      </View>
                    )}
                  </View>
                );
              }

              return (
                <View style={styles.reviewSlide}>
                  <ScrollView
                    style={styles.reviewZoomScroll}
                    contentContainerStyle={styles.reviewZoomContent}
                    maximumZoomScale={4}
                    minimumZoomScale={1}
                    showsHorizontalScrollIndicator={false}
                    showsVerticalScrollIndicator={false}
                    centerContent
                    bouncesZoom
                  >
                    <Image
                      source={{ uri: item.uri }}
                      style={styles.reviewFullImage}
                      resizeMode="contain"
                    />
                  </ScrollView>
                </View>
              );
            }}
          />

          {/* Floating AI Shot Critique & Smart Crop Card */}
          {Boolean(activeCritique) && !current.isVideo && (
            <View style={styles.critiqueCardWrap}>
              <BlurView intensity={62} tint="dark" style={styles.critiqueGlass}>
                <View style={styles.critiqueHeader}>
                  <View style={[styles.scoreBadge, { borderColor: scoreColor }]}>
                    <Text style={[styles.scoreBadgeText, { color: scoreColor }]}>
                      {activeCritique.score.toFixed(1)}
                    </Text>
                    <Text style={styles.scoreOutOf}>/10</Text>
                  </View>
                  <Text style={styles.critiqueVerdict} numberOfLines={1}>
                    {activeCritique.verdict}
                  </Text>
                  <TouchableOpacity
                    activeOpacity={0.7}
                    onPress={() =>
                      setCritiqueByUri((prev) => {
                        const next = { ...prev };
                        delete next[current.uri];
                        return next;
                      })
                    }
                    style={styles.critiqueCloseHit}
                  >
                    <Ionicons name="close" size={16} color="rgba(255,255,255,0.75)" />
                  </TouchableOpacity>
                </View>

                {Boolean(activeCritique.strength) && (
                  <Text style={styles.critiqueLine}>
                    <Text style={{ color: '#30D158' }}>✓ </Text>
                    {activeCritique.strength}
                  </Text>
                )}

                {Boolean(activeCritique.fix) && (
                  <Text style={styles.critiqueLine}>
                    <Text style={{ color: '#FFD60A' }}>→ </Text>
                    {activeCritique.fix}
                  </Text>
                )}

                {hasMeaningfulCrop(activeCritique.crop_box_2d) && (
                  <TouchableOpacity
                    activeOpacity={0.8}
                    disabled={isCropping}
                    onPress={handleApplySmartCrop}
                    style={styles.smartCropBtn}
                  >
                    {isCropping ? (
                      <ActivityIndicator size="small" color="#000" />
                    ) : (
                      <>
                        <Ionicons name="crop" size={14} color="#000" />
                        <Text style={styles.smartCropBtnText}>Apply 1-Tap Smart Crop</Text>
                      </>
                    )}
                  </TouchableOpacity>
                )}
              </BlurView>
            </View>
          )}
        </View>

        {items.length > 1 && (
          <View style={styles.reviewStripWrap}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.reviewStripContent}>
              {items.map((item, idx) => {
                const selected = idx === safeIndex;
                return (
                  <TouchableOpacity
                    key={`${item.assetId || item.uri}-${idx}`}
                    activeOpacity={0.8}
                    onPress={() => jumpToIndex(idx)}
                    style={[styles.reviewThumbItem, selected && styles.reviewThumbItemActive]}
                  >
                    {item.isVideo ? (
                      <View style={styles.reviewThumbVideo}>
                        {item.thumbUri ? (
                          <Image source={{ uri: item.thumbUri }} style={styles.reviewThumbImg} />
                        ) : null}
                        <View style={styles.reviewThumbVideoBadge}>
                          <Ionicons name="play" size={11} color="#FFD60A" />
                        </View>
                      </View>
                    ) : (
                      <Image source={{ uri: item.uri }} style={styles.reviewThumbImg} />
                    )}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        <View style={styles.reviewBottomBar}>
          <TouchableOpacity activeOpacity={0.75} onPress={() => onShare(current)} style={styles.reviewActionBtn}>
            <Ionicons name="share-outline" size={22} color="#FFFFFF" />
            <Text style={styles.reviewActionLabel}>Share</Text>
          </TouchableOpacity>

          {!current.isVideo && (
            <TouchableOpacity
              activeOpacity={0.75}
              disabled={isScoring}
              onPress={handleRunCritique}
              style={styles.reviewActionBtn}
            >
              {isScoring ? (
                <ActivityIndicator size="small" color="#FFD60A" style={{ height: 22 }} />
              ) : (
                <Ionicons
                  name={activeCritique ? 'sparkles' : 'sparkles-outline'}
                  size={22}
                  color="#FFD60A"
                />
              )}
              <Text style={[styles.reviewActionLabel, { color: '#FFD60A' }]}>
                {isScoring ? 'Scoring...' : 'AI Score'}
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity activeOpacity={0.75} onPress={() => onDelete(current, safeIndex)} style={styles.reviewActionBtn}>
            <Ionicons name="trash-outline" size={22} color="#FF453A" />
            <Text style={[styles.reviewActionLabel, { color: '#FF453A' }]}>Delete</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  reviewRoot: { flex: 1, backgroundColor: '#000' },
  reviewTopBar: { paddingTop: 58, paddingHorizontal: 18, paddingBottom: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  reviewIconBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.12)', justifyContent: 'center', alignItems: 'center' },
  reviewCounterText: { color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '500', letterSpacing: 1 },
  reviewCanvas: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  reviewSlide: { width: SCREEN_W, flex: 1, justifyContent: 'center', alignItems: 'center' },
  reviewZoomScroll: { width: SCREEN_W, flex: 1 },
  reviewZoomContent: { flexGrow: 1, justifyContent: 'center', alignItems: 'center' },
  reviewFullImage: { width: SCREEN_W, height: SCREEN_H * 0.68 },
  reviewFullVideo: { width: SCREEN_W, height: SCREEN_H * 0.68 },
  reviewVideoCard: { alignItems: 'center', paddingHorizontal: 32, gap: 10 },
  reviewVideoTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '500', marginTop: 4, textAlign: 'center' },
  reviewVideoSub: { color: 'rgba(255,255,255,0.65)', fontSize: 13, textAlign: 'center', lineHeight: 18 },
  reviewStripWrap: { height: 64, paddingVertical: 6 },
  reviewStripContent: { paddingHorizontal: 18, gap: 8, alignItems: 'center' },
  reviewThumbItem: { width: 48, height: 48, borderRadius: 8, overflow: 'hidden', borderWidth: 1.5, borderColor: 'transparent', opacity: 0.65 },
  reviewThumbItemActive: { borderColor: '#FFD60A', opacity: 1 },
  reviewThumbImg: { width: '100%', height: '100%' },
  reviewThumbVideo: { flex: 1, backgroundColor: 'rgba(36,36,40,0.9)', justifyContent: 'center', alignItems: 'center' },
  reviewThumbVideoBadge: { position: 'absolute', width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(0,0,0,0.58)', justifyContent: 'center', alignItems: 'center', paddingLeft: 1.5 },
  reviewBottomBar: { paddingTop: 12, paddingBottom: 42, paddingHorizontal: 28, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', borderTopWidth: 0.5, borderTopColor: 'rgba(255,255,255,0.12)' },
  reviewActionBtn: { alignItems: 'center', gap: 4, paddingHorizontal: 14, paddingVertical: 6 },
  reviewActionLabel: { color: '#FFFFFF', fontSize: 11, fontWeight: '500', letterSpacing: 0.4 },

  critiqueCardWrap: { position: 'absolute', bottom: 10, left: 14, right: 14, borderRadius: 22, overflow: 'hidden', borderWidth: 0.6, borderColor: 'rgba(255,255,255,0.18)' },
  critiqueGlass: { padding: 14, backgroundColor: 'rgba(20,20,24,0.62)', gap: 6 },
  critiqueHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 2 },
  scoreBadge: { flexDirection: 'row', alignItems: 'baseline', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 10, borderWidth: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  scoreBadgeText: { fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
  scoreOutOf: { color: 'rgba(255,255,255,0.55)', fontSize: 10, marginLeft: 1 },
  critiqueVerdict: { flex: 1, color: '#FFFFFF', fontSize: 14, fontWeight: '500' },
  critiqueCloseHit: { padding: 4 },
  critiqueLine: { color: 'rgba(255,255,255,0.88)', fontSize: 12, lineHeight: 16.5 },
  smartCropBtn: { marginTop: 6, backgroundColor: '#FFD60A', borderRadius: 12, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  smartCropBtnText: { color: '#000', fontSize: 12.5, fontWeight: '600', letterSpacing: 0.2 },
});