import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  Dimensions,
  Easing,
  Image,
  PanResponder,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  Camera,
  useCameraDevice,
  useCameraFormat,
  useCameraPermission,
  useMicrophonePermission,
} from 'react-native-vision-camera';
import { BlurView } from 'expo-blur';
import { DeviceMotion } from 'expo-sensors';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Line, Path, Rect } from 'react-native-svg';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import * as MediaLibrary from 'expo-media-library';
import * as Haptics from 'expo-haptics';
import { analyzeFrame } from './geminiService';
import {
  DEFAULT_PREFS,
  GHOST_PACKS,
  GalleryReviewModal,
  GhostPackOverlay,
  SCENE_PRESETS,
  loadCustomPresets,
  loadSavedPrefs,
  saveCustomPresets,
  savePrefs,
} from './cameraFeatures';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

const BASE_FOCAL_RATIO = 0.82;

const ASPECT_OPTIONS = {
  '4:3': { label: '4:3', wh: 3 / 4, prompt: '3:4 vertical portrait' },
  '16:9': { label: '16:9', wh: 9 / 16, prompt: '9:16 vertical portrait' },
  '1:1': { label: '1:1', wh: 1, prompt: '1:1 square' },
};

const RESOLUTION_OPTIONS = [
  { key: '24', label: '24 MP' },
  { key: '48', label: '48 MP' },
];

const VIDEO_RES_OPTIONS = [
  { key: '1080p', label: '1080p', badge: 'HD', dims: { width: 1920, height: 1080 } },
  { key: '2160p', label: '4K', badge: '4K', dims: { width: 3840, height: 2160 } },
];

const VIDEO_FPS_OPTIONS = [24, 30, 60];

const FLASH_OPTIONS = [
  { key: 'auto', label: 'AUTO' },
  { key: 'on', label: 'ON' },
  { key: 'off', label: 'OFF' },
];

const TIMER_OPTIONS = [
  { key: 0, label: 'OFF' },
  { key: 3, label: '3s' },
  { key: 5, label: '5s' },
  { key: 10, label: '10s' },
];

const GRID_OPTIONS = [
  { key: 'off', label: 'OFF' },
  { key: 'thirds', label: '3×3' },
  { key: 'spiral', label: 'SPIRAL' },
  { key: 'center', label: 'CENTER' },
  { key: 'diags', label: 'DIAGS' },
];

const GHOST_OPACITY_STEPS = Array.from({ length: 14 }, (_, i) => Number((0.1 + i * 0.05).toFixed(2)));
const GHOST_DEFAULT_IDX = 5; // 35%

const EV_STEPS = Array.from({ length: 41 }, (_, i) => Number((-2.0 + i * 0.1).toFixed(1)));
const EV_DEFAULT_IDX = 20; // 0.0 EV

const NAV_MODES = [
  { key: 'video', label: 'VIDEO' },
  { key: 'photo', label: 'PHOTO' },
];
const NAV_ITEM_W = 70;

const DIRECTION_ARROWS = {
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  zoom_in: '⊕',
  zoom_out: '⊖',
  hold: '✓',
};

const ZOOM_DETENTS = [0.5, 1, 2, 4, 8];
const DIAL_RADIUS = SCREEN_W * 0.62;
const DEG_PER_DOUBLING = 28;

const GOLDEN_SPIRAL_PATH =
  'M 0 0 ' +
  'A 100 100 0 0 1 100 100 ' +
  'A 61.803 61.803 0 0 1 38.197 161.803 ' +
  'A 38.197 38.197 0 0 1 0 123.607 ' +
  'A 23.607 23.607 0 0 1 23.607 100 ' +
  'A 14.590 14.590 0 0 1 38.197 114.590 ' +
  'A 9.017 9.017 0 0 1 29.180 123.607 ' +
  'A 5.573 5.573 0 0 1 23.607 118.034';

const buildDialTicks = () => {
  const ticks = [];
  const addRange = (start, end, step) => {
    for (let z = start; z < end - 0.001; z += step) {
      const val = Number(z.toFixed(2));
      const major = ZOOM_DETENTS.includes(val);
      ticks.push({
        id: String(val),
        val,
        angle: Math.log2(val) * DEG_PER_DOUBLING,
        major,
        label: major ? (val === 0.5 ? '0.5' : String(val)) : null,
        mm: val === 0.5 ? '13MM' : val === 1 ? '26MM' : val === 2 ? '52MM' : null,
      });
    }
  };
  addRange(0.5, 1.0, 0.05);
  addRange(1.0, 2.0, 0.1);
  addRange(2.0, 4.0, 0.2);
  addRange(4.0, 8.05, 0.4);
  return ticks;
};
const DIAL_TICKS = buildDialTicks();

function ensureFileUri(path) {
  if (!path) return '';
  return path.startsWith('file://') || path.startsWith('ph://') ? path : `file://${path}`;
}

function getOrientedImageSize(uri, fallbackW, fallbackH) {
  return new Promise((resolve) => {
    Image.getSize(
      uri,
      (width, height) => {
        if (width > 0 && height > 0) {
          resolve({ width, height });
        } else {
          const w = fallbackW > fallbackH ? fallbackH : fallbackW;
          const h = fallbackW > fallbackH ? fallbackW : fallbackH;
          resolve({ width: w, height: h });
        }
      },
      () => {
        const w = fallbackW > fallbackH ? fallbackH : fallbackW;
        const h = fallbackW > fallbackH ? fallbackW : fallbackH;
        resolve({ width: w, height: h });
      }
    );
  });
}

async function saveToGallerySafe(uri) {
  try {
    if (MediaLibrary.Asset && typeof MediaLibrary.Asset.create === 'function') {
      const asset = await MediaLibrary.Asset.create(uri);
      return asset?.id || null;
    }
    if (typeof MediaLibrary.createAssetAsync === 'function') {
      const asset = await MediaLibrary.createAssetAsync(uri);
      return asset?.id || null;
    }
    if (typeof MediaLibrary.saveToLibraryAsync === 'function') {
      await MediaLibrary.saveToLibraryAsync(uri);
      return null;
    }
  } catch (err) {
    console.warn('Gallery save error:', err.message);
  }
  return null;
}

async function deleteFromGallerySafe(assetId) {
  if (!assetId) return false;
  try {
    if (typeof MediaLibrary.deleteAssetsAsync === 'function') {
      await MediaLibrary.deleteAssetsAsync([assetId]);
      return true;
    }
    if (MediaLibrary.Asset && typeof MediaLibrary.Asset.delete === 'function') {
      await MediaLibrary.Asset.delete([assetId]);
      return true;
    }
  } catch (err) {
    console.warn('Gallery delete error:', err.message);
  }
  return false;
}

function parseRecommendedZoom(label) {
  if (!label) return null;
  const cleaned = String(label).toLowerCase().replace('x', '').trim();
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0.5 && num <= 8 ? num : null;
}

function buildRotationMatrix(alpha, beta, gamma) {
  const cz = Math.cos(alpha), sz = Math.sin(alpha);
  const cx = Math.cos(beta), sx = Math.sin(beta);
  const cy = Math.cos(gamma), sy = Math.sin(gamma);
  return [
    cz * cy - sz * sx * sy, -sz * cx, cz * sy + sz * sx * cy,
    sz * cy + cz * sx * sy, cz * cx, sz * sy - cz * sx * cy,
    -cx * sy, sx, cx * cy,
  ];
}

function mulMatVec(R, v) {
  return [
    R[0] * v[0] + R[1] * v[1] + R[2] * v[2],
    R[3] * v[0] + R[4] * v[1] + R[5] * v[2],
    R[6] * v[0] + R[7] * v[1] + R[8] * v[2],
  ];
}

function mulMatTVec(R, v) {
  return [
    R[0] * v[0] + R[3] * v[1] + R[6] * v[2],
    R[1] * v[0] + R[4] * v[1] + R[7] * v[2],
    R[2] * v[0] + R[5] * v[1] + R[8] * v[2],
  ];
}

function getAspectCrop(imgW, imgH, targetWH) {
  const imgWH = imgW / imgH;
  if (imgWH > targetWH) {
    const cropH = imgH;
    const cropW = Math.round(cropH * targetWH);
    return {
      originX: Math.max(0, Math.round((imgW - cropW) / 2)),
      originY: 0,
      width: Math.min(imgW, cropW),
      height: cropH,
    };
  }
  const cropW = imgW;
  const cropH = Math.round(cropW / targetWH);
  return {
    originX: 0,
    originY: Math.max(0, Math.round((imgH - cropH) / 2)),
    width: cropW,
    height: Math.min(imgH, cropH),
  };
}

function formatRecTime(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function formatEv(val) {
  if (Math.abs(val) < 0.05) return '0.0';
  return val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1);
}

const AspectBracketIcon = memo(function AspectBracketIcon({ label, active, size = 34 }) {
  const color = active ? '#FFD60A' : 'rgba(255,255,255,0.92)';
  const b = 1.5;
  const len = 6.5;
  return (
    <View style={{ width: size + 8, height: size - 4, justifyContent: 'center', alignItems: 'center' }}>
      <View style={{ position: 'absolute', top: 0, left: 0, width: len, height: len, borderTopWidth: b, borderLeftWidth: b, borderColor: color, borderTopLeftRadius: 3 }} />
      <View style={{ position: 'absolute', top: 0, right: 0, width: len, height: len, borderTopWidth: b, borderRightWidth: b, borderColor: color, borderTopRightRadius: 3 }} />
      <View style={{ position: 'absolute', bottom: 0, left: 0, width: len, height: len, borderBottomWidth: b, borderLeftWidth: b, borderColor: color, borderBottomLeftRadius: 3 }} />
      <View style={{ position: 'absolute', bottom: 0, right: 0, width: len, height: len, borderBottomWidth: b, borderRightWidth: b, borderColor: color, borderBottomRightRadius: 3 }} />
      <Text style={{ color, fontSize: 11.5, fontWeight: '500', fontVariant: ['tabular-nums'], letterSpacing: -0.2 }}>
        {label}
      </Text>
    </View>
  );
});

const SixDotsIcon = memo(function SixDotsIcon() {
  return (
    <View style={styles.sixDotsWrap}>
      <View style={styles.sixDotsRow}>
        <View style={styles.sixDot} />
        <View style={styles.sixDot} />
        <View style={styles.sixDot} />
      </View>
      <View style={styles.sixDotsRow}>
        <View style={styles.sixDot} />
        <View style={styles.sixDot} />
        <View style={styles.sixDot} />
      </View>
    </View>
  );
});

const AlwaysOnLevel = memo(function AlwaysOnLevel({
  enabled,
  hidden,
  isFlatLay,
  isDeadLevel,
  horizonVisible,
  rollAnim,
  flatXAnim,
  flatYAnim,
  centerTop,
}) {
  if (!enabled || hidden) return null;

  const rotateStr = rollAnim.interpolate({
    inputRange: [-45, 45],
    outputRange: ['-45deg', '45deg'],
    extrapolate: 'clamp',
  });

  if (isFlatLay) {
    const activeColor = isDeadLevel ? '#FFD60A' : 'rgba(255,255,255,0.88)';
    return (
      <View pointerEvents="none" style={[styles.levelAnchor, { top: centerTop }]}>
        <View style={styles.flatCrosshairWrap}>
          <View style={[styles.flatCrossH, { backgroundColor: isDeadLevel ? '#FFD60A' : 'rgba(255,255,255,0.55)' }]} />
          <View style={[styles.flatCrossV, { backgroundColor: isDeadLevel ? '#FFD60A' : 'rgba(255,255,255,0.55)' }]} />
        </View>
        <Animated.View
          style={[
            styles.flatCrosshairWrap,
            { transform: [{ translateX: flatXAnim }, { translateY: flatYAnim }] },
          ]}
        >
          <View style={[styles.flatCrossH, { backgroundColor: activeColor }]} />
          <View style={[styles.flatCrossV, { backgroundColor: activeColor }]} />
        </Animated.View>
      </View>
    );
  }

  if (!horizonVisible) return null;

  const barColor = isDeadLevel ? '#FFD60A' : 'rgba(255,255,255,0.85)';
  return (
    <View pointerEvents="none" style={[styles.levelAnchor, { top: centerTop }]}>
      <View style={styles.horizonRow}>
        <View style={[styles.horizonSideTick, { backgroundColor: isDeadLevel ? '#FFD60A' : 'rgba(255,255,255,0.5)' }]} />
        <Animated.View
          style={[
            styles.horizonCenterBar,
            { backgroundColor: barColor, transform: [{ rotate: rotateStr }] },
          ]}
        />
        <View style={[styles.horizonSideTick, { backgroundColor: isDeadLevel ? '#FFD60A' : 'rgba(255,255,255,0.5)' }]} />
      </View>
    </View>
  );
});

const CompositionOverlay = memo(function CompositionOverlay({
  frameTop,
  frameLeft,
  frameWidth,
  frameHeight,
  gridType,
  spiralFlip,
  ghostUri,
  ghostPack,
  ghostOpacity,
}) {
  const sx = spiralFlip === 1 || spiralFlip === 3 ? -1 : 1;
  const sy = spiralFlip === 2 || spiralFlip === 3 ? -1 : 1;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.gridFrame,
        { top: frameTop, left: frameLeft, width: frameWidth, height: frameHeight },
      ]}
    >
      {Boolean(ghostUri) ? (
        <Image
          source={{ uri: ghostUri }}
          style={[StyleSheet.absoluteFill, { opacity: ghostOpacity }]}
          resizeMode="cover"
        />
      ) : (
        <GhostPackOverlay pack={ghostPack} opacity={Math.min(0.95, ghostOpacity + 0.25)} />
      )}

      {gridType === 'thirds' && (
        <>
          <View style={[styles.gridLineV, { left: '33.333%' }]} />
          <View style={[styles.gridLineV, { left: '66.666%' }]} />
          <View style={[styles.gridLineH, { top: '33.333%' }]} />
          <View style={[styles.gridLineH, { top: '66.666%' }]} />
        </>
      )}

      {gridType === 'spiral' && (
        <View style={[StyleSheet.absoluteFill, { transform: [{ scaleX: sx }, { scaleY: sy }] }]}>
          <Svg width="100%" height="100%" viewBox="0 0 100 161.803" preserveAspectRatio="none">
            <Line x1="0" y1="100" x2="100" y2="100" stroke="rgba(255,255,255,0.22)" strokeWidth="0.45" />
            <Line x1="38.197" y1="100" x2="38.197" y2="161.803" stroke="rgba(255,255,255,0.22)" strokeWidth="0.45" />
            <Line x1="0" y1="123.607" x2="38.197" y2="123.607" stroke="rgba(255,255,255,0.22)" strokeWidth="0.45" />
            <Line x1="23.607" y1="100" x2="23.607" y2="123.607" stroke="rgba(255,255,255,0.22)" strokeWidth="0.45" />
            <Path d={GOLDEN_SPIRAL_PATH} fill="none" stroke="rgba(255,255,255,0.62)" strokeWidth="0.8" />
          </Svg>
        </View>
      )}

      {gridType === 'center' && (
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          <Line x1="50" y1="0" x2="50" y2="100" stroke="rgba(255,255,255,0.45)" strokeWidth="0.4" />
          <Line x1="0" y1="50" x2="100" y2="50" stroke="rgba(255,255,255,0.45)" strokeWidth="0.4" />
          <Rect x="19.1" y="19.1" width="61.8" height="61.8" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="0.38" />
        </Svg>
      )}

      {gridType === 'diags' && (
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          <Line x1="0" y1="0" x2="100" y2="100" stroke="rgba(255,255,255,0.48)" strokeWidth="0.45" />
          <Line x1="100" y1="0" x2="0" y2="100" stroke="rgba(255,255,255,0.48)" strokeWidth="0.45" />
          <Line x1="0" y1="100" x2="100" y2="38.2" stroke="rgba(255,255,255,0.22)" strokeWidth="0.35" />
          <Line x1="100" y1="100" x2="0" y2="38.2" stroke="rgba(255,255,255,0.22)" strokeWidth="0.35" />
        </Svg>
      )}
    </Animated.View>
  );
});

const FocusExposureReticle = memo(function FocusExposureReticle({
  point,
  evAnim,
  hasEvOffset,
  showSliderLine,
  scaleAnim,
  opacityAnim,
}) {
  if (!point) return null;

  const BOX_SIZE = 74;
  const sunOnLeft = point.x > SCREEN_W - 88;
  const sunTranslateY = evAnim.interpolate({
    inputRange: [-2, 2],
    outputRange: [44, -44],
    extrapolate: 'clamp',
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.focusReticleRoot,
        {
          left: point.x - BOX_SIZE / 2,
          top: point.y - BOX_SIZE / 2,
          opacity: opacityAnim,
          transform: [{ scale: scaleAnim }],
        },
      ]}
    >
      <View style={styles.focusSquare}>
        <View style={styles.focusTickTop} />
        <View style={styles.focusTickBottom} />
        <View style={styles.focusTickLeft} />
        <View style={styles.focusTickRight} />
      </View>

      <View style={[styles.sunSliderTrack, sunOnLeft ? { left: -28 } : { right: -28 }]}>
        {(showSliderLine || hasEvOffset) && (
          <>
            <Animated.View style={[styles.sunLineSegment, { top: -75, transform: [{ translateY: sunTranslateY }] }]} />
            <Animated.View style={[styles.sunLineSegment, { top: 75, transform: [{ translateY: sunTranslateY }] }]} />
          </>
        )}
        <Animated.View style={{ transform: [{ translateY: sunTranslateY }] }}>
          <Ionicons name="sunny" size={19} color="#FFD60A" />
        </Animated.View>
      </View>
    </Animated.View>
  );
});

const GlassTickSlider = memo(function GlassTickSlider({
  count,
  currentIndex,
  defaultIndex = -1,
  majorEvery = 5,
  tickSpacing = 11,
  onChangeIndex,
}) {
  const indexRef = useRef(currentIndex);
  const startIdxRef = useRef(currentIndex);
  const countRef = useRef(count);
  const defaultRef = useRef(defaultIndex);
  const spacingRef = useRef(tickSpacing);
  const onChangeRef = useRef(onChangeIndex);

  useEffect(() => {
    indexRef.current = currentIndex;
    countRef.current = count;
    defaultRef.current = defaultIndex;
    spacingRef.current = tickSpacing;
    onChangeRef.current = onChangeIndex;
  }, [currentIndex, count, defaultIndex, tickSpacing, onChangeIndex]);

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        startIdxRef.current = indexRef.current;
      },
      onPanResponderMove: (_, g) => {
        const delta = Math.round(-g.dx / spacingRef.current);
        const next = Math.max(0, Math.min(countRef.current - 1, startIdxRef.current + delta));
        if (next !== indexRef.current) {
          indexRef.current = next;
          if (next === defaultRef.current) {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          } else {
            Haptics.selectionAsync();
          }
          onChangeRef.current(next);
        }
      },
    })
  ).current;

  const translateX = -(currentIndex * tickSpacing);

  return (
    <View style={styles.tickSliderContainer} {...responder.panHandlers}>
      <View style={styles.tickSliderNeedle} pointerEvents="none" />
      <View style={styles.tickSliderViewport} pointerEvents="none">
        <View style={[styles.tickSliderTrack, { transform: [{ translateX }] }]}>
          {Array.from({ length: count }).map((_, i) => {
            const isMajor = i % majorEvery === 0;
            const isDefault = i === defaultIndex;
            const isActive = i === currentIndex;
            return (
              <View key={i} style={[styles.tickSliderSlot, { width: tickSpacing }]}>
                <View
                  style={[
                    styles.tickSliderBar,
                    isMajor && styles.tickSliderBarMajor,
                    isActive && styles.tickSliderBarActive,
                  ]}
                />
                {isDefault && <View style={styles.tickSliderDefaultDot} />}
              </View>
            );
          })}
        </View>
      </View>
    </View>
  );
});

const MenuDrawer = memo(function MenuDrawer({
  visible,
  anim,
  captureMode,
  aspectKey,
  resolutionKey,
  videoRes,
  videoFps,
  flashMode,
  timerSec,
  evValue,
  gridType,
  levelEnabled,
  lowLightBoost,
  hasGhost,
  coachMode,
  autoShoot,
  fullBleed,
  onToggleLevel,
  onToggleLowLight,
  onToggleCoachMode,
  onToggleAutoShoot,
  onToggleFullBleed,
  onOpenSheet,
}) {
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [80, 0] });
  const scale = anim.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] });

  const isVideo = captureMode === 'video';
  const flashActive = flashMode !== 'off';
  const evActive = Math.abs(evValue) >= 0.05;
  const timerActive = timerSec > 0;
  const gridLabel = GRID_OPTIONS.find((g) => g.key === gridType)?.label || '3×3';
  const videoResBadge = videoRes === '2160p' ? '4K' : 'HD';
  const isCustomVideo = videoRes === '2160p' || videoFps === 24;

  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={[styles.drawerWrap, { opacity: anim, transform: [{ translateY }, { scale }] }]}
    >
      <BlurView intensity={58} tint="dark" style={styles.gridDrawerGlass}>
        <View style={styles.drawerHandle} />

        {/* Quick Strip: AI Coach, Auto-Shoot, True FOV, Saved Presets */}
        <View style={styles.aiStripRow}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={onToggleCoachMode}
            style={[styles.aiStripChip, coachMode === 'pro' && styles.aiStripChipActive]}
          >
            <Ionicons
              name={coachMode === 'pro' ? 'sparkles' : 'flash-outline'}
              size={12}
              color={coachMode === 'pro' ? '#FFD60A' : 'rgba(255,255,255,0.85)'}
            />
            <Text style={[styles.aiStripText, coachMode === 'pro' && styles.aiStripTextActive]}>
              {coachMode === 'pro' ? 'PRO AI' : 'FAST AI'}
            </Text>
          </TouchableOpacity>

          {!isVideo && (
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={onToggleAutoShoot}
              style={[styles.aiStripChip, autoShoot && styles.aiStripChipActive]}
            >
              <Ionicons
                name={autoShoot ? 'checkmark-circle' : 'radio-button-off-outline'}
                size={12}
                color={autoShoot ? '#30D158' : 'rgba(255,255,255,0.85)'}
              />
              <Text style={[styles.aiStripText, autoShoot && { color: '#30D158' }]}>
                {autoShoot ? 'AUTO ON' : 'AUTO OFF'}
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={onToggleFullBleed}
            style={[styles.aiStripChip, !fullBleed && styles.aiStripChipActive]}
          >
            <Ionicons
              name={fullBleed ? 'expand-outline' : 'crop-outline'}
              size={12}
              color={!fullBleed ? '#FFD60A' : 'rgba(255,255,255,0.85)'}
            />
            <Text style={[styles.aiStripText, !fullBleed && styles.aiStripTextActive]}>
              {fullBleed ? 'GLASS VIEW' : 'TRUE FOV'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => onOpenSheet('presets')}
            style={styles.aiStripChip}
          >
            <Ionicons name="bookmark-outline" size={12} color="rgba(255,255,255,0.85)" />
            <Text style={styles.aiStripText}>PRESETS</Text>
          </TouchableOpacity>
        </View>

        {isVideo ? (
          <>
            <View style={styles.gridRow}>
              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('flash')}>
                <View style={[styles.menuIconCircle, flashActive && styles.menuIconCircleActive]}>
                  <Ionicons
                    name={flashMode === 'off' ? 'flash-off-outline' : 'flash'}
                    size={21}
                    color={flashActive ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, flashActive && styles.menuLabelActive]}>
                  {flashMode === 'on' ? 'TORCH ON' : 'FLASH'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('exposure')}>
                <View style={[styles.menuIconCircle, evActive && styles.menuIconCircleActive]}>
                  <Text style={[styles.plusMinusIcon, evActive && { color: '#FFD60A' }]}>±</Text>
                </View>
                <Text style={[styles.menuLabel, evActive && styles.menuLabelActive]}>
                  {evActive ? `${formatEv(evValue)} EV` : 'EXPOSURE'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('resolution')}>
                <View style={[styles.menuIconCircle, isCustomVideo && styles.menuIconCircleActive]}>
                  <Text style={[styles.heifTop, isCustomVideo && { color: '#FFD60A' }]}>
                    {videoResBadge}
                  </Text>
                  <Text style={[styles.heifSub, isCustomVideo && { color: '#FFD60A' }]}>
                    {videoFps}
                  </Text>
                </View>
                <Text style={[styles.menuLabel, isCustomVideo && styles.menuLabelActive]}>
                  QUALITY
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.gridRow}>
              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('compGrid')}>
                <View style={[styles.menuIconCircle, gridType !== 'off' && styles.menuIconCircleActive]}>
                  <Ionicons
                    name="grid-outline"
                    size={20}
                    color={gridType !== 'off' ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, gridType !== 'off' && styles.menuLabelActive]}>
                  {`GRID ${gridLabel}`}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={onToggleLevel}>
                <View style={[styles.menuIconCircle, levelEnabled && styles.menuIconCircleActive]}>
                  <Ionicons
                    name="remove-outline"
                    size={24}
                    color={levelEnabled ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, levelEnabled && styles.menuLabelActive]}>
                  {levelEnabled ? 'LEVEL ON' : 'LEVEL OFF'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('ghost')}>
                <View style={[styles.menuIconCircle, hasGhost && styles.menuIconCircleActive]}>
                  <Ionicons
                    name="layers-outline"
                    size={21}
                    color={hasGhost ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, hasGhost && styles.menuLabelActive]}>
                  {hasGhost ? 'GHOST ON' : 'GHOST'}
                </Text>
              </TouchableOpacity>
            </View>
          </>
        ) : (
          <>
            <View style={styles.gridRow}>
              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('flash')}>
                <View style={[styles.menuIconCircle, flashActive && styles.menuIconCircleActive]}>
                  <Ionicons
                    name={flashMode === 'off' ? 'flash-off-outline' : 'flash'}
                    size={21}
                    color={flashActive ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                  {flashMode === 'auto' && <Text style={styles.miniBadgeA}>A</Text>}
                </View>
                <Text style={[styles.menuLabel, flashActive && styles.menuLabelActive]}>
                  {flashMode === 'off' ? 'FLASH' : `FLASH ${flashMode.toUpperCase()}`}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('timer')}>
                <View style={[styles.menuIconCircle, timerActive && styles.menuIconCircleActive]}>
                  <Ionicons
                    name="timer-outline"
                    size={22}
                    color={timerActive ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, timerActive && styles.menuLabelActive]}>
                  {timerActive ? `TIMER ${timerSec}S` : 'TIMER'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('aspect')}>
                <View style={styles.menuIconCircle}>
                  <AspectBracketIcon label={aspectKey} active />
                </View>
                <Text style={styles.menuLabel}>ASPECT</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.gridRow}>
              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('exposure')}>
                <View style={[styles.menuIconCircle, evActive && styles.menuIconCircleActive]}>
                  <Text style={[styles.plusMinusIcon, evActive && { color: '#FFD60A' }]}>±</Text>
                </View>
                <Text style={[styles.menuLabel, evActive && styles.menuLabelActive]}>
                  {evActive ? `${formatEv(evValue)} EV` : 'EXPOSURE'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={onToggleLowLight}>
                <View style={[styles.menuIconCircle, lowLightBoost && styles.menuIconCircleActive]}>
                  <Ionicons
                    name={lowLightBoost ? 'moon' : 'moon-outline'}
                    size={20}
                    color={lowLightBoost ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, lowLightBoost && styles.menuLabelActive]}>
                  {lowLightBoost ? 'NIGHT ON' : 'NIGHT BOOST'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('compGrid')}>
                <View style={[styles.menuIconCircle, gridType !== 'off' && styles.menuIconCircleActive]}>
                  <Ionicons
                    name="grid-outline"
                    size={20}
                    color={gridType !== 'off' ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, gridType !== 'off' && styles.menuLabelActive]}>
                  {`GRID ${gridLabel}`}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.gridRow}>
              <TouchableOpacity style={styles.gridItem} onPress={onToggleLevel}>
                <View style={[styles.menuIconCircle, levelEnabled && styles.menuIconCircleActive]}>
                  <Ionicons
                    name="remove-outline"
                    size={24}
                    color={levelEnabled ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, levelEnabled && styles.menuLabelActive]}>
                  {levelEnabled ? 'LEVEL ON' : 'LEVEL OFF'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('ghost')}>
                <View style={[styles.menuIconCircle, hasGhost && styles.menuIconCircleActive]}>
                  <Ionicons
                    name="layers-outline"
                    size={21}
                    color={hasGhost ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                  />
                </View>
                <Text style={[styles.menuLabel, hasGhost && styles.menuLabelActive]}>
                  {hasGhost ? 'GHOST ON' : 'GHOST'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.gridItem} onPress={() => onOpenSheet('resolution')}>
                <View style={[styles.menuIconCircle, resolutionKey === '48' && styles.menuIconCircleActive]}>
                  <Text style={[styles.heifTop, resolutionKey === '48' && { color: '#FFD60A' }]}>
                    HEIF
                  </Text>
                  <Text style={[styles.heifSub, resolutionKey === '48' && { color: '#FFD60A' }]}>
                    {resolutionKey}
                  </Text>
                </View>
                <Text style={[styles.menuLabel, resolutionKey === '48' && styles.menuLabelActive]}>
                  RESOLUTION
                </Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </BlurView>
    </Animated.View>
  );
});

export default function App() {
  const initialPrefs = useMemo(() => loadSavedPrefs(), []);

  const { hasPermission: hasCamPerm, requestPermission: requestCamPerm } = useCameraPermission();
  const { hasPermission: hasMicPerm, requestPermission: requestMicPerm } = useMicrophonePermission();
  const [mediaPerm, requestMediaPerm] = MediaLibrary.usePermissions({ writeOnly: false });

  const cameraRef = useRef(null);

  const [isAppActive, setIsAppActive] = useState(AppState.currentState === 'active');
  const [cameraReady, setCameraReady] = useState(false);
  const [facing, setFacing] = useState('back');
  const [captureMode, setCaptureMode] = useState('photo');
  const captureModeRef = useRef('photo');

  // Persisted camera preferences
  const [fullBleed, setFullBleed] = useState(initialPrefs.fullBleed);
  const [aspectKey, setAspectKey] = useState(initialPrefs.aspectKey);
  const aspectKeyRef = useRef(initialPrefs.aspectKey);
  const [resolutionKey, setResolutionKey] = useState(initialPrefs.resolutionKey);
  const [videoRes, setVideoRes] = useState(initialPrefs.videoRes);
  const [videoFps, setVideoFps] = useState(initialPrefs.videoFps);
  const [gridType, setGridType] = useState(initialPrefs.gridType);
  const [spiralFlip, setSpiralFlip] = useState(initialPrefs.spiralFlip);
  const [lowLightBoost, setLowLightBoost] = useState(initialPrefs.lowLightBoost);

  // Custom saved presets (Travel, Night Street, Portrait)
  const [customPresets, setCustomPresets] = useState(() => loadCustomPresets());

  // Separate stable hooks for back multi-cam and front camera
  const backDevice = useCameraDevice('back', {
    physicalDevices: ['ultra-wide-angle-camera', 'wide-angle-camera', 'telephoto-camera'],
  });
  const frontDevice = useCameraDevice('front');
  const device = facing === 'back' ? backDevice : frontDevice;
  const deviceRef = useRef(device);
  useEffect(() => {
    deviceRef.current = device;
  }, [device]);

  const videoResCfg = VIDEO_RES_OPTIONS.find((r) => r.key === videoRes) || VIDEO_RES_OPTIONS[0];

  const formatConstraints = useMemo(() => {
    if (captureMode === 'video') {
      return [
        { videoAspectRatio: 16 / 9 },
        { videoResolution: videoResCfg.dims },
        { fps: videoFps },
        { videoStabilizationMode: 'standard' },
      ];
    }
    const targetPhotoRatio = aspectKey === '16:9' ? 16 / 9 : 4 / 3;
    const constraints = [
      { photoAspectRatio: targetPhotoRatio },
      { videoAspectRatio: targetPhotoRatio },
      { photoResolution: resolutionKey === '48' ? 'max' : { width: 4032, height: 3024 } },
      { videoResolution: 'max' },
    ];
    if (lowLightBoost) {
      constraints.push({ photoHdr: true });
    }
    return constraints;
  }, [captureMode, aspectKey, resolutionKey, videoResCfg, videoFps, lowLightBoost]);

  const format = useCameraFormat(device, formatConstraints);

  const effectiveFps = useMemo(() => {
    if (!format) return undefined;
    if (captureMode === 'video') {
      return Math.max(format.minFps, Math.min(format.maxFps, videoFps));
    }
    if (lowLightBoost) {
      return Math.max(format.minFps, Math.min(format.maxFps, 15));
    }
    return undefined;
  }, [format, captureMode, videoFps, lowLightBoost]);

  const activeStabilizationMode = useMemo(() => {
    if (captureMode !== 'video') return 'off';
    const modes = format?.videoStabilizationModes || [];
    if (modes.includes('standard')) return 'standard';
    if (modes.includes('auto')) return 'auto';
    return 'off';
  }, [captureMode, format]);

  const ultraWideAvailable = Boolean(
    device && facing === 'back' && device.neutralZoom > (device.minZoom ?? 1) + 0.05
  );
  const minZoomFactorRef = useRef(1.0);
  useEffect(() => {
    minZoomFactorRef.current = ultraWideAvailable ? 0.5 : 1.0;
  }, [ultraWideAvailable]);

  // AI Coach Mode, Scene Preset & Auto-Shoot
  const [coachMode, setCoachMode] = useState(initialPrefs.coachMode);
  const coachModeRef = useRef(initialPrefs.coachMode);
  const [scenePreset, setScenePreset] = useState(initialPrefs.scenePreset);
  const scenePresetRef = useRef(initialPrefs.scenePreset);
  const [autoShoot, setAutoShoot] = useState(initialPrefs.autoShoot);
  const autoShootTimerRef = useRef(null);
  const autoShotFiredRef = useRef(false);

  // Level
  const [levelEnabled, setLevelEnabled] = useState(initialPrefs.levelEnabled);
  const levelEnabledRef = useRef(initialPrefs.levelEnabled);
  const [isFlatLay, setIsFlatLay] = useState(false);
  const isFlatLayRef = useRef(false);
  const [isDeadLevel, setIsDeadLevel] = useState(false);
  const isDeadLevelRef = useRef(false);
  const [horizonVisible, setHorizonVisible] = useState(true);
  const horizonVisibleRef = useRef(true);
  const levelRollAnim = useRef(new Animated.Value(0)).current;
  const flatXAnim = useRef(new Animated.Value(0)).current;
  const flatYAnim = useRef(new Animated.Value(0)).current;

  // Ghost Photo + Built-in Vector Ghost Packs
  const [ghostUri, setGhostUri] = useState(null);
  const [ghostPack, setGhostPack] = useState(initialPrefs.ghostPack);
  const [ghostOpacityIdx, setGhostOpacityIdx] = useState(initialPrefs.ghostOpacityIdx);

  // Flash, Exposure Bias, Hold-to-Bracket, Timer
  const [flashMode, setFlashMode] = useState(initialPrefs.flashMode);
  const [evIndex, setEvIndex] = useState(initialPrefs.evIndex);
  const evIndexRef = useRef(initialPrefs.evIndex);
  const sunEvAnim = useRef(new Animated.Value(EV_STEPS[initialPrefs.evIndex] || 0)).current;
  const sunEvValRef = useRef(EV_STEPS[initialPrefs.evIndex] || 0);

  const [bracketEvOverride, setBracketEvOverride] = useState(null);
  const [bracketLabel, setBracketLabel] = useState('');
  const didLongPressShutterRef = useRef(false);

  const [timerSec, setTimerSec] = useState(initialPrefs.timerSec);
  const [countdownLeft, setCountdownLeft] = useState(0);
  const countdownLeftRef = useRef(0);
  const countdownTimerRef = useRef(null);
  const isCapturingRef = useRef(false);

  const hasMicPermRef = useRef(hasMicPerm);
  useEffect(() => {
    hasMicPermRef.current = hasMicPerm;
  }, [hasMicPerm]);

  // Auto-persist settings to iOS NSUserDefaults whenever they change
  useEffect(() => {
    savePrefs({
      aspectKey,
      resolutionKey,
      videoRes,
      videoFps,
      flashMode,
      timerSec,
      evIndex,
      gridType,
      spiralFlip,
      levelEnabled,
      lowLightBoost,
      autoShoot,
      fullBleed,
      coachMode,
      scenePreset,
      ghostPack,
      ghostOpacityIdx,
    });
  }, [
    aspectKey,
    resolutionKey,
    videoRes,
    videoFps,
    flashMode,
    timerSec,
    evIndex,
    gridType,
    spiralFlip,
    levelEnabled,
    lowLightBoost,
    autoShoot,
    fullBleed,
    coachMode,
    scenePreset,
    ghostPack,
    ghostOpacityIdx,
  ]);

  // Tap-to-Focus + Sun Slider + AE/AF Lock
  const [focusPoint, setFocusPoint] = useState(null);
  const focusPointRef = useRef(null);
  const [aeAfLocked, setAeAfLocked] = useState(false);
  const aeAfLockedRef = useRef(false);
  const [sunDragging, setSunDragging] = useState(false);
  const focusScaleAnim = useRef(new Animated.Value(1)).current;
  const focusOpacityAnim = useRef(new Animated.Value(0)).current;
  const focusDimTimerRef = useRef(null);
  const focusHideTimerRef = useRef(null);

  // Video recording state
  const [isRecording, setIsRecording] = useState(false);
  const isRecordingRef = useRef(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const recordIntervalRef = useRef(null);

  // Zoom + sliding preset bubble
  const [zoomFactor, setZoomFactor] = useState(1.0);
  const zoomFactorRef = useRef(1.0);
  const [presetIndex, setPresetIndex] = useState(1);
  const presetIndexRef = useRef(1);
  const isPresetAnimatingRef = useRef(false);
  const presetSlideX = useRef(new Animated.Value(48)).current;

  const [dialOpen, setDialOpen] = useState(false);
  const dialTimerRef = useRef(null);
  const zoomRafRef = useRef(null);
  const lastHapticTickRef = useRef(10);
  const lastDetentHitRef = useRef(1);

  // Menus
  const [drawerMode, setDrawerMode] = useState('none');
  const drawerModeRef = useRef('none');
  const [lastSubSheet, setLastSubSheet] = useState('aspect');

  // Session + Recent Photos Library Gallery
  const [recentMedia, setRecentMedia] = useState([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewIndex, setReviewIndex] = useState(0);

  // AI framing state
  const [isScanning, setIsScanning] = useState(false);
  const [hasSuggestion, setHasSuggestion] = useState(false);
  const hasSuggestionRef = useRef(false);
  const [boxVisible, setBoxVisible] = useState(true);
  const boxVisibleRef = useRef(true);
  const [boxDims, setBoxDims] = useState({ w: 180, h: 240 });
  const boxDimsRef = useRef({ w: 180, h: 240 });
  const [alignState, setAlignState] = useState('off');
  const alignStateRef = useRef('off');
  const [tiltDeg, setTiltDeg] = useState(0);

  const [coach, setCoach] = useState({
    subject: '',
    direction: 'hold',
    tip: '',
    recommended_zoom: '1x',
  });

  // 3D anchor refs
  const currentRotMatRef = useRef(null);
  const worldCenterRef = useRef(null);
  const baseBoxSizeRef = useRef({ w: 0, h: 0 });
  const baseScanZoomRef = useRef(1.0);
  const smoothPosRef = useRef({ x: 0, y: 0, ready: false });

  // Native animations
  const dialAnim = useRef(new Animated.Value(0)).current;
  const menuDrawerAnim = useRef(new Animated.Value(0)).current;
  const subSheetAnim = useRef(new Animated.Value(0)).current;
  const controlsFadeAnim = useRef(new Animated.Value(1)).current;
  const shutterScaleAnim = useRef(new Animated.Value(1)).current;
  const flashOpacityAnim = useRef(new Animated.Value(0)).current;
  const thumbScaleAnim = useRef(new Animated.Value(1)).current;
  const flipRotAnim = useRef(new Animated.Value(0)).current;
  const flipCountRef = useRef(0);
  const countdownScale = useRef(new Animated.Value(1)).current;

  const videoModeMorph = useRef(new Animated.Value(0)).current;
  const recordMorph = useRef(new Animated.Value(0)).current;

  const pillCapsuleX = useRef(new Animated.Value(NAV_ITEM_W)).current;
  const capsuleScale = useRef(new Animated.Value(1)).current;
  const [navHoverMode, setNavHoverMode] = useState('photo');
  const navHoverModeRef = useRef('photo');

  const boxPosX = useRef(new Animated.Value(0)).current;
  const boxPosY = useRef(new Animated.Value(0)).current;
  const boxAppearAnim = useRef(new Animated.Value(0)).current;
  const tipFadeAnim = useRef(new Animated.Value(0)).current;

  const evValue = EV_STEPS[evIndex];
  const ghostOpacity = GHOST_OPACITY_STEPS[ghostOpacityIdx];
  const lastMedia = recentMedia[0] || null;
  const hasAnyGhost = Boolean(ghostUri) || ghostPack !== 'none';

  // Populate bottom-left thumbnail & swipeable gallery with latest Photos/Videos when permitted
  useEffect(() => {
    let cancelled = false;
    const loadRecentFromLibrary = async () => {
      if (!mediaPerm?.granted) return;
      try {
        const res = await MediaLibrary.getAssetsAsync({
          first: 15,
          mediaType: [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video],
          sortBy: [[MediaLibrary.SortBy.creationTime, false]],
        });
        if (cancelled || !res?.assets?.length) return;
        const resolved = await Promise.all(
          res.assets.map(async (a) => {
            let playableUri = a.uri;
            try {
              const info = await MediaLibrary.getAssetInfoAsync(a.id);
              if (info?.localUri) playableUri = info.localUri;
            } catch {
              // Keep asset.uri fallback
            }
            return {
              uri: playableUri,
              thumbUri: a.uri,
              isVideo: a.mediaType === MediaLibrary.MediaType.video,
              assetId: a.id,
            };
          })
        );
        if (!cancelled) {
          setRecentMedia((prev) => (prev.length > 0 ? prev : resolved));
        }
      } catch (err) {
        console.warn('Recent library load skipped:', err.message);
      }
    };
    loadRecentFromLibrary();
    return () => {
      cancelled = true;
    };
  }, [mediaPerm?.granted]);

  const visionZoom = useMemo(() => {
    if (!device) return 1;
    const minZ = device.minZoom ?? 1;
    const neutral = device.neutralZoom ?? 1;
    const maxZ = device.maxZoom ?? 8;

    let target;
    if (zoomFactor < 1 && neutral > minZ + 0.05) {
      const t = Math.max(0, Math.min(1, (zoomFactor - 0.5) / 0.5));
      target = minZ + t * (neutral - minZ);
    } else {
      target = zoomFactor * neutral;
    }
    return Math.max(minZ, Math.min(maxZ, target));
  }, [device, zoomFactor]);

  // Hardware exposure bias (respects active bracket override & Night Boost)
  const hardwareExposure = useMemo(() => {
    if (!device) return 0;
    const base =
      bracketEvOverride !== null
        ? bracketEvOverride
        : evValue + (captureMode === 'photo' && lowLightBoost ? 0.8 : 0);
    return Math.max(device.minExposure, Math.min(device.maxExposure, base));
  }, [device, evValue, captureMode, lowLightBoost, bracketEvOverride]);

  const effectiveAspectKey = captureMode === 'video' ? '16:9' : aspectKey;

  const activeFrame = useMemo(() => {
    const wh = ASPECT_OPTIONS[effectiveAspectKey].wh;
    let width = SCREEN_W;
    let height = Math.round(SCREEN_W / wh);

    const maxH = SCREEN_H - 116;
    if (height > maxH) {
      height = maxH;
      width = Math.round(height * wh);
    }

    const left = Math.round((SCREEN_W - width) / 2);
    let top = 112;
    if (effectiveAspectKey === '16:9') {
      top = 54;
    } else if (effectiveAspectKey === '1:1') {
      top = Math.round(112 + (Math.round(SCREEN_W / (3 / 4)) - height) / 2);
    }

    const bottomSpace = SCREEN_H - (top + height);
    const zoomBottom = Math.max(204, bottomSpace + 18);

    return { left, top, width, height, wh, zoomBottom };
  }, [effectiveAspectKey]);

  const activeFrameRef = useRef(activeFrame);
  useEffect(() => {
    activeFrameRef.current = activeFrame;
  }, [activeFrame]);

  const camFrame = useMemo(() => {
    if (fullBleed) {
      return { left: 0, top: 0, width: SCREEN_W, height: SCREEN_H };
    }
    const sensorAspect =
      format && format.videoWidth > 0 && format.videoHeight > 0
        ? Math.max(format.videoWidth, format.videoHeight) /
          Math.min(format.videoWidth, format.videoHeight)
        : effectiveAspectKey === '16:9'
        ? 16 / 9
        : 4 / 3;

    const width = activeFrame.width;
    const height = Math.max(activeFrame.height, Math.round(width * sensorAspect));
    const left = activeFrame.left;
    const top = Math.round(activeFrame.top + (activeFrame.height - height) / 2);
    return { left, top, width, height };
  }, [fullBleed, activeFrame, format, effectiveAspectKey]);

  const camFrameRef = useRef(camFrame);
  useEffect(() => {
    camFrameRef.current = camFrame;
  }, [camFrame]);

  const applyEvIndex = (idx) => {
    const clamped = Math.max(0, Math.min(EV_STEPS.length - 1, idx));
    const val = EV_STEPS[clamped];
    evIndexRef.current = clamped;
    sunEvValRef.current = val;
    sunEvAnim.setValue(val);
    setEvIndex(clamped);
  };

  const applySettingsBundle = (s) => {
    const merged = { ...DEFAULT_PREFS, ...s };
    aspectKeyRef.current = merged.aspectKey;
    setAspectKey(merged.aspectKey);
    setResolutionKey(merged.resolutionKey);
    setVideoRes(merged.videoRes);
    setVideoFps(merged.videoFps);
    setFlashMode(merged.flashMode);
    setTimerSec(merged.timerSec);
    applyEvIndex(merged.evIndex);
    setGridType(merged.gridType);
    setSpiralFlip(merged.spiralFlip);
    levelEnabledRef.current = merged.levelEnabled;
    setLevelEnabled(merged.levelEnabled);
    setLowLightBoost(merged.lowLightBoost);
    setAutoShoot(merged.autoShoot);
    setFullBleed(merged.fullBleed);
    coachModeRef.current = merged.coachMode;
    setCoachMode(merged.coachMode);
    scenePresetRef.current = merged.scenePreset;
    setScenePreset(merged.scenePreset);
    setGhostUri(null);
    setGhostPack(merged.ghostPack);
    setGhostOpacityIdx(merged.ghostOpacityIdx);
  };

  const handleSaveIntoPreset = (presetId) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const snapshot = {
      aspectKey,
      resolutionKey,
      videoRes,
      videoFps,
      flashMode,
      timerSec,
      evIndex,
      gridType,
      spiralFlip,
      levelEnabled,
      lowLightBoost,
      autoShoot,
      fullBleed,
      coachMode,
      scenePreset,
      ghostPack,
      ghostOpacityIdx,
    };
    setCustomPresets((prev) => {
      const next = prev.map((p) => (p.id === presetId ? { ...p, settings: snapshot } : p));
      saveCustomPresets(next);
      return next;
    });
  };

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setIsAppActive(nextState === 'active');
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    drawerModeRef.current = drawerMode;
  }, [drawerMode]);

  useEffect(() => {
    levelEnabledRef.current = levelEnabled;
  }, [levelEnabled]);

  useEffect(() => {
    hasSuggestionRef.current = hasSuggestion;
  }, [hasSuggestion]);

  useEffect(() => {
    coachModeRef.current = coachMode;
  }, [coachMode]);

  useEffect(() => {
    scenePresetRef.current = scenePreset;
  }, [scenePreset]);

  useEffect(() => {
    countdownLeftRef.current = countdownLeft;
  }, [countdownLeft]);

  useEffect(() => {
    return () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
      if (recordIntervalRef.current) clearInterval(recordIntervalRef.current);
      if (dialTimerRef.current) clearTimeout(dialTimerRef.current);
      if (zoomRafRef.current) cancelAnimationFrame(zoomRafRef.current);
      if (focusDimTimerRef.current) clearTimeout(focusDimTimerRef.current);
      if (focusHideTimerRef.current) clearTimeout(focusHideTimerRef.current);
      if (autoShootTimerRef.current) clearTimeout(autoShootTimerRef.current);
    };
  }, []);

  const handlePickGhostImage = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.8,
      });
      if (!result.canceled && result.assets?.[0]?.uri) {
        setGhostPack('none');
        setGhostUri(result.assets[0].uri);
      }
    } catch (err) {
      console.warn('Ghost picker error:', err.message);
    }
  };

  const cycleScenePreset = () => {
    Haptics.selectionAsync();
    const idx = SCENE_PRESETS.findIndex((s) => s.key === scenePresetRef.current);
    const next = SCENE_PRESETS[(idx + 1) % SCENE_PRESETS.length].key;
    scenePresetRef.current = next;
    setScenePreset(next);
  };

  const toggleVideoRes = () => {
    if (isRecordingRef.current) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setVideoRes((prev) => (prev === '1080p' ? '2160p' : '1080p'));
  };

  const cycleVideoFps = () => {
    if (isRecordingRef.current) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setVideoFps((prev) => {
      const idx = VIDEO_FPS_OPTIONS.indexOf(prev);
      return VIDEO_FPS_OPTIONS[(idx + 1) % VIDEO_FPS_OPTIONS.length];
    });
  };

  // --- Tap-to-Focus + Sun Exposure Slider + AE/AF Lock ---
  const clearFocusTimers = () => {
    if (focusDimTimerRef.current) clearTimeout(focusDimTimerRef.current);
    if (focusHideTimerRef.current) clearTimeout(focusHideTimerRef.current);
  };

  const scheduleFocusAutoFade = () => {
    clearFocusTimers();
    if (aeAfLockedRef.current) return;
    focusDimTimerRef.current = setTimeout(() => {
      Animated.timing(focusOpacityAnim, {
        toValue: 0.45,
        duration: 280,
        useNativeDriver: true,
      }).start();
    }, 1800);

    focusHideTimerRef.current = setTimeout(() => {
      Animated.timing(focusOpacityAnim, {
        toValue: 0,
        duration: 320,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished && !aeAfLockedRef.current) {
          focusPointRef.current = null;
          setFocusPoint(null);
        }
      });
    }, 3600);
  };

  const triggerFocusAt = (x, y, lockMode = false) => {
    clearFocusTimers();
    applyEvIndex(EV_DEFAULT_IDX);

    const frame = activeFrameRef.current;
    const cf = camFrameRef.current;
    const clampedX = Math.max(frame.left + 38, Math.min(frame.left + frame.width - 38, x));
    const clampedY = Math.max(frame.top + 38, Math.min(frame.top + frame.height - 38, y));

    const pt = { x: clampedX, y: clampedY };
    focusPointRef.current = pt;
    setFocusPoint(pt);

    aeAfLockedRef.current = lockMode;
    setAeAfLocked(lockMode);

    if (deviceRef.current?.supportsFocus && cameraRef.current) {
      const localX = Math.max(0, Math.min(cf.width, clampedX - cf.left));
      const localY = Math.max(0, Math.min(cf.height, clampedY - cf.top));
      cameraRef.current.focus({ x: localX, y: localY }).catch(() => {});
    }

    if (lockMode) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      focusOpacityAnim.setValue(1);
      Animated.sequence([
        Animated.timing(focusScaleAnim, { toValue: 1.28, duration: 95, useNativeDriver: true }),
        Animated.timing(focusScaleAnim, { toValue: 0.96, duration: 95, useNativeDriver: true }),
        Animated.timing(focusScaleAnim, { toValue: 1.16, duration: 95, useNativeDriver: true }),
        Animated.spring(focusScaleAnim, { toValue: 1, tension: 200, friction: 15, useNativeDriver: true }),
      ]).start();
    } else {
      Haptics.selectionAsync();
      focusOpacityAnim.setValue(1);
      focusScaleAnim.setValue(1.36);
      Animated.spring(focusScaleAnim, {
        toValue: 1,
        tension: 210,
        friction: 16,
        useNativeDriver: true,
      }).start();
      scheduleFocusAutoFade();
    }
  };

  const vfTouchRef = useRef({
    x: 0,
    y: 0,
    startEvVal: 0,
    dragOriginDy: 0,
    didDragSun: false,
    didLongPress: false,
    longPressTimer: null,
  });

  const viewfinderFocusResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: (evt) =>
        evt.nativeEvent.touches.length === 1 && drawerModeRef.current === 'none',
      onMoveShouldSetPanResponder: (evt, g) =>
        evt.nativeEvent.touches.length === 1 &&
        drawerModeRef.current === 'none' &&
        Math.abs(g.dy) > 6 &&
        Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderGrant: (evt) => {
        const { pageX, pageY } = evt.nativeEvent;
        const st = vfTouchRef.current;
        if (st.longPressTimer) clearTimeout(st.longPressTimer);
        st.x = pageX;
        st.y = pageY;
        st.startEvVal = sunEvValRef.current;
        st.dragOriginDy = 0;
        st.didDragSun = false;
        st.didLongPress = false;

        st.longPressTimer = setTimeout(() => {
          st.didLongPress = true;
          triggerFocusAt(st.x, st.y, true);
        }, 520);
      },
      onPanResponderMove: (evt, g) => {
        const st = vfTouchRef.current;
        if (evt.nativeEvent.touches.length > 1) {
          if (st.longPressTimer) clearTimeout(st.longPressTimer);
          return;
        }
        if (Math.hypot(g.dx, g.dy) > 10 && st.longPressTimer) {
          clearTimeout(st.longPressTimer);
          st.longPressTimer = null;
        }

        if (
          focusPointRef.current &&
          Math.abs(g.dy) > 8 &&
          Math.abs(g.dy) > Math.abs(g.dx)
        ) {
          if (!st.didDragSun) {
            st.didDragSun = true;
            st.dragOriginDy = g.dy;
            setSunDragging(true);
            clearFocusTimers();
            focusOpacityAnim.setValue(1);
          }

          const nextEv = Math.max(
            -2.0,
            Math.min(2.0, st.startEvVal - (g.dy - st.dragOriginDy) / 185)
          );
          sunEvValRef.current = nextEv;
          sunEvAnim.setValue(nextEv);

          const nextIdx = Math.max(
            0,
            Math.min(EV_STEPS.length - 1, Math.round((nextEv + 2.0) * 10))
          );
          if (nextIdx !== evIndexRef.current) {
            evIndexRef.current = nextIdx;
            setEvIndex(nextIdx);
            if (nextIdx === EV_DEFAULT_IDX) {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            } else {
              Haptics.selectionAsync();
            }
          }
        }
      },
      onPanResponderRelease: (_, g) => {
        const st = vfTouchRef.current;
        if (st.longPressTimer) {
          clearTimeout(st.longPressTimer);
          st.longPressTimer = null;
        }
        if (st.didDragSun) {
          setSunDragging(false);
          scheduleFocusAutoFade();
        } else if (!st.didLongPress && Math.hypot(g.dx, g.dy) < 12) {
          triggerFocusAt(st.x, st.y, false);
        }
      },
      onPanResponderTerminate: () => {
        const st = vfTouchRef.current;
        if (st.longPressTimer) {
          clearTimeout(st.longPressTimer);
          st.longPressTimer = null;
        }
        setSunDragging(false);
      },
    })
  ).current;

  // --- Liquid Glass Navbar (VIDEO | PHOTO) ---
  const switchCaptureMode = (nextMode) => {
    if (isRecordingRef.current || countdownLeftRef.current > 0) return;
    const isVid = nextMode === 'video';
    navHoverModeRef.current = nextMode;
    setNavHoverMode(nextMode);

    Animated.spring(pillCapsuleX, {
      toValue: isVid ? 0 : NAV_ITEM_W,
      tension: 220,
      friction: 22,
      useNativeDriver: true,
    }).start();

    if (nextMode === captureModeRef.current) return;

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    captureModeRef.current = nextMode;
    setCaptureMode(nextMode);
    setDrawerMode('none');

    if (isVid && !hasMicPermRef.current) {
      requestMicPerm();
    }

    if (worldCenterRef.current) clearSuggestion();

    Animated.timing(videoModeMorph, {
      toValue: isVid ? 1 : 0,
      duration: 210,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  };

  const navDragStartXRef = useRef(NAV_ITEM_W);

  const navPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, g) =>
        !isRecordingRef.current && Math.abs(g.dx) > 5 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderGrant: () => {
        navDragStartXRef.current = captureModeRef.current === 'video' ? 0 : NAV_ITEM_W;
        Animated.spring(capsuleScale, {
          toValue: 1.07,
          tension: 240,
          friction: 18,
          useNativeDriver: true,
        }).start();
      },
      onPanResponderMove: (_, g) => {
        const raw = navDragStartXRef.current + g.dx;
        let clamped = raw;
        if (raw < 0) clamped = raw * 0.16;
        else if (raw > NAV_ITEM_W) clamped = NAV_ITEM_W + (raw - NAV_ITEM_W) * 0.16;

        pillCapsuleX.setValue(clamped);

        const nextHover = clamped < NAV_ITEM_W / 2 ? 'video' : 'photo';
        if (nextHover !== navHoverModeRef.current) {
          navHoverModeRef.current = nextHover;
          setNavHoverMode(nextHover);
          Haptics.selectionAsync();
        }
      },
      onPanResponderRelease: () => {
        Animated.spring(capsuleScale, {
          toValue: 1,
          tension: 220,
          friction: 18,
          useNativeDriver: true,
        }).start();
        switchCaptureMode(navHoverModeRef.current);
      },
      onPanResponderTerminate: () => {
        Animated.spring(capsuleScale, {
          toValue: 1,
          tension: 220,
          friction: 18,
          useNativeDriver: true,
        }).start();
        switchCaptureMode(captureModeRef.current);
      },
    })
  ).current;

  useEffect(() => {
    Animated.spring(presetSlideX, {
      toValue: presetIndex * 48,
      tension: 210,
      friction: 22,
      useNativeDriver: true,
    }).start();
  }, [presetIndex]);

  const topMaskY = useRef(new Animated.Value(activeFrame.top)).current;
  const bottomMaskY = useRef(new Animated.Value(activeFrame.top + activeFrame.height)).current;
  const zoomBottomAnim = useRef(new Animated.Value(activeFrame.zoomBottom)).current;

  const gridTopAnim = useRef(new Animated.Value(activeFrame.top)).current;
  const gridLeftAnim = useRef(new Animated.Value(activeFrame.left)).current;
  const gridWidthAnim = useRef(new Animated.Value(activeFrame.width)).current;
  const gridHeightAnim = useRef(new Animated.Value(activeFrame.height)).current;

  useEffect(() => {
    const nativeSpring = { tension: 120, friction: 17, useNativeDriver: true };
    const layoutSpring = { tension: 120, friction: 17, useNativeDriver: false };

    Animated.parallel([
      Animated.spring(topMaskY, { toValue: activeFrame.top, ...nativeSpring }),
      Animated.spring(bottomMaskY, { toValue: activeFrame.top + activeFrame.height, ...nativeSpring }),
      Animated.spring(zoomBottomAnim, { toValue: activeFrame.zoomBottom, ...nativeSpring }),
    ]).start();

    Animated.parallel([
      Animated.spring(gridTopAnim, { toValue: activeFrame.top, ...layoutSpring }),
      Animated.spring(gridLeftAnim, { toValue: activeFrame.left, ...layoutSpring }),
      Animated.spring(gridWidthAnim, { toValue: activeFrame.width, ...layoutSpring }),
      Animated.spring(gridHeightAnim, { toValue: activeFrame.height, ...layoutSpring }),
    ]).start();
  }, [activeFrame]);

  const openDial = () => {
    if (dialTimerRef.current) clearTimeout(dialTimerRef.current);
    setDialOpen(true);
    Animated.spring(dialAnim, {
      toValue: 1,
      tension: 160,
      friction: 17,
      useNativeDriver: true,
    }).start();
  };

  const closeDial = () => {
    if (dialTimerRef.current) clearTimeout(dialTimerRef.current);
    Animated.timing(dialAnim, {
      toValue: 0,
      duration: 190,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setDialOpen(false);
    });
  };

  const scheduleDialClose = (delay = 400) => {
    if (dialTimerRef.current) clearTimeout(dialTimerRef.current);
    dialTimerRef.current = setTimeout(closeDial, delay);
  };

  const openSubSheet = (sheetKey) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    closeDial();
    setLastSubSheet(sheetKey);
    setDrawerMode(sheetKey);
  };

  const isSubSheetOpen = drawerMode !== 'none' && drawerMode !== 'menu';

  useEffect(() => {
    const showMenu = drawerMode === 'menu';
    const showSub = drawerMode !== 'none' && drawerMode !== 'menu';
    const springIn = { tension: 140, friction: 17, useNativeDriver: true };
    const timingOut = { duration: 170, easing: Easing.out(Easing.cubic), useNativeDriver: true };

    Animated.parallel([
      showMenu
        ? Animated.spring(menuDrawerAnim, { toValue: 1, ...springIn })
        : Animated.timing(menuDrawerAnim, { toValue: 0, ...timingOut }),
      showSub
        ? Animated.spring(subSheetAnim, { toValue: 1, ...springIn })
        : Animated.timing(subSheetAnim, { toValue: 0, ...timingOut }),
      Animated.timing(controlsFadeAnim, {
        toValue: drawerMode === 'none' ? 1 : 0,
        duration: 160,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [drawerMode]);

  const projectWorldBox = (updateDimensions = false) => {
    const centerRay = worldCenterRef.current;
    const R = currentRotMatRef.current;
    if (!centerRay || !R) return;

    const frame = activeFrameRef.current;
    const frameCx = frame.left + frame.width / 2;
    const frameCy = frame.top + frame.height / 2;
    const d = mulMatTVec(R, centerRay);

    if (d[2] >= -0.05) {
      if (boxVisibleRef.current) {
        boxVisibleRef.current = false;
        setBoxVisible(false);
      }
      return;
    }

    if (!boxVisibleRef.current) {
      boxVisibleRef.current = true;
      setBoxVisible(true);
    }

    const fNow = BASE_FOCAL_RATIO * frame.height * zoomFactorRef.current;
    const rawCx = frameCx + fNow * (d[0] / -d[2]);
    const rawCy = frameCy - fNow * (d[1] / -d[2]);

    if (!smoothPosRef.current.ready) {
      smoothPosRef.current = { x: rawCx, y: rawCy, ready: true };
    } else {
      const alpha = 0.38;
      smoothPosRef.current.x += (rawCx - smoothPosRef.current.x) * alpha;
      smoothPosRef.current.y += (rawCy - smoothPosRef.current.y) * alpha;
    }

    const cx = smoothPosRef.current.x;
    const cy = smoothPosRef.current.y;

    const zoomScale = zoomFactorRef.current / baseScanZoomRef.current;
    const w = baseBoxSizeRef.current.w * zoomScale;
    const h = baseBoxSizeRef.current.h * zoomScale;

    if (
      updateDimensions ||
      Math.abs(w - boxDimsRef.current.w) > 1.5 ||
      Math.abs(h - boxDimsRef.current.h) > 1.5
    ) {
      boxDimsRef.current = { w, h };
      setBoxDims({ w, h });
    }

    boxPosX.setValue(cx - w / 2);
    boxPosY.setValue(cy - h / 2);

    const distFromCenter = Math.hypot(cx - frameCx, cy - frameCy);
    const isCentered = distFromCenter < 52;
    const isFilled = w >= frame.width * 0.80;

    let nextState = 'off';
    if (isCentered && isFilled) nextState = 'perfect';
    else if (isCentered) nextState = 'centered';

    if (nextState !== alignStateRef.current) {
      alignStateRef.current = nextState;
      setAlignState(nextState);
      if (nextState === 'perfect') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } else if (nextState === 'centered') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
    }
  };

  const updateZoomFactor = (nextVal, withHaptics = false) => {
    const minZ = minZoomFactorRef.current;
    const prevZ = zoomFactorRef.current;
    const clamped = Math.max(minZ, Math.min(8.0, nextVal));

    zoomFactorRef.current = clamped;
    setZoomFactor(clamped);
    projectWorldBox(true);

    if (!isPresetAnimatingRef.current) {
      const idx = clamped < 0.85 ? 0 : clamped < 1.65 ? 1 : 2;
      if (idx !== presetIndexRef.current) {
        presetIndexRef.current = idx;
        setPresetIndex(idx);
      }
    }

    if (withHaptics) {
      let hitDetent = null;
      for (const d of ZOOM_DETENTS) {
        if (d < minZ) continue;
        const crossed = (prevZ < d && clamped >= d) || (prevZ > d && clamped <= d);
        const inside = Math.abs(clamped - d) < 0.035;
        if (crossed || (inside && lastDetentHitRef.current !== d)) {
          hitDetent = d;
          break;
        }
      }

      if (hitDetent !== null) {
        lastDetentHitRef.current = hitDetent;
        lastHapticTickRef.current = Math.round(clamped * 10);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } else {
        if (lastDetentHitRef.current !== null && Math.abs(clamped - lastDetentHitRef.current) > 0.09) {
          lastDetentHitRef.current = null;
        }
        const tick = Math.round(clamped * (clamped < 1 ? 20 : 10));
        if (tick !== lastHapticTickRef.current) {
          lastHapticTickRef.current = tick;
          Haptics.selectionAsync();
        }
      }
    }
  };

  const animateZoomTo = (targetVal, withDetentHaptic = true, targetIdx = null) => {
    if (zoomRafRef.current) cancelAnimationFrame(zoomRafRef.current);
    const startVal = zoomFactorRef.current;
    const clampedTarget = Math.max(minZoomFactorRef.current, Math.min(8.0, targetVal));

    if (targetIdx !== null) {
      isPresetAnimatingRef.current = true;
      presetIndexRef.current = targetIdx;
      setPresetIndex(targetIdx);
    }

    if (withDetentHaptic) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      lastDetentHitRef.current = clampedTarget;
    }

    const logStart = Math.log2(startVal);
    const logTarget = Math.log2(clampedTarget);
    const octaves = Math.abs(logTarget - logStart);
    if (octaves < 0.005) {
      updateZoomFactor(clampedTarget, false);
      isPresetAnimatingRef.current = false;
      return;
    }

    const duration = Math.round(210 + octaves * 55);
    const startTime = Date.now();

    const step = () => {
      const t = Math.min(1, (Date.now() - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const val = t >= 1 ? clampedTarget : Math.pow(2, logStart + (logTarget - logStart) * eased);
      updateZoomFactor(val, false);
      if (t < 1) {
        zoomRafRef.current = requestAnimationFrame(step);
      } else {
        isPresetAnimatingRef.current = false;
        zoomRafRef.current = null;
      }
    };

    zoomRafRef.current = requestAnimationFrame(step);
  };

  const snapIfNearDetent = () => {
    const curr = zoomFactorRef.current;
    const presets = [
      { d: 0.5, idx: 0 },
      { d: 1, idx: 1 },
      { d: 2, idx: 2 },
    ];
    for (const p of presets) {
      if (p.d < minZoomFactorRef.current) continue;
      if (Math.abs(curr - p.d) < 0.05 && Math.abs(curr - p.d) > 0.002) {
        animateZoomTo(p.d, false, p.idx);
        return;
      }
    }
  };

  // Two-finger Pinch-to-Zoom
  const pinchStartDistRef = useRef(null);
  const pinchStartFactorRef = useRef(1.0);

  const pinchResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: (evt) => evt.nativeEvent.touches.length === 2,
      onMoveShouldSetPanResponder: (evt) => evt.nativeEvent.touches.length === 2,
      onPanResponderGrant: (evt) => {
        const touches = evt.nativeEvent.touches;
        if (touches.length === 2) {
          if (zoomRafRef.current) cancelAnimationFrame(zoomRafRef.current);
          isPresetAnimatingRef.current = false;
          pinchStartDistRef.current = Math.hypot(
            touches[0].pageX - touches[1].pageX,
            touches[0].pageY - touches[1].pageY
          );
          pinchStartFactorRef.current = zoomFactorRef.current;
          setDrawerMode('none');
          openDial();
        }
      },
      onPanResponderMove: (evt) => {
        const touches = evt.nativeEvent.touches;
        if (touches.length === 2) {
          const dist = Math.hypot(
            touches[0].pageX - touches[1].pageX,
            touches[0].pageY - touches[1].pageY
          );
          if (pinchStartDistRef.current === null) {
            pinchStartDistRef.current = dist;
            pinchStartFactorRef.current = zoomFactorRef.current;
            return;
          }
          const ratio = dist / Math.max(30, pinchStartDistRef.current);
          const rawTarget = pinchStartFactorRef.current * Math.pow(ratio, 1.15);
          const smoothed = zoomFactorRef.current + (rawTarget - zoomFactorRef.current) * 0.4;
          updateZoomFactor(smoothed, true);
        }
      },
      onPanResponderRelease: () => {
        pinchStartDistRef.current = null;
        snapIfNearDetent();
        scheduleDialClose(420);
      },
      onPanResponderTerminate: () => {
        pinchStartDistRef.current = null;
        scheduleDialClose(400);
      },
    })
  ).current;

  // Curved Zoom Wheel Scrubber
  const dialStartLogRef = useRef(0);

  const dialResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 6,
      onPanResponderGrant: () => {
        if (zoomRafRef.current) cancelAnimationFrame(zoomRafRef.current);
        isPresetAnimatingRef.current = false;
        dialStartLogRef.current = Math.log2(zoomFactorRef.current);
        setDrawerMode('none');
        openDial();
      },
      onPanResponderMove: (_, g) => {
        const deltaLog = -g.dx / 105;
        const rawTarget = Math.pow(2, dialStartLogRef.current + deltaLog);
        const smoothed = zoomFactorRef.current + (rawTarget - zoomFactorRef.current) * 0.45;
        updateZoomFactor(smoothed, true);
      },
      onPanResponderRelease: () => {
        snapIfNearDetent();
        scheduleDialClose(400);
      },
      onPanResponderTerminate: () => {
        scheduleDialClose(400);
      },
    })
  ).current;

  // CoreMotion 3D Attitude + Always-On Horizon & Flat-Lay Level
  useEffect(() => {
    DeviceMotion.setUpdateInterval(16);
    let lastTiltUpdate = 0;

    const sub = DeviceMotion.addListener((data) => {
      if (!data.rotation) return;
      const { alpha, beta, gamma } = data.rotation;
      const R = buildRotationMatrix(alpha, beta, gamma);
      currentRotMatRef.current = R;

      if (worldCenterRef.current) {
        projectWorldBox(false);
      }

      const upX = R[6];
      const upY = R[7];
      const upZ = R[8];
      const flat = Math.abs(upZ) > 0.88;

      if (flat !== isFlatLayRef.current) {
        isFlatLayRef.current = flat;
        setIsFlatLay(flat);
      }

      let deadLevel = false;
      if (flat) {
        const clampedX = Math.max(-44, Math.min(44, upX * 125));
        const clampedY = Math.max(-44, Math.min(44, -upY * 125));
        deadLevel = Math.hypot(upX, upY) < 0.036;
        flatXAnim.setValue(deadLevel ? 0 : clampedX);
        flatYAnim.setValue(deadLevel ? 0 : clampedY);
      } else {
        const rawRollDeg = Math.atan2(upX, upY) * (180 / Math.PI);
        const showHorizon = Math.abs(rawRollDeg) < 28;
        if (showHorizon !== horizonVisibleRef.current) {
          horizonVisibleRef.current = showHorizon;
          setHorizonVisible(showHorizon);
        }
        deadLevel = Math.abs(rawRollDeg) < 1.3;
        levelRollAnim.setValue(deadLevel ? 0 : Math.max(-45, Math.min(45, rawRollDeg)));

        const now = Date.now();
        if (now - lastTiltUpdate > 65) {
          lastTiltUpdate = now;
          setTiltDeg(Math.max(-45, Math.min(45, rawRollDeg)));
        }
      }

      if (deadLevel !== isDeadLevelRef.current) {
        isDeadLevelRef.current = deadLevel;
        setIsDeadLevel(deadLevel);
        if (deadLevel && levelEnabledRef.current && !hasSuggestionRef.current) {
          Haptics.selectionAsync();
        }
      }
    });

    return () => sub.remove();
  }, []);

  const clearSuggestion = () => {
    if (autoShootTimerRef.current) {
      clearTimeout(autoShootTimerRef.current);
      autoShootTimerRef.current = null;
    }
    autoShotFiredRef.current = false;

    if (!worldCenterRef.current && !hasSuggestion) return;
    Animated.parallel([
      Animated.timing(boxAppearAnim, {
        toValue: 0,
        duration: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(tipFadeAnim, { toValue: 0, duration: 160, useNativeDriver: true }),
    ]).start(() => {
      worldCenterRef.current = null;
      smoothPosRef.current.ready = false;
      alignStateRef.current = 'off';
      setHasSuggestion(false);
      setAlignState('off');
      setCoach((p) => ({ ...p, tip: '' }));
    });
  };

  const selectAspect = (key) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    aspectKeyRef.current = key;
    setAspectKey(key);
    if (worldCenterRef.current) clearSuggestion();
  };

  const quickCycleFlash = () => {
    Haptics.selectionAsync();
    setFlashMode((prev) => (prev === 'off' ? 'auto' : prev === 'auto' ? 'on' : 'off'));
  };

  // Zero-blink native takeSnapshot for Scene-Aware AI Composition Scan
  const handleFindFrame = async () => {
    if (!cameraReady || !cameraRef.current || isScanning || isRecordingRef.current) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setDrawerMode('none');
    setIsScanning(true);
    autoShotFiredRef.current = false;

    Animated.timing(tipFadeAnim, { toValue: 1, duration: 180, useNativeDriver: true }).start();

    try {
      const captureRotMat = currentRotMatRef.current;
      const captureZoom = zoomFactorRef.current;
      const frame = activeFrameRef.current;
      const isVid = captureModeRef.current === 'video';
      const aspectCfg = ASPECT_OPTIONS[isVid ? '16:9' : aspectKeyRef.current];

      const snap = await cameraRef.current.takeSnapshot({ quality: 65 });
      const snapUri = ensureFileUri(snap.path);
      const { width: imgW, height: imgH } = await getOrientedImageSize(
        snapUri,
        snap.width,
        snap.height
      );

      const cropRect = getAspectCrop(imgW, imgH, aspectCfg.wh);
      const processed = await ImageManipulator.manipulateAsync(
        snapUri,
        [{ crop: cropRect }, { resize: { width: 384 } }],
        { compress: 0.65, format: ImageManipulator.SaveFormat.JPEG, base64: true }
      );

      const promptHint = isVid ? '9:16 vertical cinematic video' : aspectCfg.prompt;
      const result = await analyzeFrame(
        processed.base64,
        promptHint,
        coachModeRef.current,
        scenePresetRef.current
      );

      if (Array.isArray(result.box_2d) && result.box_2d.length === 4 && captureRotMat) {
        const [ymin, xmin, ymax, xmax] = result.box_2d;

        let cxLocal = (((xmin + xmax) / 2) / 1000) * frame.width;
        let cyLocal = (((ymin + ymax) / 2) / 1000) * frame.height;
        const rawW = Math.max(40, ((xmax - xmin) / 1000) * frame.width);
        const rawH = Math.max(40, ((ymax - ymin) / 1000) * frame.height);

        let h = Math.sqrt((rawW * rawH) / frame.wh);
        h = Math.max(frame.height * 0.28, Math.min(frame.height * 0.78, h));
        const w = h * frame.wh;

        cxLocal = Math.max(w / 2, Math.min(frame.width - w / 2, cxLocal));
        cyLocal = Math.max(h / 2, Math.min(frame.height - h / 2, cyLocal));

        const sx0 = frame.left + cxLocal;
        const sy0 = frame.top + cyLocal;
        const frameCx = frame.left + frame.width / 2;
        const frameCy = frame.top + frame.height / 2;
        const f0 = BASE_FOCAL_RATIO * frame.height * captureZoom;

        const rayCam = [(sx0 - frameCx) / f0, -(sy0 - frameCy) / f0, -1];
        worldCenterRef.current = mulMatVec(captureRotMat, rayCam);
        baseBoxSizeRef.current = { w, h };
        baseScanZoomRef.current = captureZoom;
        smoothPosRef.current.ready = false;

        boxVisibleRef.current = true;
        alignStateRef.current = 'off';
        setBoxVisible(true);
        setAlignState('off');
        setHasSuggestion(true);

        projectWorldBox(true);

        boxAppearAnim.setValue(0);
        Animated.spring(boxAppearAnim, {
          toValue: 1,
          tension: 120,
          friction: 14,
          useNativeDriver: true,
        }).start();
      }

      setCoach({
        subject: result.subject,
        direction: result.direction,
        tip: result.tip,
        recommended_zoom: result.recommended_zoom,
      });
    } catch (err) {
      console.warn('Scan error:', err.message);
      setCoach((prev) => ({ ...prev, tip: 'could not analyze — try again' }));
    } finally {
      setIsScanning(false);
    }
  };

  const triggerShutterBlink = () => {
    flashOpacityAnim.setValue(0);
    Animated.sequence([
      Animated.timing(flashOpacityAnim, { toValue: 0.75, duration: 40, useNativeDriver: true }),
      Animated.timing(flashOpacityAnim, { toValue: 0, duration: 120, easing: Easing.out(Easing.quad), useNativeDriver: true }),
    ]).start();
  };

  const captureSinglePhotoInternal = async (forceNoFlash = false) => {
    const takeOpts = { enableShutterSound: true };
    if (deviceRef.current?.hasFlash) {
      takeOpts.flash = forceNoFlash ? 'off' : flashMode;
    }

    const photo = await cameraRef.current.takePhoto(takeOpts);
    const photoUri = ensureFileUri(photo.path);
    const aspectCfg = ASPECT_OPTIONS[aspectKeyRef.current];
    const { width: imgW, height: imgH } = await getOrientedImageSize(
      photoUri,
      photo.width,
      photo.height
    );

    let finalUri = photoUri;
    const currentRatio = imgW / imgH;
    if (Math.abs(currentRatio - aspectCfg.wh) > 0.025) {
      const cropRect = getAspectCrop(imgW, imgH, aspectCfg.wh);
      const cropped = await ImageManipulator.manipulateAsync(
        photoUri,
        [{ crop: cropRect }],
        { compress: 0.98, format: ImageManipulator.SaveFormat.JPEG }
      );
      finalUri = cropped.uri;
    }

    let assetId = null;
    let granted = mediaPerm?.granted;
    if (!granted) {
      const req = await requestMediaPerm();
      granted = req.granted;
    }
    if (granted) {
      assetId = await saveToGallerySafe(finalUri);
    }

    setRecentMedia((prev) => [{ uri: finalUri, isVideo: false, assetId }, ...prev.slice(0, 19)]);
    thumbScaleAnim.setValue(0.7);
    Animated.spring(thumbScaleAnim, {
      toValue: 1,
      tension: 180,
      friction: 13,
      useNativeDriver: true,
    }).start();
  };

  // Full-resolution single photo capture
  const executePhotoCapture = async () => {
    if (!cameraRef.current || !cameraReady || isCapturingRef.current) return;
    isCapturingRef.current = true;
    clearSuggestion();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    triggerShutterBlink();

    try {
      await captureSinglePhotoInternal(false);
    } catch (err) {
      console.warn('Capture failed:', err.message);
    } finally {
      isCapturingRef.current = false;
    }
  };

  // Hold-to-Bracket: 3-shot hardware EV bracket (-1.0 / 0.0 / +1.0 EV)
  const executeBracketCapture = async () => {
    if (
      !cameraRef.current ||
      !cameraReady ||
      isCapturingRef.current ||
      captureModeRef.current !== 'photo' ||
      isRecordingRef.current ||
      countdownLeftRef.current > 0
    ) {
      return;
    }

    isCapturingRef.current = true;
    clearSuggestion();
    setDrawerMode('none');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);

    const baseEv = EV_STEPS[evIndexRef.current] || 0;
    const minE = deviceRef.current?.minExposure ?? -2;
    const maxE = deviceRef.current?.maxExposure ?? 2;
    const steps = [-1.0, 0.0, 1.0];

    try {
      for (let i = 0; i < steps.length; i += 1) {
        const targetEv = Math.max(minE, Math.min(maxE, baseEv + steps[i]));
        setBracketEvOverride(targetEv);
        setBracketLabel(`BRACKET ${i + 1}/3 · ${formatEv(targetEv)} EV`);
        // Let AVFoundation apply sensor exposure bias before snapping
        await new Promise((r) => setTimeout(r, 270));
        Haptics.selectionAsync();
        triggerShutterBlink();
        await captureSinglePhotoInternal(true);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err) {
      console.warn('Bracket capture failed:', err.message);
    } finally {
      setBracketEvOverride(null);
      setBracketLabel('');
      isCapturingRef.current = false;
    }
  };

  const executePhotoCaptureRef = useRef(executePhotoCapture);
  executePhotoCaptureRef.current = executePhotoCapture;

  // Auto-Shoot: fires once after holding AI box green ('perfect') for 600ms
  useEffect(() => {
    if (autoShootTimerRef.current) {
      clearTimeout(autoShootTimerRef.current);
      autoShootTimerRef.current = null;
    }

    if (
      autoShoot &&
      captureMode === 'photo' &&
      hasSuggestion &&
      alignState === 'perfect' &&
      !isScanning &&
      !isRecording &&
      countdownLeft === 0 &&
      !autoShotFiredRef.current
    ) {
      autoShootTimerRef.current = setTimeout(() => {
        if (alignStateRef.current === 'perfect' && hasSuggestionRef.current && !autoShotFiredRef.current) {
          autoShotFiredRef.current = true;
          executePhotoCaptureRef.current();
        }
      }, 600);
    }

    return () => {
      if (autoShootTimerRef.current) {
        clearTimeout(autoShootTimerRef.current);
        autoShootTimerRef.current = null;
      }
    };
  }, [autoShoot, captureMode, hasSuggestion, alignState, isScanning, isRecording, countdownLeft]);

  const handlePhotoShutter = () => {
    if (countdownLeft > 0) {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
      setCountdownLeft(0);
      Haptics.selectionAsync();
      return;
    }

    if (timerSec > 0) {
      let remaining = timerSec;
      setCountdownLeft(remaining);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

      const popNum = () => {
        countdownScale.setValue(1.32);
        Animated.spring(countdownScale, { toValue: 1, tension: 180, friction: 14, useNativeDriver: true }).start();
      };
      popNum();

      countdownTimerRef.current = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
          setCountdownLeft(0);
          executePhotoCaptureRef.current();
        } else {
          setCountdownLeft(remaining);
          Haptics.selectionAsync();
          popNum();
        }
      }, 1000);
    } else {
      executePhotoCapture();
    }
  };

  // Native VisionCamera Video Recording (locked 24 / 30 / 60 FPS + standard stabilization)
  const handleVideoToggle = async () => {
    if (!cameraRef.current || (!isRecordingRef.current && !cameraReady)) return;

    if (isRecordingRef.current) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      await cameraRef.current.stopRecording();
      return;
    }

    clearSuggestion();
    setDrawerMode('none');

    if (!hasMicPerm) {
      await requestMicPerm();
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    isRecordingRef.current = true;
    setIsRecording(true);
    setRecordingSec(0);

    Animated.spring(recordMorph, {
      toValue: 1,
      tension: 190,
      friction: 18,
      useNativeDriver: false,
    }).start();

    recordIntervalRef.current = setInterval(() => {
      setRecordingSec((s) => s + 1);
    }, 1000);

    const recOpts = {
      fileType: 'mp4',
      onRecordingFinished: async (video) => {
        if (recordIntervalRef.current) clearInterval(recordIntervalRef.current);
        recordIntervalRef.current = null;
        isRecordingRef.current = false;
        setIsRecording(false);
        Animated.spring(recordMorph, { toValue: 0, tension: 190, friction: 18, useNativeDriver: false }).start();

        const uri = ensureFileUri(video.path);
        let assetId = null;

        try {
          let granted = mediaPerm?.granted;
          if (!granted) {
            const req = await requestMediaPerm();
            granted = req.granted;
          }
          if (granted) {
            assetId = await saveToGallerySafe(uri);
          }
        } catch (saveErr) {
          console.warn('Video save error:', saveErr.message);
        }

        setRecentMedia((prev) => [{ uri, isVideo: true, assetId }, ...prev.slice(0, 19)]);
        thumbScaleAnim.setValue(0.7);
        Animated.spring(thumbScaleAnim, { toValue: 1, tension: 180, friction: 13, useNativeDriver: true }).start();
      },
      onRecordingError: (err) => {
        console.warn('Video record error:', err.message);
        if (recordIntervalRef.current) clearInterval(recordIntervalRef.current);
        recordIntervalRef.current = null;
        isRecordingRef.current = false;
        setIsRecording(false);
        Animated.spring(recordMorph, { toValue: 0, tension: 190, friction: 18, useNativeDriver: false }).start();
      },
    };

    if (deviceRef.current?.hasTorch) {
      recOpts.flash = flashMode === 'on' ? 'on' : 'off';
    }

    cameraRef.current.startRecording(recOpts);
  };

  const handleMainShutterPress = () => {
    if (didLongPressShutterRef.current) {
      didLongPressShutterRef.current = false;
      return;
    }
    if (captureModeRef.current === 'video') {
      handleVideoToggle();
    } else {
      handlePhotoShutter();
    }
  };

  const handleMainShutterLongPress = () => {
    if (captureModeRef.current !== 'photo') return;
    didLongPressShutterRef.current = true;
    executeBracketCapture();
  };

  const handleFlipCamera = () => {
    if (isRecordingRef.current) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    flipCountRef.current += 1;
    Animated.spring(flipRotAnim, {
      toValue: flipCountRef.current,
      tension: 120,
      friction: 14,
      useNativeDriver: true,
    }).start();

    clearFocusTimers();
    focusPointRef.current = null;
    setFocusPoint(null);
    aeAfLockedRef.current = false;
    setAeAfLocked(false);

    if (zoomRafRef.current) cancelAnimationFrame(zoomRafRef.current);
    zoomFactorRef.current = 1.0;
    setZoomFactor(1.0);
    presetIndexRef.current = 1;
    setPresetIndex(1);
    setLowLightBoost(false);
    setFacing((f) => (f === 'back' ? 'front' : 'back'));
  };

  const handleShareMedia = async (item) => {
    if (!item?.uri) return;
    try {
      await Share.share({ url: item.uri });
    } catch (err) {
      console.warn('Share error:', err.message);
    }
  };

  const handleSaveCroppedFromGallery = async (croppedUri) => {
    let assetId = null;
    let granted = mediaPerm?.granted;
    if (!granted) {
      const req = await requestMediaPerm();
      granted = req.granted;
    }
    if (granted) {
      assetId = await saveToGallerySafe(croppedUri);
    }
    setRecentMedia((prev) => [{ uri: croppedUri, isVideo: false, assetId }, ...prev.slice(0, 19)]);
  };

  const handleDeleteMedia = (item, idx) => {
    Alert.alert(
      item.isVideo ? 'Delete Video?' : 'Delete Photo?',
      'This removes it from your gallery and recent shots.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            await deleteFromGallerySafe(item.assetId);
            setRecentMedia((prev) => {
              const next = prev.filter((_, i) => i !== idx);
              if (next.length === 0) {
                setReviewOpen(false);
                setReviewIndex(0);
              } else {
                setReviewIndex(Math.min(idx, next.length - 1));
              }
              return next;
            });
          },
        },
      ]
    );
  };

  if (!hasCamPerm) {
    return (
      <View style={styles.permContainer}>
        <Text style={styles.permText}>Camera access is needed for live framing.</Text>
        <TouchableOpacity style={styles.permBtn} onPress={requestCamPerm}>
          <Text style={styles.permBtnText}>Grant Camera Permission</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (!device) {
    return (
      <View style={styles.permContainer}>
        <ActivityIndicator color="#FFD60A" />
      </View>
    );
  }

  const isLevel = Math.abs(tiltDeg) < 2;
  const frameColor = alignState === 'perfect' ? '#30D158' : '#FFD60A';
  const currentAngle = Math.log2(zoomFactor) * DEG_PER_DOUBLING;
  const wheelRotation = -currentAngle;
  const currentMM = Math.round(zoomFactor * 26);

  const formatZoomBadge = (val) => {
    if (val < 1) return `${val.toFixed(1).replace(/^0/, '')}x`;
    return `${val.toFixed(1).replace('.0', '')}x`;
  };

  const activeSceneCfg = SCENE_PRESETS.find((s) => s.key === scenePreset) || SCENE_PRESETS[0];
  const recommendedZoomVal = parseRecommendedZoom(coach.recommended_zoom);
  const showRecommendedZoomChip =
    hasSuggestion &&
    !isScanning &&
    !isRecording &&
    drawerMode === 'none' &&
    recommendedZoomVal !== null &&
    (recommendedZoomVal >= 1 || ultraWideAvailable) &&
    Math.abs(recommendedZoomVal - zoomFactor) > 0.25;

  const statusTip = isScanning
    ? coachMode === 'pro'
      ? `pro coach (${activeSceneCfg.label.toLowerCase()})...`
      : `scanning (${activeSceneCfg.label.toLowerCase()})...`
    : alignState === 'perfect'
    ? autoShoot && captureMode === 'photo'
      ? 'hold steady — auto-shooting...'
      : 'perfect frame — take the shot'
    : alignState === 'centered'
    ? 'centered — zoom in to fill frame'
    : coach.tip;

  const pillsOpacity = dialAnim.interpolate({ inputRange: [0, 0.45, 1], outputRange: [1, 0, 0] });
  const pillsScale = dialAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0.85] });

  const arcTranslateY = dialAnim.interpolate({ inputRange: [0, 1], outputRange: [34, 0] });
  const arcScale = dialAnim.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] });

  const zoomTranslateY = Animated.multiply(zoomBottomAnim, -1);
  const tipTranslateY = Animated.subtract(zoomTranslateY, 50);

  const subSheetTranslateY = subSheetAnim.interpolate({ inputRange: [0, 1], outputRange: [64, 0] });
  const subSheetScale = subSheetAnim.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] });

  const flipSpin = flipRotAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });
  const boxEntryScale = boxAppearAnim.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] });

  const shutterBgColor = videoModeMorph.interpolate({
    inputRange: [0, 1],
    outputRange: ['#FFFFFF', '#FF3B30'],
  });
  const shutterCoreSize = recordMorph.interpolate({
    inputRange: [0, 1],
    outputRange: [61, 30],
  });
  const shutterCoreRadius = recordMorph.interpolate({
    inputRange: [0, 1],
    outputRange: [30.5, 7],
  });

  const evActive = Math.abs(evValue) >= 0.05;
  const torchMode = captureMode === 'video' && flashMode === 'on' && device.hasTorch ? 'on' : 'off';
  const frameCenterY = activeFrame.top + activeFrame.height / 2;

  return (
    <View style={styles.container} {...pinchResponder.panHandlers}>
      <StatusBar barStyle="light-content" />

      {/* Native AVFoundation Multi-Cam Engine */}
      <Camera
        ref={cameraRef}
        style={
          fullBleed
            ? StyleSheet.absoluteFill
            : {
                position: 'absolute',
                left: camFrame.left,
                top: camFrame.top,
                width: camFrame.width,
                height: camFrame.height,
              }
        }
        resizeMode="cover"
        device={device}
        format={format}
        isActive={isAppActive && !reviewOpen}
        photo={true}
        video={true}
        audio={hasMicPerm}
        zoom={visionZoom}
        exposure={hardwareExposure}
        fps={effectiveFps}
        torch={device.hasTorch ? torchMode : undefined}
        photoHdr={captureMode === 'photo' && lowLightBoost && Boolean(format?.supportsPhotoHdr)}
        lowLightBoost={lowLightBoost && Boolean(device.supportsLowLightBoost)}
        photoQualityBalance="quality"
        videoStabilizationMode={activeStabilizationMode}
        onInitialized={() => setCameraReady(true)}
      />

      {/* Shutter Capture Blink Overlay */}
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: '#000', opacity: flashOpacityAnim, zIndex: 3 }]}
      />

      {/* Frosted iOS-Style Translucent Glass Mask Bars (Top & Bottom) */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.translucentMaskBar,
          { top: -SCREEN_H, transform: [{ translateY: topMaskY }], zIndex: 4 },
        ]}
      >
        <BlurView intensity={24} tint="dark" style={StyleSheet.absoluteFill} />
        <View style={styles.translucentMaskTint} />
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.translucentMaskBar,
          { top: 0, transform: [{ translateY: bottomMaskY }], zIndex: 4 },
        ]}
      >
        <BlurView intensity={24} tint="dark" style={StyleSheet.absoluteFill} />
        <View style={styles.translucentMaskTint} />
      </Animated.View>

      {/* Clipped Composition Grid + Ghost Photo / Vector Pose Pack Overlay */}
      <CompositionOverlay
        frameTop={gridTopAnim}
        frameLeft={gridLeftAnim}
        frameWidth={gridWidthAnim}
        frameHeight={gridHeightAnim}
        gridType={gridType}
        spiralFlip={spiralFlip}
        ghostUri={ghostUri}
        ghostPack={ghostPack}
        ghostOpacity={ghostOpacity}
      />

      {/* Always-On Minimal Horizon & Automatic Top-Down Flat-Lay Level */}
      <AlwaysOnLevel
        enabled={levelEnabled}
        hidden={hasSuggestion || drawerMode !== 'none'}
        isFlatLay={isFlatLay}
        isDeadLevel={isDeadLevel}
        horizonVisible={horizonVisible}
        rollAnim={levelRollAnim}
        flatXAnim={flatXAnim}
        flatYAnim={flatYAnim}
        centerTop={frameCenterY}
      />

      {/* Viewfinder Single-Finger Touch Layer */}
      <View style={styles.viewfinderTouchArea} {...viewfinderFocusResponder.panHandlers} />

      {/* Yellow Focus Square + 60fps Sun Exposure Slider */}
      <FocusExposureReticle
        point={focusPoint}
        evAnim={sunEvAnim}
        hasEvOffset={evActive}
        showSliderLine={sunDragging}
        scaleAnim={focusScaleAnim}
        opacityAnim={focusOpacityAnim}
      />

      {/* AE/AF LOCK or Active Bracket Status Badge */}
      {(aeAfLocked || Boolean(bracketLabel)) && (
        <View style={styles.aeAfLockWrap} pointerEvents="none">
          <View style={styles.aeAfLockPill}>
            <Text style={styles.aeAfLockText}>{bracketLabel || 'AE/AF LOCK'}</Text>
          </View>
        </View>
      )}

      {/* Tap-outside Backdrop to Dismiss Drawers */}
      {drawerMode !== 'none' && (
        <TouchableOpacity
          activeOpacity={1}
          style={[StyleSheet.absoluteFill, { zIndex: 30 }]}
          onPress={() => setDrawerMode('none')}
        />
      )}

      {/* 3D World-Anchored, Ratio-Locked AI Framing Box */}
      {hasSuggestion && boxVisible && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.targetBox,
            {
              width: boxDims.w,
              height: boxDims.h,
              borderColor: frameColor,
              opacity: boxAppearAnim,
              transform: [
                { translateX: boxPosX },
                { translateY: boxPosY },
                { scale: boxEntryScale },
              ],
            },
          ]}
        >
          <View style={styles.levelContainer}>
            <View
              style={[
                styles.levelLine,
                {
                  backgroundColor: isLevel ? '#30D158' : frameColor,
                  transform: [{ rotate: `${tiltDeg}deg` }],
                },
              ]}
            />
            <View style={[styles.levelCrosshair, { backgroundColor: frameColor }]} />
          </View>

          <BlurView intensity={42} tint="dark" style={styles.subjectPill}>
            <Text style={styles.subjectText} numberOfLines={1}>
              {coach.subject}
            </Text>
            <Text style={styles.divider}>|</Text>
            <Text style={[styles.arrowText, { color: frameColor }]}>
              {alignState === 'perfect'
                ? '✓'
                : alignState === 'centered'
                ? '⊕'
                : DIRECTION_ARROWS[coach.direction] || '•'}
            </Text>
          </BlurView>
        </Animated.View>
      )}

      {/* Full-Screen Timer Countdown Number Overlay */}
      {countdownLeft > 0 && (
        <View style={styles.countdownOverlay} pointerEvents="none">
          <Animated.Text style={[styles.countdownNumber, { transform: [{ scale: countdownScale }] }]}>
            {countdownLeft}
          </Animated.Text>
        </View>
      )}

      {/* Top Minimal Status Bar */}
      <View style={styles.topBar} pointerEvents="box-none">
        {isRecording ? (
          <View style={styles.recPill}>
            <View style={styles.recDot} />
            <Text style={styles.recTimeText}>{formatRecTime(recordingSec)}</Text>
          </View>
        ) : (
          <>
            {captureMode === 'video' ? (
              <View style={styles.topLeftVideoRow}>
                <TouchableOpacity activeOpacity={0.7} onPress={toggleVideoRes} style={styles.topVideoChip}>
                  <Text style={[styles.topMpText, videoRes === '2160p' && { color: '#FFD60A' }]}>
                    {videoResCfg.badge}
                  </Text>
                </TouchableOpacity>
                <Text style={styles.topVideoDot}>·</Text>
                <TouchableOpacity activeOpacity={0.7} onPress={cycleVideoFps} style={styles.topVideoChip}>
                  <Text style={[styles.topMpText, videoFps === 24 && { color: '#FFD60A' }]}>
                    {videoFps}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => openSubSheet('resolution')}
                style={styles.topLeftMpBtn}
              >
                <Text style={[styles.topMpText, resolutionKey === '48' && { color: '#FFD60A' }]}>
                  {resolutionKey}MP
                </Text>
              </TouchableOpacity>
            )}

            <View style={styles.topIndicators}>
              <TouchableOpacity activeOpacity={0.7} onPress={quickCycleFlash} style={styles.topIconHit}>
                <Ionicons
                  name={flashMode === 'off' ? 'flash-off-outline' : 'flash'}
                  size={17}
                  color={flashMode === 'on' ? '#FFD60A' : 'rgba(255,255,255,0.88)'}
                />
                {flashMode === 'auto' && <Text style={styles.topMiniA}>A</Text>}
              </TouchableOpacity>

              <TouchableOpacity activeOpacity={0.7} onPress={() => openSubSheet('exposure')} style={styles.topIconHit}>
                <View style={{ alignItems: 'center' }}>
                  <Text style={[styles.evTopText, evActive && { color: '#FFD60A' }]}>
                    {formatEv(evValue)}
                  </Text>
                  <Text style={[styles.evSubText, evActive && { color: '#FFD60A' }]}>EV</Text>
                </View>
              </TouchableOpacity>

              {captureMode === 'photo' && (
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setLowLightBoost((v) => !v);
                  }}
                  style={styles.topIconHit}
                >
                  <Ionicons
                    name={lowLightBoost ? 'moon' : 'moon-outline'}
                    size={15}
                    color={lowLightBoost ? '#FFD60A' : 'rgba(255,255,255,0.82)'}
                  />
                </TouchableOpacity>
              )}

              {captureMode === 'photo' && timerSec > 0 && (
                <TouchableOpacity activeOpacity={0.7} onPress={() => openSubSheet('timer')} style={styles.topIconHit}>
                  <Ionicons name="timer-outline" size={16} color="#FFD60A" />
                  <Text style={styles.topMiniSec}>{timerSec}s</Text>
                </TouchableOpacity>
              )}

              {hasAnyGhost && (
                <TouchableOpacity activeOpacity={0.7} onPress={() => openSubSheet('ghost')} style={styles.topIconHit}>
                  <Ionicons name="layers-outline" size={15} color="#FFD60A" />
                </TouchableOpacity>
              )}

              {coachMode === 'pro' && (
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setCoachMode('fast');
                  }}
                  style={styles.topBadgeChip}
                >
                  <Text style={styles.topBadgeChipText}>PRO</Text>
                </TouchableOpacity>
              )}

              {autoShoot && captureMode === 'photo' && (
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setAutoShoot(false);
                  }}
                  style={[styles.topBadgeChip, { borderColor: 'rgba(48,209,88,0.6)' }]}
                >
                  <Text style={[styles.topBadgeChipText, { color: '#30D158' }]}>AUTO</Text>
                </TouchableOpacity>
              )}
            </View>

            {hasSuggestion && (
              <TouchableOpacity onPress={clearSuggestion} style={styles.clearGlassWrap}>
                <BlurView intensity={35} tint="dark" style={styles.clearPill}>
                  <Ionicons name="close" size={12} color="rgba(255,255,255,0.9)" />
                  <Text style={styles.clearPillText}>Clear</Text>
                </BlurView>
              </TouchableOpacity>
            )}
          </>
        )}
      </View>

      {/* Floating Coaching Tip + 1-Tap Recommended Zoom Chip */}
      {(Boolean(statusTip) || showRecommendedZoomChip) && drawerMode === 'none' && !isRecording && (
        <Animated.View
          pointerEvents="box-none"
          style={[
            styles.tipFloatingWrap,
            {
              opacity: Animated.multiply(tipFadeAnim, pillsOpacity),
              transform: [{ translateY: tipTranslateY }, { scale: pillsScale }],
            },
          ]}
        >
          {showRecommendedZoomChip && (
            <TouchableOpacity
              activeOpacity={0.78}
              onPress={() => {
                const idx =
                  recommendedZoomVal <= 0.6 ? 0 : recommendedZoomVal <= 1.2 ? 1 : 2;
                animateZoomTo(recommendedZoomVal, true, idx);
              }}
              style={styles.jumpZoomWrap}
            >
              <BlurView intensity={44} tint="dark" style={styles.jumpZoomPill}>
                <Ionicons name="scan-circle-outline" size={13} color="#FFD60A" />
                <Text style={styles.jumpZoomText}>Jump to {coach.recommended_zoom}</Text>
              </BlurView>
            </TouchableOpacity>
          )}

          {Boolean(statusTip) && (
            <View pointerEvents="none" style={styles.tipPillOuter}>
              <BlurView intensity={40} tint="dark" style={styles.tipPill}>
                <Text style={[styles.tipPillText, alignState === 'perfect' && { color: '#30D158' }]}>
                  {statusTip}
                </Text>
              </BlurView>
            </View>
          )}
        </Animated.View>
      )}

      {/* Compact Lower Curved Semicircular Zoom Wheel */}
      <Animated.View
        pointerEvents={dialOpen && drawerMode === 'none' ? 'auto' : 'none'}
        {...dialResponder.panHandlers}
        style={[
          styles.arcOverlay,
          {
            opacity: dialAnim,
            transform: [{ translateY: arcTranslateY }, { scale: arcScale }],
          },
        ]}
      >
        <BlurView intensity={42} tint="dark" style={styles.arcGlassCircle}>
          <View style={styles.arcNeedleTriangle} />

          <View style={styles.arcCenterReadout} pointerEvents="none">
            <Text style={styles.arcReadoutZoom}>{zoomFactor.toFixed(1)}x</Text>
            <Text style={styles.arcReadoutMm}>{currentMM}MM</Text>
          </View>

          {dialOpen && (
            <View
              pointerEvents="none"
              style={[
                styles.arcWheelSpinner,
                { transform: [{ rotate: `${wheelRotation}deg` }] },
              ]}
            >
              {DIAL_TICKS.map((t) => {
                const distDeg = Math.abs(t.angle - currentAngle);
                let labelOpacity = 0;
                if (distDeg >= 15 && distDeg < 24) labelOpacity = (distDeg - 15) / 9;
                else if (distDeg >= 24 && distDeg <= 44) labelOpacity = 1;
                else if (distDeg > 44 && distDeg < 55) labelOpacity = 1 - (distDeg - 44) / 11;

                return (
                  <View
                    key={t.id}
                    style={[styles.arcTickArm, { transform: [{ rotate: `${t.angle}deg` }] }]}
                  >
                    <View style={[styles.arcTickBar, t.major && styles.arcTickBarMajor]} />
                    {t.label && labelOpacity > 0.02 && (
                      <View style={{ opacity: labelOpacity, alignItems: 'center' }}>
                        <Text style={styles.arcTickLabel}>{t.label}</Text>
                        {t.mm && <Text style={styles.arcTickMm}>{t.mm}</Text>}
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          )}
        </BlurView>
      </Animated.View>

      {/* Zoom Buttons (.5 | 1x | 2) */}
      <Animated.View
        pointerEvents={drawerMode === 'none' && !dialOpen ? 'auto' : 'none'}
        style={[
          styles.zoomRowWrap,
          {
            opacity: Animated.multiply(controlsFadeAnim, pillsOpacity),
            transform: [{ translateY: zoomTranslateY }, { scale: pillsScale }],
          },
        ]}
        {...dialResponder.panHandlers}
      >
        <View style={styles.zoomButtonsRow}>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.zoomSlidingBubbleWrap,
              { transform: [{ translateX: presetSlideX }] },
            ]}
          >
            <BlurView intensity={32} tint="dark" style={styles.zoomActiveBubble} />
          </Animated.View>

          {[
            { idx: 0, key: 0.5, label: '.5', activeLabel: '.5x', disabled: !ultraWideAvailable },
            { idx: 1, key: 1, label: '1', activeLabel: '1x', disabled: false },
            { idx: 2, key: 2, label: '2', activeLabel: '2x', disabled: false },
          ].map((btn) => {
            const isActive = presetIndex === btn.idx;
            const displayText = isActive
              ? isPresetAnimatingRef.current
                ? btn.activeLabel
                : formatZoomBadge(zoomFactor)
              : btn.label;

            return (
              <TouchableOpacity
                key={btn.label}
                activeOpacity={0.75}
                onPress={() => {
                  if (btn.disabled) return;
                  animateZoomTo(btn.key, true, btn.idx);
                }}
                style={[styles.zoomTapZone, btn.disabled && { opacity: 0.35 }]}
              >
                <Text style={isActive ? styles.zoomActiveText : styles.zoomInactiveText}>
                  {displayText}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </Animated.View>

      {/* Main Shutter Row (Scan + Scene Preset Pill | Shutter w/ Hold-to-Bracket | Menu) */}
      <Animated.View
        pointerEvents={drawerMode === 'menu' ? 'none' : 'box-none'}
        style={[
          styles.shutterRowContainer,
          {
            opacity: menuDrawerAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
            transform: [
              { translateY: menuDrawerAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 24] }) },
            ],
          },
        ]}
      >
        <Animated.View
          style={[styles.scanColWrap, { opacity: isRecording ? 0 : 1 }]}
          pointerEvents={isRecording ? 'none' : 'box-none'}
        >
          {/* Compact Scene-Aware AI Coach Pill (tap to cycle, long-press for Auto) */}
          {drawerMode === 'none' && (
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={cycleScenePreset}
              onLongPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                scenePresetRef.current = 'auto';
                setScenePreset('auto');
              }}
              style={styles.scenePillOuter}
            >
              <BlurView
                intensity={34}
                tint="dark"
                style={[
                  styles.scenePillInner,
                  scenePreset !== 'auto' && styles.scenePillActive,
                ]}
              >
                <Text
                  style={[
                    styles.scenePillText,
                    scenePreset !== 'auto' && { color: '#FFD60A' },
                  ]}
                  numberOfLines={1}
                >
                  {activeSceneCfg.label}
                </Text>
              </BlurView>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleFindFrame}
            disabled={isScanning || isRecording}
            style={styles.glassCircleOuter}
          >
            <BlurView
              intensity={35}
              tint="dark"
              style={[
                styles.glassCircleInner,
                hasSuggestion && { borderColor: 'rgba(255,214,10,0.65)', borderWidth: 1.2 },
              ]}
            >
              {isScanning ? (
                <ActivityIndicator color="#FFD60A" size="small" />
              ) : (
                <Ionicons
                  name="scan-outline"
                  size={21}
                  color={hasSuggestion ? '#FFD60A' : 'rgba(255,255,255,0.92)'}
                />
              )}
            </BlurView>
          </TouchableOpacity>
        </Animated.View>

        <TouchableOpacity
          activeOpacity={1}
          delayLongPress={420}
          onPressIn={() => {
            didLongPressShutterRef.current = false;
            Animated.spring(shutterScaleAnim, {
              toValue: 0.88,
              tension: 260,
              friction: 16,
              useNativeDriver: true,
            }).start();
          }}
          onPressOut={() => {
            Animated.spring(shutterScaleAnim, {
              toValue: 1,
              tension: 220,
              friction: 14,
              useNativeDriver: true,
            }).start();
          }}
          onLongPress={handleMainShutterLongPress}
          onPress={handleMainShutterPress}
          style={styles.shutterRing}
        >
          <Animated.View style={{ transform: [{ scale: shutterScaleAnim }] }}>
            <Animated.View
              style={{
                width: shutterCoreSize,
                height: shutterCoreSize,
                borderRadius: shutterCoreRadius,
                backgroundColor: shutterBgColor,
              }}
            />
          </Animated.View>
        </TouchableOpacity>

        <Animated.View
          pointerEvents={drawerMode === 'none' && !isRecording ? 'auto' : 'none'}
          style={{ opacity: isRecording ? 0 : controlsFadeAnim }}
        >
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              closeDial();
              setDrawerMode('menu');
            }}
            style={styles.glassCircleOuter}
          >
            <BlurView intensity={35} tint="dark" style={styles.glassCircleInner}>
              <SixDotsIcon />
            </BlurView>
          </TouchableOpacity>
        </Animated.View>
      </Animated.View>

      {/* Bottom Bar */}
      <Animated.View
        pointerEvents={drawerMode === 'none' && !isRecording ? 'box-none' : 'none'}
        style={[
          styles.bottomBar,
          {
            opacity: isRecording ? 0 : controlsFadeAnim,
            transform: [
              { translateY: controlsFadeAnim.interpolate({ inputRange: [0, 1], outputRange: [22, 0] }) },
            ],
          },
        ]}
      >
        <TouchableOpacity
          activeOpacity={0.8}
          disabled={!lastMedia}
          onPress={() => {
            if (!lastMedia) return;
            Haptics.selectionAsync();
            setReviewIndex(0);
            setReviewOpen(true);
          }}
          style={styles.thumbTouchWrap}
        >
          <Animated.View style={[styles.thumbCircle, { transform: [{ scale: thumbScaleAnim }] }]}>
            {lastMedia ? (
              <View style={styles.thumbMediaWrap}>
                {lastMedia.isVideo ? (
                  <View style={styles.thumbVideoFill}>
                    {lastMedia.thumbUri ? (
                      <Image source={{ uri: lastMedia.thumbUri }} style={styles.thumbImg} />
                    ) : null}
                    <View style={styles.thumbPlayBadge}>
                      <Ionicons name="play" size={14} color="#FFD60A" />
                    </View>
                  </View>
                ) : (
                  <Image source={{ uri: lastMedia.uri }} style={styles.thumbImg} />
                )}
              </View>
            ) : (
              <View style={styles.thumbEmpty} />
            )}
          </Animated.View>
        </TouchableOpacity>

        <View style={styles.modePillOuter} {...navPanResponder.panHandlers}>
          <BlurView intensity={40} tint="dark" style={styles.modePillGlass}>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.modeActiveBubbleSlide,
                {
                  transform: [
                    { translateX: pillCapsuleX },
                    { scale: capsuleScale },
                  ],
                },
              ]}
            />
            {NAV_MODES.map((m) => {
              const active = navHoverMode === m.key;
              return (
                <TouchableOpacity
                  key={m.key}
                  activeOpacity={0.8}
                  onPress={() => switchCaptureMode(m.key)}
                  style={styles.modeTabBtn}
                >
                  <Text style={active ? styles.modeTextActive : styles.modeText}>
                    {m.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </BlurView>
        </View>

        <TouchableOpacity
          activeOpacity={0.75}
          onPress={handleFlipCamera}
          style={styles.smallGlassCircleOuter}
        >
          <BlurView intensity={35} tint="dark" style={styles.smallGlassCircleInner}>
            <Animated.View style={{ transform: [{ rotate: flipSpin }] }}>
              <Ionicons name="sync-outline" size={21} color="rgba(255,255,255,0.92)" />
            </Animated.View>
          </BlurView>
        </TouchableOpacity>
      </Animated.View>

      {/* Frosted-Glass Menu Drawer */}
      <MenuDrawer
        visible={drawerMode === 'menu'}
        anim={menuDrawerAnim}
        captureMode={captureMode}
        aspectKey={aspectKey}
        resolutionKey={resolutionKey}
        videoRes={videoRes}
        videoFps={videoFps}
        flashMode={flashMode}
        timerSec={timerSec}
        evValue={evValue}
        gridType={gridType}
        levelEnabled={levelEnabled}
        lowLightBoost={lowLightBoost}
        hasGhost={hasAnyGhost}
        coachMode={coachMode}
        autoShoot={autoShoot}
        fullBleed={fullBleed}
        onToggleLevel={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          setLevelEnabled((v) => !v);
        }}
        onToggleLowLight={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          setLowLightBoost((v) => !v);
        }}
        onToggleCoachMode={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          setCoachMode((m) => (m === 'fast' ? 'pro' : 'fast'));
        }}
        onToggleAutoShoot={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          setAutoShoot((v) => !v);
        }}
        onToggleFullBleed={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          setFullBleed((v) => !v);
        }}
        onOpenSheet={openSubSheet}
      />

      {/* Unified Liquid Glass Sub-Sheet */}
      <Animated.View
        pointerEvents={isSubSheetOpen ? 'auto' : 'none'}
        style={[
          styles.sheetWrap,
          {
            opacity: subSheetAnim,
            transform: [{ translateY: subSheetTranslateY }, { scale: subSheetScale }],
          },
        ]}
      >
        <BlurView intensity={58} tint="dark" style={styles.sheetGlass}>
          <TouchableOpacity
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setDrawerMode('menu');
            }}
            style={styles.sheetBackBtn}
          >
            <Ionicons name="chevron-back" size={19} color="rgba(255,255,255,0.9)" />
          </TouchableOpacity>

          {lastSubSheet === 'presets' && (
            <>
              <Text style={styles.sheetTitle}>SAVED PRESETS</Text>
              <Text style={styles.sheetValue}>Tap to Load · Hold/Save to Update</Text>
              <View style={styles.presetListWrap}>
                {customPresets.map((preset) => (
                  <View key={preset.id} style={styles.presetRow}>
                    <TouchableOpacity
                      activeOpacity={0.78}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                        applySettingsBundle(preset.settings);
                        setDrawerMode('none');
                      }}
                      style={styles.presetApplyBtn}
                    >
                      <Text style={styles.presetNameText}>{preset.name}</Text>
                      <Text style={styles.presetMetaText}>
                        {preset.settings.aspectKey} · {preset.settings.resolutionKey}MP · {preset.settings.scenePreset.toUpperCase()}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => handleSaveIntoPreset(preset.id)}
                      style={styles.presetSaveChip}
                    >
                      <Text style={styles.presetSaveChipText}>SAVE</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              </View>

              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  applySettingsBundle(DEFAULT_PREFS);
                  setDrawerMode('none');
                }}
                style={styles.secondaryActionPill}
              >
                <Ionicons name="refresh-outline" size={14} color="#FFD60A" />
                <Text style={styles.secondaryActionText}>Reset to My Defaults</Text>
              </TouchableOpacity>
            </>
          )}

          {lastSubSheet === 'aspect' && (
            <>
              <Text style={styles.sheetTitle}>ASPECT</Text>
              <Text style={styles.sheetValue}>{aspectKey}</Text>
              <View style={styles.sheetOptionsRow}>
                {['4:3', '16:9', '1:1'].map((key) => (
                  <TouchableOpacity
                    key={key}
                    onPress={() => selectAspect(key)}
                    style={styles.sheetChoiceBtn}
                  >
                    <AspectBracketIcon label={key} active={aspectKey === key} size={36} />
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}

          {lastSubSheet === 'resolution' && (
            <>
              <Text style={styles.sheetTitle}>
                {captureMode === 'video' ? 'VIDEO QUALITY' : 'RESOLUTION'}
              </Text>
              <Text style={styles.sheetValue}>
                {captureMode === 'video'
                  ? `${videoResCfg.label} · ${videoFps} FPS`
                  : `HEIF ${resolutionKey} MP`}
              </Text>

              {captureMode === 'video' ? (
                <View style={styles.videoQualityStack}>
                  <View style={styles.pillOptionsRow}>
                    {VIDEO_RES_OPTIONS.map((opt) => {
                      const selected = videoRes === opt.key;
                      return (
                        <TouchableOpacity
                          key={opt.key}
                          onPress={() => {
                            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                            setVideoRes(opt.key);
                          }}
                          style={[styles.subPillBtn, selected && styles.subPillBtnActive]}
                        >
                          <Text style={[styles.subPillText, selected && styles.subPillTextActive]}>
                            {opt.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <View style={styles.pillOptionsRow}>
                    {VIDEO_FPS_OPTIONS.map((fps) => {
                      const selected = videoFps === fps;
                      return (
                        <TouchableOpacity
                          key={fps}
                          onPress={() => {
                            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                            setVideoFps(fps);
                          }}
                          style={[styles.subPillBtn, selected && styles.subPillBtnActive]}
                        >
                          <Text style={[styles.subPillText, selected && styles.subPillTextActive]}>
                            {fps} FPS
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              ) : (
                <View style={styles.pillOptionsRow}>
                  {RESOLUTION_OPTIONS.map((opt) => {
                    const selected = resolutionKey === opt.key;
                    return (
                      <TouchableOpacity
                        key={opt.key}
                        onPress={() => {
                          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                          setResolutionKey(opt.key);
                        }}
                        style={[styles.subPillBtn, selected && styles.subPillBtnActive]}
                      >
                        <Text style={[styles.subPillText, selected && styles.subPillTextActive]}>
                          {opt.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </>
          )}

          {lastSubSheet === 'flash' && (
            <>
              <Text style={styles.sheetTitle}>
                {captureMode === 'video' ? 'TORCH / FLASH' : 'FLASH'}
              </Text>
              <Text style={styles.sheetValue}>{flashMode.toUpperCase()}</Text>
              <View style={styles.pillOptionsRow}>
                {FLASH_OPTIONS.map((opt) => {
                  const selected = flashMode === opt.key;
                  return (
                    <TouchableOpacity
                      key={opt.key}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        setFlashMode(opt.key);
                      }}
                      style={[styles.subPillBtn, selected && styles.subPillBtnActive]}
                    >
                      <Text style={[styles.subPillText, selected && styles.subPillTextActive]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          )}

          {lastSubSheet === 'timer' && (
            <>
              <Text style={styles.sheetTitle}>TIMER</Text>
              <Text style={styles.sheetValue}>{timerSec === 0 ? 'OFF' : `${timerSec}s`}</Text>
              <View style={styles.pillOptionsRow}>
                {TIMER_OPTIONS.map((opt) => {
                  const selected = timerSec === opt.key;
                  return (
                    <TouchableOpacity
                      key={opt.label}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        setTimerSec(opt.key);
                      }}
                      style={[styles.subPillBtn, selected && styles.subPillBtnActive]}
                    >
                      <Text style={[styles.subPillText, selected && styles.subPillTextActive]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          )}

          {lastSubSheet === 'exposure' && (
            <>
              <Text style={styles.sheetTitle}>EXPOSURE</Text>
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  applyEvIndex(EV_DEFAULT_IDX);
                }}
              >
                <Text style={[styles.sheetValue, evActive && { color: '#FFD60A' }]}>
                  {formatEv(evValue)} EV
                </Text>
              </TouchableOpacity>
              <GlassTickSlider
                count={EV_STEPS.length}
                currentIndex={evIndex}
                defaultIndex={EV_DEFAULT_IDX}
                majorEvery={5}
                tickSpacing={10}
                onChangeIndex={applyEvIndex}
              />
            </>
          )}

          {lastSubSheet === 'compGrid' && (
            <>
              <Text style={styles.sheetTitle}>COMPOSITION GRID</Text>
              <Text style={styles.sheetValue}>
                {GRID_OPTIONS.find((g) => g.key === gridType)?.label || '3×3'}
              </Text>
              <View style={styles.pillOptionsRow}>
                {GRID_OPTIONS.map((opt) => {
                  const selected = gridType === opt.key;
                  return (
                    <TouchableOpacity
                      key={opt.key}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        setGridType(opt.key);
                      }}
                      style={[styles.subPillBtn, selected && styles.subPillBtnActive]}
                    >
                      <Text style={[styles.subPillText, selected && styles.subPillTextActive]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {gridType === 'spiral' && (
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setSpiralFlip((f) => (f + 1) % 4);
                  }}
                  style={styles.secondaryActionPill}
                >
                  <Ionicons name="swap-horizontal-outline" size={14} color="#FFD60A" />
                  <Text style={styles.secondaryActionText}>Flip Spiral Corner</Text>
                </TouchableOpacity>
              )}
            </>
          )}

          {lastSubSheet === 'ghost' && (
            <>
              <Text style={styles.sheetTitle}>GHOST OVERLAY & POSE PACKS</Text>
              <Text style={[styles.sheetValue, hasAnyGhost && { color: '#FFD60A' }]}>
                {ghostUri
                  ? `PHOTO · ${Math.round(ghostOpacity * 100)}%`
                  : ghostPack !== 'none'
                  ? `${ghostPack.toUpperCase()} · ${Math.round(ghostOpacity * 100)}%`
                  : 'NONE'}
              </Text>

              <View style={styles.pillOptionsRow}>
                {GHOST_PACKS.map((pack) => {
                  const selected = !ghostUri && ghostPack === pack.key;
                  return (
                    <TouchableOpacity
                      key={pack.key}
                      onPress={() => {
                        Haptics.selectionAsync();
                        setGhostUri(null);
                        setGhostPack(pack.key);
                      }}
                      style={[styles.subPillBtn, selected && styles.subPillBtnActive]}
                    >
                      <Text style={[styles.subPillText, selected && styles.subPillTextActive]}>
                        {pack.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}

                <TouchableOpacity
                  onPress={handlePickGhostImage}
                  style={[styles.subPillBtn, Boolean(ghostUri) && styles.subPillBtnActive]}
                >
                  <Text style={[styles.subPillText, Boolean(ghostUri) && styles.subPillTextActive]}>
                    {ghostUri ? 'CHANGE PHOTO' : 'PHOTO'}
                  </Text>
                </TouchableOpacity>
              </View>

              {hasAnyGhost && (
                <View style={{ width: '100%', marginTop: 14 }}>
                  <GlassTickSlider
                    count={GHOST_OPACITY_STEPS.length}
                    currentIndex={ghostOpacityIdx}
                    defaultIndex={GHOST_DEFAULT_IDX}
                    majorEvery={3}
                    tickSpacing={18}
                    onChangeIndex={setGhostOpacityIdx}
                  />
                </View>
              )}
            </>
          )}
        </BlurView>
      </Animated.View>

      {/* Interactive Swipeable Gallery + AI Shot Critique & Smart Auto-Crop */}
      <GalleryReviewModal
        visible={reviewOpen}
        items={recentMedia}
        activeIndex={reviewIndex}
        coachMode={coachMode}
        onSelectIndex={setReviewIndex}
        onClose={() => setReviewOpen(false)}
        onShare={handleShareMedia}
        onDelete={handleDeleteMedia}
        onSaveCroppedItem={handleSaveCroppedFromGallery}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  permContainer: { flex: 1, backgroundColor: '#000', justifyContent: 'center', alignItems: 'center', padding: 24 },
  permText: { color: 'rgba(255,255,255,0.9)', fontSize: 15, fontWeight: '400', marginBottom: 16, textAlign: 'center' },
  permBtn: { backgroundColor: '#FFD60A', paddingHorizontal: 20, paddingVertical: 11, borderRadius: 12 },
  permBtnText: { color: '#000', fontSize: 14, fontWeight: '500' },

  translucentMaskBar: { position: 'absolute', left: 0, right: 0, height: SCREEN_H, overflow: 'hidden' },
  translucentMaskTint: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(10, 10, 12, 0.34)' },

  gridFrame: { position: 'absolute', overflow: 'hidden', zIndex: 5 },
  gridLineV: { position: 'absolute', top: 0, bottom: 0, width: 0.75, backgroundColor: 'rgba(255, 255, 255, 0.46)' },
  gridLineH: { position: 'absolute', left: 0, right: 0, height: 0.75, backgroundColor: 'rgba(255, 255, 255, 0.46)' },

  levelAnchor: { position: 'absolute', left: 0, right: 0, height: 0, alignItems: 'center', justifyContent: 'center', zIndex: 6 },
  horizonRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  horizonSideTick: { width: 14, height: 1.1, borderRadius: 0.5 },
  horizonCenterBar: { width: 78, height: 1.3, borderRadius: 0.6 },
  flatCrosshairWrap: { position: 'absolute', width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  flatCrossH: { position: 'absolute', width: 28, height: 1.4, borderRadius: 0.7 },
  flatCrossV: { position: 'absolute', width: 1.4, height: 28, borderRadius: 0.7 },

  viewfinderTouchArea: { position: 'absolute', top: 100, bottom: 262, left: 0, right: 0, zIndex: 8 },

  focusReticleRoot: { position: 'absolute', width: 74, height: 74, justifyContent: 'center', alignItems: 'center', zIndex: 12 },
  focusSquare: { width: 74, height: 74, borderWidth: 1.3, borderColor: '#FFD60A' },
  focusTickTop: { position: 'absolute', top: 0, left: '50%', marginLeft: -0.65, width: 1.3, height: 6, backgroundColor: '#FFD60A' },
  focusTickBottom: { position: 'absolute', bottom: 0, left: '50%', marginLeft: -0.65, width: 1.3, height: 6, backgroundColor: '#FFD60A' },
  focusTickLeft: { position: 'absolute', left: 0, top: '50%', marginTop: -0.65, width: 6, height: 1.3, backgroundColor: '#FFD60A' },
  focusTickRight: { position: 'absolute', right: 0, top: '50%', marginTop: -0.65, width: 6, height: 1.3, backgroundColor: '#FFD60A' },
  sunSliderTrack: { position: 'absolute', width: 24, height: 120, overflow: 'hidden', justifyContent: 'center', alignItems: 'center' },
  sunLineSegment: { position: 'absolute', width: 1.1, height: 120, backgroundColor: '#FFD60A' },

  aeAfLockWrap: { position: 'absolute', top: 104, left: 0, right: 0, alignItems: 'center', zIndex: 22 },
  aeAfLockPill: { backgroundColor: '#FFD60A', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 5 },
  aeAfLockText: { color: '#000000', fontSize: 11, fontWeight: '600', letterSpacing: 0.7 },

  countdownOverlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center', zIndex: 28 },
  countdownNumber: { color: '#FFFFFF', fontSize: 108, fontWeight: '200', fontVariant: ['tabular-nums'], textShadowColor: 'rgba(0,0,0,0.45)', textShadowRadius: 16 },

  topBar: { position: 'absolute', top: 64, left: 0, right: 0, height: 32, alignItems: 'center', justifyContent: 'center', zIndex: 20 },
  recPill: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#FF3B30', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 14 },
  recDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#FFFFFF' },
  recTimeText: { color: '#FFFFFF', fontSize: 13, fontWeight: '500', fontVariant: ['tabular-nums'], letterSpacing: 0.6 },
  topLeftMpBtn: { position: 'absolute', left: 16, paddingVertical: 4, paddingHorizontal: 6 },
  topLeftVideoRow: { position: 'absolute', left: 14, flexDirection: 'row', alignItems: 'center' },
  topVideoChip: { paddingVertical: 4, paddingHorizontal: 5 },
  topVideoDot: { color: 'rgba(255,255,255,0.45)', fontSize: 12, fontWeight: '400' },
  topMpText: { color: 'rgba(255,255,255,0.85)', fontSize: 11.5, fontWeight: '500', fontVariant: ['tabular-nums'], letterSpacing: 0.4 },
  topIndicators: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  topIconHit: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 3, paddingVertical: 3 },
  topMiniA: { color: 'rgba(255,255,255,0.88)', fontSize: 8, fontWeight: '600', marginLeft: 1, marginTop: 6 },
  topMiniSec: { color: '#FFD60A', fontSize: 10, fontWeight: '500', fontVariant: ['tabular-nums'], marginLeft: 3 },
  topBadgeChip: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, borderWidth: 0.7, borderColor: 'rgba(255,214,10,0.65)', backgroundColor: 'rgba(20,20,22,0.5)' },
  topBadgeChipText: { color: '#FFD60A', fontSize: 9, fontWeight: '600', letterSpacing: 0.5 },
  evTopText: { color: 'rgba(255,255,255,0.9)', fontSize: 11.5, fontWeight: '400', fontVariant: ['tabular-nums'], lineHeight: 12 },
  evSubText: { color: 'rgba(255,255,255,0.68)', fontSize: 7.5, fontWeight: '400', letterSpacing: 0.7, lineHeight: 9 },
  clearGlassWrap: { position: 'absolute', right: 14, borderRadius: 14, overflow: 'hidden' },
  clearPill: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 9, paddingVertical: 4, backgroundColor: 'rgba(20, 20, 22, 0.35)', borderRadius: 14 },
  clearPillText: { color: 'rgba(255,255,255,0.9)', fontSize: 11, fontWeight: '400', letterSpacing: 0.2 },

  targetBox: { position: 'absolute', left: 0, top: 0, borderWidth: 1.8, borderRadius: 15, justifyContent: 'center', alignItems: 'center', zIndex: 10 },
  levelContainer: { width: '100%', alignItems: 'center', justifyContent: 'center' },
  levelLine: { width: '112%', height: 1.2, opacity: 0.9 },
  levelCrosshair: { position: 'absolute', width: 1.5, height: 12, opacity: 0.9 },
  subjectPill: { position: 'absolute', bottom: -36, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 16, overflow: 'hidden', backgroundColor: 'rgba(20, 20, 22, 0.35)', maxWidth: 240 },
  subjectText: { color: 'rgba(255,255,255,0.92)', fontSize: 12, fontWeight: '400', letterSpacing: 0.1 },
  divider: { color: 'rgba(255,255,255,0.32)', marginHorizontal: 7 },
  arrowText: { fontSize: 13.5, fontWeight: '500' },

  tipFloatingWrap: { position: 'absolute', bottom: 0, alignSelf: 'center', alignItems: 'center', gap: 6, zIndex: 24 },
  jumpZoomWrap: { borderRadius: 16, overflow: 'hidden', borderWidth: 0.8, borderColor: 'rgba(255,214,10,0.65)' },
  jumpZoomPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: 'rgba(24, 24, 26, 0.55)' },
  jumpZoomText: { color: '#FFD60A', fontSize: 11.5, fontWeight: '500', letterSpacing: 0.2 },
  tipPillOuter: { borderRadius: 16, overflow: 'hidden' },
  tipPill: { paddingHorizontal: 13, paddingVertical: 5, borderRadius: 16, backgroundColor: 'rgba(20, 20, 22, 0.32)' },
  tipPillText: { color: 'rgba(255,255,255,0.9)', fontSize: 12, fontWeight: '400', letterSpacing: 0.15 },

  arcOverlay: { position: 'absolute', bottom: 72 - DIAL_RADIUS, left: (SCREEN_W - DIAL_RADIUS * 2) / 2, width: DIAL_RADIUS * 2, height: DIAL_RADIUS * 2, borderRadius: DIAL_RADIUS, overflow: 'hidden', zIndex: 16 },
  arcGlassCircle: { flex: 1, alignItems: 'center', borderRadius: DIAL_RADIUS, backgroundColor: 'rgba(24, 24, 26, 0.28)', borderWidth: 0.6, borderColor: 'rgba(255,255,255,0.12)' },
  arcNeedleTriangle: { position: 'absolute', top: 5, width: 0, height: 0, borderLeftWidth: 3.5, borderRightWidth: 3.5, borderTopWidth: 7.5, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: '#FFD60A', zIndex: 20 },
  arcCenterReadout: { position: 'absolute', top: 38, alignItems: 'center', zIndex: 20 },
  arcReadoutZoom: { color: '#FFD60A', fontSize: 16, fontWeight: '400', fontVariant: ['tabular-nums'], letterSpacing: -0.2 },
  arcReadoutMm: { color: 'rgba(255,255,255,0.6)', fontSize: 9.5, fontWeight: '400', fontVariant: ['tabular-nums'], letterSpacing: 0.7, marginTop: 1 },
  arcWheelSpinner: { position: 'absolute', width: DIAL_RADIUS * 2, height: DIAL_RADIUS * 2 },
  arcTickArm: { position: 'absolute', top: 0, left: DIAL_RADIUS - 26, width: 52, height: DIAL_RADIUS * 2, alignItems: 'center' },
  arcTickBar: { marginTop: 15, width: 0.9, height: 10, backgroundColor: 'rgba(255,255,255,0.38)' },
  arcTickBarMajor: { marginTop: 13, width: 1.4, height: 15, backgroundColor: 'rgba(255,255,255,0.92)' },
  arcTickLabel: { color: 'rgba(255,255,255,0.88)', fontSize: 13.5, fontWeight: '300', fontVariant: ['tabular-nums'], marginTop: 9 },
  arcTickMm: { color: 'rgba(255,255,255,0.48)', fontSize: 9, fontWeight: '400', fontVariant: ['tabular-nums'], letterSpacing: 0.5, marginTop: 1 },

  zoomRowWrap: { position: 'absolute', bottom: 0, left: 0, right: 0, alignItems: 'center', zIndex: 25 },
  zoomButtonsRow: { flexDirection: 'row', alignItems: 'center', gap: 10, position: 'relative' },
  zoomSlidingBubbleWrap: { position: 'absolute', left: 1, top: 1, width: 36, height: 36, borderRadius: 18, overflow: 'hidden' },
  zoomActiveBubble: { flex: 1, backgroundColor: 'rgba(28, 28, 30, 0.52)' },
  zoomTapZone: { width: 38, height: 38, justifyContent: 'center', alignItems: 'center' },
  zoomActiveText: { color: '#FFD60A', fontSize: 12.5, fontWeight: '500', fontVariant: ['tabular-nums'], letterSpacing: -0.2 },
  zoomInactiveText: { color: 'rgba(255,255,255,0.92)', fontSize: 12.5, fontWeight: '400', fontVariant: ['tabular-nums'], textShadowColor: 'rgba(0,0,0,0.45)', textShadowRadius: 3 },

  shutterRowContainer: { position: 'absolute', bottom: 110, left: 32, right: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', zIndex: 35 },
  scanColWrap: { alignItems: 'center', justifyContent: 'center' },
  scenePillOuter: { position: 'absolute', top: -26, borderRadius: 10, overflow: 'hidden' },
  scenePillInner: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: 'rgba(24,24,28,0.52)', borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.16)' },
  scenePillActive: { borderColor: 'rgba(255,214,10,0.7)', backgroundColor: 'rgba(255,214,10,0.14)' },
  scenePillText: { color: 'rgba(255,255,255,0.85)', fontSize: 8.5, fontWeight: '600', letterSpacing: 0.6 },

  glassCircleOuter: { width: 52, height: 52, borderRadius: 26, overflow: 'hidden' },
  glassCircleInner: { flex: 1, borderRadius: 26, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(32, 32, 34, 0.48)', borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.12)' },
  sixDotsWrap: { gap: 3.5, alignItems: 'center', justifyContent: 'center' },
  sixDotsRow: { flexDirection: 'row', gap: 3.5 },
  sixDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.92)' },
  shutterRing: { width: 74, height: 74, borderRadius: 37, borderWidth: 2.8, borderColor: 'rgba(255,255,255,0.92)', backgroundColor: 'rgba(0,0,0,0.12)', justifyContent: 'center', alignItems: 'center' },

  bottomBar: { position: 'absolute', bottom: 34, left: 20, right: 20, height: 48, alignItems: 'center', justifyContent: 'center', zIndex: 25 },
  thumbTouchWrap: { position: 'absolute', left: 0 },
  thumbCircle: { width: 46, height: 46, borderRadius: 23, overflow: 'hidden', borderWidth: 0.6, borderColor: 'rgba(255,255,255,0.16)', backgroundColor: 'rgba(24,24,26,0.58)' },
  thumbMediaWrap: { flex: 1 },
  thumbImg: { width: '100%', height: '100%' },
  thumbVideoFill: { flex: 1, backgroundColor: 'rgba(28,28,30,0.9)', justifyContent: 'center', alignItems: 'center' },
  thumbPlayBadge: { position: 'absolute', width: 22, height: 22, borderRadius: 11, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', alignItems: 'center', paddingLeft: 1.5 },
  thumbEmpty: { flex: 1 },

  modePillOuter: { borderRadius: 24, overflow: 'hidden' },
  modePillGlass: { width: NAV_ITEM_W * 2 + 8, height: 44, paddingHorizontal: 4, flexDirection: 'row', alignItems: 'center', borderRadius: 24, backgroundColor: 'rgba(38, 38, 42, 0.36)', borderWidth: 0.65, borderColor: 'rgba(255,255,255,0.18)' },
  modeActiveBubbleSlide: { position: 'absolute', left: 4, top: 3, width: NAV_ITEM_W, height: 36, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.15)', borderWidth: 0.65, borderColor: 'rgba(255,255,255,0.32)' },
  modeTabBtn: { width: NAV_ITEM_W, height: 36, justifyContent: 'center', alignItems: 'center' },
  modeText: { color: 'rgba(255,255,255,0.78)', fontSize: 12, fontWeight: '400', letterSpacing: 0.9 },
  modeTextActive: { color: '#FFD60A', fontSize: 12, fontWeight: '500', letterSpacing: 0.9 },

  smallGlassCircleOuter: { position: 'absolute', right: 0, width: 46, height: 46, borderRadius: 23, overflow: 'hidden' },
  smallGlassCircleInner: { flex: 1, borderRadius: 23, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(32, 32, 34, 0.48)', borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.12)' },

  drawerWrap: { position: 'absolute', bottom: 24, left: 12, right: 12, borderRadius: 36, overflow: 'hidden', zIndex: 40 },
  gridDrawerGlass: { paddingTop: 12, paddingBottom: 18, paddingHorizontal: 18, borderRadius: 36, backgroundColor: 'rgba(24, 24, 26, 0.42)', borderWidth: 0.6, borderColor: 'rgba(255,255,255,0.16)' },
  drawerHandle: { width: 34, height: 3.5, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.38)', alignSelf: 'center', marginBottom: 14 },
  aiStripRow: { flexDirection: 'row', justifyContent: 'center', gap: 7, marginBottom: 16, flexWrap: 'wrap' },
  aiStripChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 16, backgroundColor: 'rgba(18, 18, 20, 0.48)', borderWidth: 0.6, borderColor: 'rgba(255,255,255,0.14)' },
  aiStripChipActive: { backgroundColor: 'rgba(255, 214, 10, 0.14)', borderColor: 'rgba(255, 214, 10, 0.55)' },
  aiStripText: { color: 'rgba(255,255,255,0.86)', fontSize: 9.5, fontWeight: '500', letterSpacing: 0.45 },
  aiStripTextActive: { color: '#FFD60A' },

  gridRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 16 },
  gridItem: { width: '31%', alignItems: 'center' },
  menuIconCircle: { width: 58, height: 58, borderRadius: 29, backgroundColor: 'rgba(18, 18, 20, 0.44)', justifyContent: 'center', alignItems: 'center', marginBottom: 6 },
  menuIconCircleActive: { backgroundColor: 'rgba(255, 214, 10, 0.16)', borderWidth: 0.8, borderColor: 'rgba(255, 214, 10, 0.6)' },
  miniBadgeA: { position: 'absolute', bottom: 11, right: 13, color: '#FFD60A', fontSize: 9, fontWeight: '600' },
  menuLabel: { color: 'rgba(255,255,255,0.82)', fontSize: 9.5, fontWeight: '400', letterSpacing: 0.75, textAlign: 'center' },
  menuLabelActive: { color: '#FFD60A', fontWeight: '500' },
  plusMinusIcon: { color: 'rgba(255,255,255,0.92)', fontSize: 24, fontWeight: '300' },
  heifTop: { color: 'rgba(255,255,255,0.92)', fontSize: 11, fontWeight: '500', letterSpacing: 0.5 },
  heifSub: { color: 'rgba(255,255,255,0.8)', fontSize: 10.5, fontWeight: '400', fontVariant: ['tabular-nums'] },

  sheetWrap: { position: 'absolute', bottom: 18, left: 12, right: 12, borderRadius: 34, overflow: 'hidden', zIndex: 40 },
  sheetGlass: { paddingTop: 18, paddingBottom: 24, paddingHorizontal: 20, alignItems: 'center', borderRadius: 34, backgroundColor: 'rgba(24, 24, 26, 0.48)', borderWidth: 0.6, borderColor: 'rgba(255,255,255,0.16)' },
  sheetBackBtn: { position: 'absolute', top: 18, left: 18, width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(42, 42, 46, 0.72)', justifyContent: 'center', alignItems: 'center', zIndex: 10 },
  sheetTitle: { color: 'rgba(255,255,255,0.68)', fontSize: 10.5, fontWeight: '500', letterSpacing: 1.2 },
  sheetValue: { color: '#FFFFFF', fontSize: 15, fontWeight: '400', fontVariant: ['tabular-nums'], letterSpacing: -0.1, marginTop: 5, marginBottom: 14 },
  sheetOptionsRow: { width: '100%', flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center' },
  sheetChoiceBtn: { paddingHorizontal: 14, paddingVertical: 8 },
  videoQualityStack: { width: '100%', alignItems: 'center', gap: 12 },
  pillOptionsRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  subPillBtn: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.07)', borderWidth: 0.6, borderColor: 'rgba(255,255,255,0.14)' },
  subPillBtnActive: { backgroundColor: 'rgba(255,214,10,0.14)', borderColor: 'rgba(255,214,10,0.75)' },
  subPillText: { color: 'rgba(255,255,255,0.88)', fontSize: 11.5, fontWeight: '400', fontVariant: ['tabular-nums'], letterSpacing: 0.5 },
  subPillTextActive: { color: '#FFD60A', fontWeight: '500' },

  presetListWrap: { width: '100%', gap: 8 },
  presetRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  presetApplyBtn: { flex: 1, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 0.6, borderColor: 'rgba(255,255,255,0.14)' },
  presetNameText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '500' },
  presetMetaText: { color: 'rgba(255,255,255,0.58)', fontSize: 10, marginTop: 2, letterSpacing: 0.4 },
  presetSaveChip: { paddingHorizontal: 12, paddingVertical: 12, borderRadius: 14, backgroundColor: 'rgba(255,214,10,0.14)', borderWidth: 0.6, borderColor: 'rgba(255,214,10,0.65)' },
  presetSaveChipText: { color: '#FFD60A', fontSize: 10.5, fontWeight: '600', letterSpacing: 0.6 },

  secondaryActionPill: { marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.07)', borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.14)' },
  secondaryActionText: { color: 'rgba(255,255,255,0.88)', fontSize: 11.5, fontWeight: '400', letterSpacing: 0.3 },

  tickSliderContainer: { width: '100%', height: 44, justifyContent: 'center', alignItems: 'center' },
  tickSliderNeedle: { position: 'absolute', top: 2, width: 2, height: 28, borderRadius: 1, backgroundColor: '#FFD60A', zIndex: 10 },
  tickSliderViewport: { width: '100%', height: 36, overflow: 'hidden', justifyContent: 'center' },
  tickSliderTrack: { position: 'absolute', left: '50%', flexDirection: 'row', alignItems: 'center' },
  tickSliderSlot: { alignItems: 'center', justifyContent: 'center', height: 34 },
  tickSliderBar: { width: 1.1, height: 12, backgroundColor: 'rgba(255,255,255,0.42)', borderRadius: 0.5 },
  tickSliderBarMajor: { width: 1.5, height: 20, backgroundColor: 'rgba(255,255,255,0.88)' },
  tickSliderBarActive: { backgroundColor: '#FFD60A' },
  tickSliderDefaultDot: { position: 'absolute', bottom: 0, width: 3.5, height: 3.5, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.75)' },
});