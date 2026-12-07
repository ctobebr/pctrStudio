<script setup>
/**
 * 户型俯视标注层：把引擎投影出的站点渲染为可点击的圆点
 * 对齐 jimumeta FloorPlan：蓝色视锥指示朝向 + 当前站点红圈
 */
defineProps({
  sites: { type: Array, required: true },
  visible: { type: Boolean, default: false },
})

const emit = defineEmits(['enter'])
</script>

<template>
  <div v-show="visible" class="plan-layer">
    <button
      v-for="site in sites"
      :key="site.id"
      class="site"
      :class="{ current: site.isCurrent }"
      :style="{ left: site.x + 'px', top: site.y + 'px' }"
      :title="'前往' + site.name"
      @click="emit('enter', site.id)"
    >
      <!-- 蓝色视锥：扇形指向站点朝向 -->
      <svg class="cone" viewBox="-60 -60 120 120" :style="{ transform: 'rotate(' + site.angleDeg + 'deg)' }">
        <path d="M0 0 L -32 -50 A 59 59 0 0 1 32 -50 Z" fill="rgba(64, 150, 255, 0.4)" stroke="rgba(120, 190, 255, 0.8)" stroke-width="1.5" />
      </svg>
      <span class="dot" />
      <span v-if="site.isCurrent" class="current-ring" />
      <span class="label">{{ site.name }}</span>
    </button>
  </div>
</template>

<style scoped>
.plan-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.site {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  background: none;
  pointer-events: auto;
  transition: scale 0.15s ease;
}

.site:hover {
  scale: 1.25;
}

/* 视锥（绝对定位在圆点中心，随朝向旋转） */
.cone {
  position: absolute;
  width: 120px;
  height: 120px;
  pointer-events: none;
}

/* 站点圆点 */
.dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.92);
  border: 2px solid rgba(30, 80, 160, 0.9);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.4);
}

/* 当前站点红圈 */
.current-ring {
  position: absolute;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 2.5px solid #ff4d4f;
  animation: ring-pulse 1.6s ease-out infinite;
}

.label {
  position: absolute;
  top: 20px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(10, 14, 24, 0.6);
  font-size: 12px;
  color: #fff;
  white-space: nowrap;
}

@keyframes ring-pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(255, 77, 79, 0.5);
  }
  100% {
    box-shadow: 0 0 0 12px rgba(255, 77, 79, 0);
  }
}
</style>
