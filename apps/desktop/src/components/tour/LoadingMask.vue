<script setup>
/**
 * 加载遮罩：首屏加载与场景切换加载共用
 */
defineProps({
  visible: { type: Boolean, default: false },
  text: { type: String, default: '加载中…' },
})
</script>

<template>
  <Transition name="fade">
    <div v-if="visible" class="loading-mask">
      <div class="spinner" />
      <p class="text">{{ text }}</p>
    </div>
  </Transition>
</template>

<style scoped>
.loading-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  background: rgba(11, 14, 20, 0.82);
  backdrop-filter: blur(6px);
  z-index: 10;
}

.spinner {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 3px solid rgba(255, 255, 255, 0.15);
  border-top-color: #7ee8fa;
  animation: spin 0.8s linear infinite;
}

.text {
  font-size: 14px;
  color: rgba(255, 255, 255, 0.75);
  letter-spacing: 1px;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.35s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
