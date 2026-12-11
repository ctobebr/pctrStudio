<template>
  <div class="tour-viewer">
    <canvas
      ref="canvasRef"
      aria-label="全景漫游画面"
      @pointerdown="beginDrag"
      @pointermove="dragView"
      @pointerup="endDrag"
      @pointercancel="endDrag"
      @lostpointercapture="endDrag"
      @wheel.prevent="zoomView"
    />
    <div v-if="!currentId" class="tour-message" role="status">{{ error || '正在加载漫游…' }}</div>
    <template v-else>
      <div class="tour-toolbar">
        <label class="station-label">
          站点
          <select :value="targetId || currentId" :disabled="busy" @change="selectStation($event.target.value)">
            <option v-for="station in tour.scenes" :key="station.id" :value="station.id">{{ station.name }}</option>
          </select>
        </label>
        <button v-if="floorplanUrl" class="btn sm" :aria-expanded="showPlan" @click="showPlan = !showPlan">平面图</button>
        <button class="btn sm" :disabled="busy" @click="resetView">重置视角</button>
        <span v-if="needsReview" class="quality" :title="qualityText">定位待复核</span>
      </div>
      <div class="hotspots">
        <button
          v-for="pin in pins"
          :key="pin.id"
          class="hotspot"
          :style="{ left: `${pin.x}%`, top: `${pin.y}%` }"
          :aria-label="`前往 ${pin.name}`"
          @click="selectStation(pin.id)"
        >{{ pin.label }}</button>
      </div>
      <img v-if="showPlan" class="floorplan" :src="floorplanUrl" alt="当前项目的站点平面图" />
      <p class="tour-hint" :class="{ error }" role="status">
        {{ error || (targetId ? `前往 ${scenes.get(targetId)?.name || targetId}…` : '拖动环视 · 滚轮缩放 · 点击地面标记换站') }}
      </p>
    </template>
  </div>
</template>

<script setup>
import { computed, ref, shallowRef, onMounted, onBeforeUnmount } from 'vue'
import api, { errText, localfileUrl } from '../api/ipc'
import { createTourRenderer, viewBasis } from '../composables/tourRenderer'

const props = defineProps({
  projectId: { type: String, required: true },
  sourcePath: { type: String, required: true },
  reloadKey: { type: Number, default: 0 },
})

const canvasRef = ref(null)
const tour = shallowRef(null)
const currentId = ref('')
const targetId = ref('')
const pins = ref([])
const error = ref('')
const showPlan = ref(false)
const busy = computed(() => Boolean(targetId.value))
const scenes = computed(() => new Map(tour.value?.scenes.map(scene => [scene.id, scene])))
const quality = computed(() => tour.value?.status)
const qualityText = computed(() => [quality.value?.registration, quality.value?.bundle].filter(Boolean).join(' / '))
const needsReview = computed(() => quality.value?.registration === 'ambiguous' || quality.value?.bundle === 'initial_retained')
const assetUrl = file => `${localfileUrl(file)}?reload=${props.reloadKey}`
const floorplanUrl = computed(() => tour.value?.floorplan ? assetUrl(tour.value.floorplan) : '')

const initialView = { yaw: 0, pitch: 0, fov: 75 }
let view = { ...initialView }
let drag = null
let renderer = null
let observer = null
let animation = null
let frame = 0
let disposed = false
const walkDuration = 1000
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
function ease(value) {
  const t = clamp(value, 0, 1)
  return t * t * (3 - 2 * t)
}

function updatePins(scene, basis) {
  const aspect = canvasRef.value.clientWidth / Math.max(canvasRef.value.clientHeight, 1)
  const visible = []
  for (const id of tour.value.connections[scene.id]) {
    const target = scenes.value.get(id)
    const delta = target.marker.map((value, axis) => value - scene.position[axis])
    delta[1] += 0.03
    const depth = dot(delta, basis.forward)
    if (depth <= 0) continue
    const x = dot(delta, basis.right) / (depth * basis.scale * aspect)
    const y = dot(delta, basis.up) / (depth * basis.scale)
    if (Math.abs(x) <= 1 && Math.abs(y) <= 1) {
      visible.push({ id, name: target.name, label: target.name.replace(/^Batch_/i, ''), x: (x + 1) * 50, y: (1 - y) * 50 })
    }
  }
  pins.value = visible
}

function requestDraw() {
  if (!frame && !disposed) frame = requestAnimationFrame(draw)
}

function draw(now) {
  frame = 0
  const scene = scenes.value.get(currentId.value)
  if (!scene || !renderer) return
  const basis = viewBasis(view)
  if (animation) {
    animation.start ??= now
    const progress = Math.min((now - animation.start) / walkDuration, 1)
    if (progress < 1) {
      // Only the eye moves. Both world orientation and FOV are unchanged during the walk.
      const distanceFraction = ease(progress)
      const eye = scene.position.map((value, axis) => value + animation.delta[axis] * distanceFraction)
      renderer.draw(scene, basis, { ...animation, eye, blend: ease((distanceFraction - 0.15) / 0.7) })
      requestDraw()
      return
    }
    arrive(animation.target.id)
    return
  }
  renderer.draw(scene, basis)
  if (!busy.value) updatePins(scene, basis)
}

function arrive(id) {
  animation = null
  currentId.value = id
  targetId.value = ''
  renderer.trimTextures(id)
  requestDraw()
}

async function selectStation(id) {
  const target = scenes.value.get(id)
  if (disposed || busy.value || !target || id === currentId.value) return
  const from = scenes.value.get(currentId.value)
  targetId.value = id
  pins.value = []
  drag = null
  error.value = ''
  try {
    await renderer.loadTexture(id, assetUrl(target.panorama))
    if (disposed) return
    if (from && tour.value.connections[from.id].includes(id)) {
      const delta = target.position.map((value, axis) => value - from.position[axis])
      animation = {
        target,
        delta,
        center: from.position.map((value, axis) => value + delta[axis] / 2),
        radius: Math.max(4, Math.hypot(...delta) * 1.1),
        start: null,
      }
      requestDraw()
    } else {
      arrive(id)
    }
  } catch (e) {
    if (disposed) return
    targetId.value = ''
    error.value = `无法加载站点 ${target.name}：${errText(e)}`
    requestDraw()
  }
}

function beginDrag(event) {
  if (busy.value || !currentId.value || event.button !== 0) return
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
  event.currentTarget.setPointerCapture(drag.id)
}

function dragView(event) {
  if (!drag || event.pointerId !== drag.id) return
  view.yaw -= (event.clientX - drag.x) * 0.004
  view.pitch = clamp(view.pitch + (event.clientY - drag.y) * 0.004, -1.5, 1.5)
  drag.x = event.clientX
  drag.y = event.clientY
  requestDraw()
}

function endDrag(event) {
  if (drag?.id === event.pointerId) drag = null
}

function zoomView(event) {
  if (busy.value || !currentId.value) return
  view.fov = clamp(view.fov + event.deltaY * 0.03, 35, 100)
  requestDraw()
}

function resetView() {
  if (busy.value) return
  view = { ...initialView }
  requestDraw()
}

onMounted(async () => {
  try {
    const data = await api.loadTour(props.projectId, props.sourcePath)
    if (disposed) return
    tour.value = data
    renderer = createTourRenderer(canvasRef.value)
    observer = new ResizeObserver(requestDraw)
    observer.observe(canvasRef.value)
    await selectStation(data.scenes[0].id)
  } catch (e) {
    if (!disposed) error.value = `无法打开全景漫游：${errText(e)}`
  }
})

onBeforeUnmount(() => {
  disposed = true
  cancelAnimationFrame(frame)
  observer?.disconnect()
  renderer?.dispose()
})
</script>

<style scoped>
.tour-viewer { position: relative; width: 100%; height: 100%; overflow: hidden; background: var(--bg); border-radius: var(--radius); }
canvas { display: block; width: 100%; height: 100%; touch-action: none; cursor: grab; }
canvas:active { cursor: grabbing; }
.tour-message { position: absolute; inset: 0; display: grid; place-items: center; padding: 12px; color: var(--text-dim); }
.tour-toolbar, .tour-hint { position: absolute; padding: 7px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: rgba(13, 17, 23, 0.86); }
.tour-toolbar { top: 12px; left: 12px; right: auto; max-width: calc(100% - 24px); display: flex; align-items: center; flex-wrap: wrap; gap: 8px; z-index: 2; }
.station-label { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.station-label select { min-width: 100px; max-width: 190px; color: var(--text); background: var(--bg-panel); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 3px 6px; }
.quality { color: var(--warn); font-size: 12px; }
.tour-hint { bottom: 12px; left: 12px; max-width: calc(100% - 24px); color: var(--text-dim); font-size: 12px; margin: 0; pointer-events: none; }
.tour-hint.error { color: var(--error); }
.hotspots { position: absolute; inset: 0; pointer-events: none; }
.hotspot { position: absolute; transform: translate(-50%, -50%); pointer-events: auto; color: white; background: #1c3a62d9; border: 2px solid white; border-radius: 24px; padding: 5px 8px; font-size: 12px; }
.hotspot:hover, .hotspot:focus-visible { background: var(--accent); }
.floorplan { position: absolute; right: 12px; top: 57px; width: min(43%, 390px); max-height: calc(100% - 108px); object-fit: contain; border: 1px solid var(--border); border-radius: var(--radius-sm); background: white; }
</style>
