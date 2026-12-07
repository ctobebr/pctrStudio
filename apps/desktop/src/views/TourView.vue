<script setup>
/**
 * 全景漫游沉浸式页面（独立路由，占满整个窗口内容区）
 * 数据现阶段为内置演示包（resources/tour-demo，临时调试数据，真实 tour 数据接入后删除）；
 * 交互：拖拽环视 + 滚轮变焦 + 地面锚点飞行；悬浮控件层静止 3s 自动隐藏。
 * 全屏分级：F11/按钮进入系统全屏；ESC 先退系统全屏，再退漫游页回工作台。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import PanoramaViewer from '../tour/PanoramaViewer.js'
import { buildDemoTour } from '../tour/demoTourData.js'
import { buildTourFromManifest } from '../tour/tourManifest.js'
import LoadingMask from '../components/tour/LoadingMask.vue'
import ModeMenu from '../components/tour/ModeMenu.vue'
import FloorPlanOverlay from '../components/tour/FloorPlanOverlay.vue'
import ControlBar from '../components/tour/ControlBar.vue'
import api, { errText } from '../api/ipc'

const props = defineProps({
  id: { type: String, required: true }, // 项目 id，仅用于返回工作台落位
})

const router = useRouter()
const route = useRoute()

const containerRef = ref(null)
let viewer = null

const loading = ref({ visible: true, text: '正在加载漫游数据…' })
const fadeOpacity = ref(0)
const currentId = ref(null)
const mode = ref('explore')
const zoomHud = ref('')
const planSites = ref([])
const tourScenes = ref([])
const tourBannerOrder = ref([])  // 数据自带站点条顺序（空 = 按 scenes 原序）
const hasModel = ref(false)      // 数据是否带 glb 沙盘（决定模式菜单是否显示沙盘）
const hasPlan = ref(false)       // 数据是否带户型俯视图（无沙盘时户型视角以 floorplan.png 为底图）
const isDemoData = ref(true)     // 当前渲染的是演示包还是真实数据包（仅标题提示用）

// 底部站点条顺序：优先数据自带顺序（demo 为俯视顺时针 BANNER_ORDER；真实数据按 tour.json 场景序）
const bannerScenes = computed(() =>
  tourBannerOrder.value.length
    ? tourBannerOrder.value.map((id) => tourScenes.value.find((s) => s.id === id)).filter(Boolean)
    : tourScenes.value
)

// 系统全屏状态（主进程 enter/leave-full-screen 事件同步，避免本地状态漂移）
const isFullscreen = ref(false)
let offFullscreenChange = null

// 沉浸式自动隐藏：鼠标静止 3s 淡出控件层，移动即恢复
const uiVisible = ref(true)
let uiHideTimer = 0
function scheduleUiHide() {
  uiVisible.value = true
  clearTimeout(uiHideTimer)
  uiHideTimer = setTimeout(() => {
    uiVisible.value = false
  }, 3000)
}

const currentSceneName = computed(
  () => tourScenes.value.find((s) => s.id === currentId.value)?.name ?? '—'
)

function showZoomHud(text) {
  zoomHud.value = text
  clearTimeout(showZoomHud._t)
  showZoomHud._t = setTimeout(() => {
    zoomHud.value = ''
  }, 1200)
}

function goBack() {
  router.push({ name: 'workbench', params: { id: props.id } })
}

async function toggleFullscreen() {
  try {
    isFullscreen.value = await api.setFullscreen(!isFullscreen.value)
  } catch (e) {
    // 全屏失败不阻断漫游
  }
}

async function onKeydown(e) {
  if (e.key === 'F11') {
    e.preventDefault()
    await toggleFullscreen()
    return
  }
  if (e.key === 'Escape') {
    // 分级退出：系统全屏 -> 漫游页
    if (isFullscreen.value) {
      await toggleFullscreen()
    } else {
      goBack()
    }
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('mousemove', scheduleUiHide)
  scheduleUiHide()

  offFullscreenChange = api.onFullscreenChange?.((flag) => {
    isFullscreen.value = Boolean(flag)
  })

  // 真实数据包（tour.json）优先：主进程记忆的目录直接读取，无记录则弹目录选择框；
  // 用户取消/读取失败时回退内置演示包（demo 为临时调试数据，真实数据验证通过后整体下线）
  let tour = null
  try {
    const data = await api.loadTourData()
    if (data) {
      tour = buildTourFromManifest(data.rootPath, data.manifest, data.markerRingPath, data.floorPlanPath)
      isDemoData.value = false
    }
  } catch (err) {
    console.warn('[tour] 真实数据加载失败，回退演示数据：', err)
  }
  if (!tour) {
    try {
      const demo = await api.loadTourDemo()
      tour = buildDemoTour(demo.rootPath)
    } catch (err) {
      loading.value = {
        visible: true,
        text: '全景数据缺失（真实数据包未就绪且演示包缺失）：' + errText(err),
      }
      return
    }
  }
  tourScenes.value = tour.scenes
  tourBannerOrder.value = tour.bannerOrder || []
  hasModel.value = Boolean(tour.modelUrl)
  hasPlan.value = Boolean(tour.planImage)

  viewer = new PanoramaViewer(
    containerRef.value,
    {
      onSceneChange: (id) => {
        currentId.value = id
      },
      onModeChange: (m) => {
        mode.value = m
      },
      onFade: (v) => {
        fadeOpacity.value = v
      },
      onZoomHud: (text) => showZoomHud(text),
      onLoadingChange: (state) => {
        loading.value = state
      },
      onPlanUpdate: (list) => {
        planSites.value = list
      },
    },
    { markerRingUrl: tour.markerRingUrl, panoMode: tour.panoMode, floorY: tour.floorY }
  )
  viewer.registerScenes(tour.scenes, tour.connections, tour.modelUrl, tour.planImage)
  // 落位到指定站（工作台选中站位进入），缺省首站
  const startId = typeof route.query.station === 'string' && tour.scenes.some((s) => s.id === route.query.station)
    ? route.query.station
    : tour.scenes[0]?.id
  if (startId) viewer.enter(startId)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('mousemove', scheduleUiHide)
  clearTimeout(uiHideTimer)
  clearTimeout(showZoomHud._t)
  offFullscreenChange?.()
  // 离开漫游页必须退出系统全屏，避免残留
  if (isFullscreen.value) api.setFullscreen(false)?.catch(() => {})
  viewer?.dispose()
  viewer = null
})
</script>

<template>
  <div class="tour-page">
    <div ref="containerRef" class="canvas-wrap" />

    <!-- 户型俯视标注层（DOM 层，跟随引擎投影坐标） -->
    <FloorPlanOverlay
      :sites="planSites"
      :visible="mode === 'floorplan'"
      @enter="viewer?.enterSite($event)"
    />

    <!-- 模式切换黑屏过渡 -->
    <div class="fade-veil" :style="{ opacity: fadeOpacity }" />

    <!-- 悬浮控件层：静止自动隐藏 -->
    <div class="tour-ui" :class="{ hidden: !uiVisible }">
      <header class="top-bar">
        <button class="chip back-btn" @click="goBack">
          <svg viewBox="0 0 24 24" fill="none">
            <path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          返回工作台
        </button>
        <span class="divider" />
        <span class="page-title">{{ isDemoData ? '全景漫游（演示数据）' : '全景漫游' }}</span>
        <span class="divider" />
        <span class="scene-name">{{ currentSceneName }}</span>
      </header>

      <button class="chip fs-btn" :title="isFullscreen ? '退出全屏（Esc）' : '进入全屏（F11）'" @click="toggleFullscreen">
        <svg v-if="!isFullscreen" viewBox="0 0 24 24" fill="none">
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <svg v-else viewBox="0 0 24 24" fill="none">
          <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>

      <ModeMenu :mode="mode" :has-model="hasModel" :has-plan="hasPlan" @change="viewer?.setMode($event)" />

      <ControlBar
        :scenes="bannerScenes"
        :current-id="currentId"
        @switch="viewer?.enterSite($event)"
        @reset="viewer?.resetView()"
      />

      <Transition name="hud">
        <div v-if="zoomHud" class="zoom-hud">{{ zoomHud }}</div>
      </Transition>
    </div>

    <LoadingMask :visible="loading.visible" :text="loading.text" />
  </div>
</template>

<style scoped>
.tour-page {
  position: fixed;
  inset: 0;
  background: #0b0e14;
  overflow: hidden;
}

.canvas-wrap {
  position: absolute;
  inset: 0;
}

.fade-veil {
  position: absolute;
  inset: 0;
  background: #000;
  pointer-events: none;
  z-index: 30;
}

/* 悬浮控件层：容器不拦截事件，子控件各自可点；静止 3s 整层淡出 */
.tour-ui {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 40;
  transition: opacity 0.4s ease;
}

.tour-ui.hidden {
  opacity: 0;
}

.tour-ui > * {
  pointer-events: auto;
}

.top-bar {
  position: absolute;
  top: 14px;
  left: 16px;
  display: flex;
  align-items: center;
  gap: 12px;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 9px 14px;
  border-radius: 999px;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.85);
  background: rgba(13, 17, 27, 0.72);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
  transition: all 0.2s ease;
}

.chip:hover {
  color: #fff;
  background: rgba(40, 52, 80, 0.85);
}

.chip svg {
  width: 16px;
  height: 16px;
}

.divider {
  width: 1px;
  height: 16px;
  background: rgba(255, 255, 255, 0.18);
}

.page-title {
  font-size: 13px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.92);
  letter-spacing: 0.5px;
}

.scene-name {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.75);
}

.fs-btn {
  position: absolute;
  top: 14px;
  right: 72px;
  width: 42px;
  height: 42px;
  padding: 0;
  justify-content: center;
}

.fs-btn svg {
  width: 19px;
  height: 19px;
}

.zoom-hud {
  position: absolute;
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
  padding: 6px 14px;
  border-radius: 999px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.9);
  background: rgba(13, 17, 27, 0.72);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.1);
}

.hud-enter-active,
.hud-leave-active {
  transition: all 0.25s ease;
}

.hud-enter-from,
.hud-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(-8px);
}
</style>
