<script setup>
/**
 * 底部控制栏：场景切换按钮（等同热点功能的另一入口）+ 视角重置
 */
defineProps({
  scenes: { type: Array, required: true },
  currentId: { type: String, default: null },
})

const emit = defineEmits(['switch', 'reset'])
</script>

<template>
  <div class="control-bar">
    <div class="scene-buttons">
      <button
        v-for="scene in scenes"
        :key="scene.id"
        class="scene-btn"
        :class="{ active: scene.id === currentId }"
        @click="emit('switch', scene.id)"
      >
        {{ scene.name }}
      </button>
    </div>
    <button class="reset-btn" title="重置视角" @click="emit('reset')">
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M4 10a8 8 0 1 1 2 6.9M4 10V4m0 6h6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.control-bar {
  position: absolute;
  left: 50%;
  bottom: 22px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  border-radius: 999px;
  background: rgba(13, 17, 27, 0.72);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.08);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
}

.scene-buttons {
  display: flex;
  gap: 4px;
}

.scene-btn {
  padding: 8px 16px;
  border-radius: 999px;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.72);
  background: transparent;
  transition: all 0.2s ease;
}

.scene-btn:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.1);
}

.scene-btn.active {
  color: #0b0e14;
  background: linear-gradient(135deg, #7ee8fa, #80ff72);
  font-weight: 600;
}

.reset-btn {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: rgba(255, 255, 255, 0.72);
  background: rgba(255, 255, 255, 0.08);
  transition: all 0.2s ease;
}

.reset-btn svg {
  width: 17px;
  height: 17px;
}

.reset-btn:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.16);
}
</style>
