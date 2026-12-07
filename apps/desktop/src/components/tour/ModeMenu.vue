<script setup>
/**
 * 顶部右侧模式菜单（对齐 jimumeta 的"眼睛"入口）
 * 点击眼睛展开三个视角选项，当前模式高亮
 */
import { computed, ref } from 'vue'

const props = defineProps({
  mode: { type: String, default: 'explore' },
  hasModel: { type: Boolean, default: true }, // 真实数据暂无 glb 沙盘时为 false
  hasPlan: { type: Boolean, default: false }, // 数据带 floorplan.png 户型底图时为 true
})

const emit = defineEmits(['change'])

const open = ref(false)

// 视角选项：沙盘仅 glb 模型存在时显示；户型在 glb 模型或户型底图任一存在时显示
const modes = computed(() => {
  const all = [
    { id: 'explore', name: '漫游视角', desc: '第一人称环视' },
    { id: 'dollhouse', name: '沙盘视角', desc: '俯瞰整个户型' },
    { id: 'floorplan', name: '户型视角', desc: '正射户型图' },
  ]
  if (props.hasModel) return all
  return props.hasPlan ? all.filter((m) => m.id !== 'dollhouse') : all.filter((m) => m.id === 'explore')
})

function pick(id) {
  open.value = false
  emit('change', id)
}
</script>

<template>
  <div class="mode-menu">
    <!-- 展开项 -->
    <transition name="menu">
      <div v-if="open" class="menu-panel">
        <button
          v-for="m in modes"
          :key="m.id"
          class="menu-item"
          :class="{ active: m.id === mode }"
          @click="pick(m.id)"
        >
          <span class="menu-icon">
            <!-- 漫游：眼睛 -->
            <svg v-if="m.id === 'explore'" viewBox="0 0 24 24" fill="none">
              <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" stroke="currentColor" stroke-width="1.8" />
              <circle cx="12" cy="12" r="2.6" stroke="currentColor" stroke-width="1.8" />
            </svg>
            <!-- 沙盘：立方体 -->
            <svg v-else-if="m.id === 'dollhouse'" viewBox="0 0 24 24" fill="none">
              <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
              <path d="M4 7.5 12 12l8-4.5M12 12v9" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
            </svg>
            <!-- 户型：网格平面 -->
            <svg v-else viewBox="0 0 24 24" fill="none">
              <rect x="4" y="4" width="16" height="16" rx="1.5" stroke="currentColor" stroke-width="1.8" />
              <path d="M4 12h8M12 4v8m0 0h8" stroke="currentColor" stroke-width="1.8" />
            </svg>
          </span>
          <span class="menu-text">
            <b>{{ m.name }}</b>
            <i>{{ m.desc }}</i>
          </span>
          <span v-if="m.id === mode" class="check">✓</span>
        </button>
      </div>
    </transition>

    <!-- 主按钮：眼睛 -->
    <button class="eye-btn" title="切换视角" @click="open = !open">
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" stroke="currentColor" stroke-width="1.8" />
        <circle cx="12" cy="12" r="2.6" stroke="currentColor" stroke-width="1.8" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.mode-menu {
  position: absolute;
  top: 14px;
  right: 16px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  z-index: 20;
}

.eye-btn {
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: rgba(255, 255, 255, 0.85);
  background: rgba(13, 17, 27, 0.72);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
  transition: all 0.2s ease;
}

.eye-btn svg {
  width: 22px;
  height: 22px;
}

.eye-btn:hover,
.eye-btn.open {
  color: #fff;
  background: rgba(40, 52, 80, 0.85);
}

.menu-panel {
  padding: 6px;
  border-radius: 14px;
  background: rgba(13, 17, 27, 0.85);
  backdrop-filter: blur(14px);
  border: 1px solid rgba(255, 255, 255, 0.1);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 168px;
  padding: 8px 10px;
  border-radius: 10px;
  color: rgba(255, 255, 255, 0.78);
  text-align: left;
  transition: background 0.15s ease;
}

.menu-item:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.menu-item.active {
  background: rgba(126, 232, 250, 0.14);
  color: #fff;
}

.menu-icon {
  width: 20px;
  height: 20px;
  flex: none;
}

.menu-icon svg {
  width: 100%;
  height: 100%;
}

.menu-text {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.menu-text b {
  font-size: 13px;
  font-weight: 600;
}

.menu-text i {
  font-style: normal;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.45);
}

.check {
  margin-left: auto;
  color: #80ff72;
  font-size: 13px;
}

/* 展开动画：自上而下浮现 */
.menu-enter-active,
.menu-leave-active {
  transition: all 0.18s ease;
}

.menu-enter-from,
.menu-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
</style>
