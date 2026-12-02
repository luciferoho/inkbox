<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  CELL_BG_PRESETS,
  TEXT_COLOR_PRESETS,
  beginCustomColorPick,
  endCustomColorPick,
  normalizeColorKey,
  recentColorsOf,
  recordRecentColor,
  swatchTitle,
  toHexInputValue,
  type ColorKind
} from '@/editor/color-palette'

/**
 * 轻量颜色选择面板（文字颜色 / 单元格填充颜色共用）：
 * - 顶部「恢复默认 / 清除填充」按钮
 * - 精选色板网格（文字 10 色 / 填充 20 色）
 * - 最近使用的自定义颜色（有记录才显示）
 * - 底部「自定义颜色…」走原生取色器（@mousedown.stop 放行原生对话框，
 *   调起前发 custom-open 供宿主保存选区，防止失焦丢目标）
 */
const props = defineProps<{
  kind: ColorKind
  activeColor?: string | null
}>()

const emit = defineEmits<{
  (e: 'select', color: string | null): void
  (e: 'custom-open'): void
}>()

const colorInput = ref<HTMLInputElement | null>(null)

const presets = computed(() => (props.kind === 'text' ? TEXT_COLOR_PRESETS : CELL_BG_PRESETS))
const recent = computed(() => recentColorsOf(props.kind))
const activeKey = computed(() => normalizeColorKey(props.activeColor))
const pickerValue = computed(() =>
  toHexInputValue(props.activeColor, props.kind === 'text' ? '#e5484d' : '#fef3c7')
)

function pick(color: string | null): void {
  if (color) recordRecentColor(props.kind, color)
  emit('select', color)
}

function isSelected(color: string): boolean {
  return !!activeKey.value && normalizeColorKey(color) === activeKey.value
}

function onOpenCustom(): void {
  emit('custom-open')
  beginCustomColorPick()
  colorInput.value?.click()
}

function onCustomChange(e: Event): void {
  endCustomColorPick()
  const val = (e.target as HTMLInputElement | null)?.value
  if (!val) return
  pick(val)
}

function onCustomCancel(): void {
  endCustomColorPick()
}
</script>

<template>
  <div class="color-panel" @mousedown.prevent @contextmenu.prevent>
    <button
      type="button"
      class="cp-reset"
      :class="{ active: !activeKey }"
      @click="pick(null)"
    >
      <span class="cp-reset-swatch" aria-hidden="true" />
      <span>{{ kind === 'text' ? $t('color.clearText') : $t('color.clearCellBg') }}</span>
    </button>

    <div class="cp-grid">
      <button
        v-for="item in presets"
        :key="item.color"
        type="button"
        class="cp-swatch"
        :class="{ active: isSelected(item.color), 'is-fill': kind === 'cellBg' }"
        :style="{ '--sw': item.color }"
        :title="swatchTitle(item)"
        :data-color="item.color"
        @click="pick(item.color)"
      />
    </div>

    <template v-if="recent.length > 0">
      <div class="cp-label">{{ $t('color.recent') }}</div>
      <div class="cp-recent">
        <button
          v-for="c in recent"
          :key="c"
          type="button"
          class="cp-swatch"
          :class="{ active: isSelected(c), 'is-fill': kind === 'cellBg' }"
          :style="{ '--sw': c }"
          :title="c"
          :data-color="c"
          @click="pick(c)"
        />
      </div>
    </template>

    <div class="cp-sep" />
    <div class="cp-custom-row" @mousedown.stop>
      <button type="button" class="cp-custom-btn" @click="onOpenCustom">
        <span class="cp-wheel" aria-hidden="true" />
        <span>{{ $t('color.custom') }}</span>
      </button>
      <input
        ref="colorInput"
        class="cp-native-input"
        type="color"
        :value="pickerValue"
        :aria-label="$t('color.custom')"
        @change="onCustomChange"
        @cancel="onCustomCancel"
      />
    </div>
  </div>
</template>

<style scoped>
.color-panel {
  width: 244px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  user-select: none;
}

.cp-reset {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  color: var(--text-2);
  font-size: 12.5px;
  text-align: left;
  transition: background 0.12s, color 0.12s;
}

.cp-reset:hover,
.cp-reset.active {
  background: var(--surface-2);
  color: var(--text);
}

.cp-reset-swatch {
  position: relative;
  width: 15px;
  height: 15px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--surface);
  flex-shrink: 0;
  overflow: hidden;
}

.cp-reset-swatch::after {
  content: '';
  position: absolute;
  left: -2px;
  top: 50%;
  width: 20px;
  height: 1.5px;
  background: var(--danger);
  transform: translateY(-50%) rotate(-45deg);
}

.cp-grid {
  display: grid;
  grid-template-columns: repeat(10, 1fr);
  gap: 4px;
  padding: 2px;
}

.cp-recent {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  gap: 5px;
  padding: 0 2px;
}

.cp-swatch {
  position: relative;
  width: 100%;
  aspect-ratio: 1;
  border-radius: 5px;
  background: var(--sw);
  border: 1px solid rgba(128, 128, 128, 0.28);
  cursor: pointer;
  transition: transform 0.1s, box-shadow 0.1s;
}

.cp-swatch.is-fill {
  border-color: rgba(128, 128, 128, 0.24);
}

.cp-swatch:hover {
  transform: scale(1.16);
  z-index: 1;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.22);
}

.cp-swatch.active {
  box-shadow: 0 0 0 2px var(--bg), 0 0 0 3.5px var(--accent);
  z-index: 1;
}

.cp-label {
  font-size: 11px;
  color: var(--text-2);
  padding: 2px 4px 0;
}

.cp-sep {
  height: 1px;
  margin: 2px 2px 0;
  background: var(--border);
}

.cp-custom-row {
  position: relative;
  display: flex;
  align-items: center;
}

.cp-custom-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  color: var(--text-2);
  font-size: 12.5px;
  text-align: left;
  transition: background 0.12s, color 0.12s;
}

.cp-custom-btn:hover {
  background: var(--surface-2);
  color: var(--text);
}

.cp-wheel {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 1px solid rgba(0, 0, 0, 0.16);
  background: conic-gradient(
    #dc3545,
    #f59f00,
    #40c057,
    #15aabf,
    #228be6,
    #7950f2,
    #e64980,
    #dc3545
  );
}

.cp-native-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}
</style>
