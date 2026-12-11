<template>
  <div class="workbench">
    <header class="wb-header">
      <button class="btn btn-back" @click="goHome">
        <span>返回</span>
      </button>
      <div class="wb-title">
        <h1 :title="project?.rootPath">{{ project ? project.name : '加载中…' }}</h1>
        <span class="root-path">{{ project?.rootPath || '' }}</span>
      </div>
      <div class="wb-actions">
        <button class="btn" :disabled="!project" @click="openDataDir">打开数据目录</button>
        <button class="btn" :disabled="!project || running" @click="rescan">重新扫描</button>
        <button v-if="!running" class="btn primary" :disabled="!project" @click="run">运行算法</button>
        <button v-else class="btn danger" @click="cancelRun">取消</button>
      </div>
    </header>

    <div v-if="loadError" class="wb-error panel">
      <span>{{ loadError }}</span>
      <button class="btn" @click="goHome">返回首页</button>
    </div>

    <div v-else-if="!project" class="state-tip">加载中…</div>

    <template v-else>
      <div class="wb-main">
        <!-- 左侧目录树：磁盘原样结构 -->
        <aside class="wb-tree panel">
          <div class="tree-scroll">
            <template v-if="treeRows.length">
              <button
                v-for="row in treeRows"
                :key="row.node.path"
                class="tree-node"
                :class="{
                  active: isActive(row.node),
                  'non-clickable': !canSelect(row.node) && !hasChildren(row.node),
                }"
                :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
                :title="`${row.node.path}${row.node.size ? `（${formatSize(row.node.size)}）` : ''}`"
                @click="onNodeClick(row.node)"
                @keydown.right.prevent="setExpanded(row.node, true)"
                @keydown.left.prevent="setExpanded(row.node, false)"
              >
                <span
                  class="chevron"
                  v-if="hasChildren(row.node)"
                  v-html="expandedMap[row.node.path] ? SVG_CHEVRON_DOWN : SVG_CHEVRON_RIGHT"
                  @click.stop="setExpanded(row.node, !expandedMap[row.node.path])"
                ></span>
                <span class="chevron" v-else></span>
                <span class="node-icon" v-html="nodeIcon(row.node)"></span>
                <span class="node-name">{{ row.node.name }}</span>
                <span class="node-size" v-if="row.node.type === 'cloud' && row.node.size">{{ formatSize(row.node.size) }}</span>
              </button>
            </template>
            <div v-else class="tree-empty">
              {{ treeError || '目录为空' }}
            </div>
          </div>
        </aside>

        <section class="wb-view panel">
          <div class="pane-head">
            <div class="view-modes" role="group" aria-label="浏览模式">
              <button
                v-for="mode in viewModes"
                :key="mode.id"
                class="btn sm"
                :aria-pressed="viewMode === mode.id"
                @click="viewMode = mode.id"
              >{{ mode.label }}</button>
            </div>
            <span class="pane-sub" :title="activePath">{{ activeName }}</span>
          </div>
          <div class="pane-body">
            <div v-if="!activePath" class="pane-empty">{{ activeMode.prompt }}</div>
            <PanoViewer v-else-if="viewMode === 'pano'" :pano-path="activePath" :reload-key="reloadKey" />
            <TourViewer
              v-else-if="viewMode === 'tour'"
              :key="`${activePath}:${reloadKey}`"
              :project-id="id"
              :source-path="activePath"
              :reload-key="reloadKey"
            />
            <PointCloudCanvas v-else :cloud-path="activePath" :label="activeName" :reload-key="reloadKey" />
          </div>
        </section>
      </div>

      <!-- 底部日志区 -->
      <footer class="wb-log panel">
        <div class="log-head">
          <span class="pane-title">运行日志</span>
          <div v-if="steps.length" class="steps">
            <span v-for="s in steps" :key="s.id" class="step" :class="s.status">{{ s.label }}</span>
          </div>
          <button class="btn sm" @click="clearLogs">清空</button>
        </div>
        <div v-if="progress" class="algo-progress">
          <span class="progress-text">
            <template v-if="progress.stationCount > 1">站点 {{ progress.stationIndex }}/{{ progress.stationCount }} · </template>{{ progress.stageLabel }}
          </span>
          <div class="progress-track">
            <div class="progress-fill" :style="{ width: progress.percent + '%' }"></div>
          </div>
          <span class="progress-percent">{{ progress.percent }}%</span>
        </div>
        <div ref="logScrollRef" class="log-body">
          <div v-for="(l, i) in logs" :key="i" class="log-line" :class="l.level">{{ l.text }}</div>
          <div v-if="logs.length === 0" class="log-empty">
            日志为空。点击右上角「运行算法」开始处理（调用 gpd.exe），输出将实时显示在此。
          </div>
        </div>
      </footer>
    </template>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import api, { errText, formatSize } from '../api/ipc'
import PanoViewer from '../components/PanoViewer.vue'
import PointCloudCanvas from '../components/PointCloudCanvas.vue'
import TourViewer from '../components/TourViewer.vue'

const props = defineProps({
  id: { type: String, required: true },
})

const router = useRouter()
const project = ref(null)
const loadError = ref('')
const running = ref(false)
// 重新扫描或算法结束后，已选文件可能更新。
const reloadKey = ref(0)

// ===== 目录树 =====
const tree = ref(null)
const treeError = ref('')
const expandedMap = reactive({})
const viewModes = [
  { id: 'pano', label: '全景', prompt: '在左侧选择一张全景图（例如 panorama.png）' },
  { id: 'tour', label: '全景漫游', prompt: '在左侧选择漫游文件夹或 tour.json' },
  { id: 'cloud', label: '点云渲染', prompt: '在左侧选择点云文件（PLY 或 TXT）' },
]
const viewMode = ref('pano')
const selectedPaths = reactive({ pano: '', tour: '', cloud: '' })
const activeMode = computed(() => viewModes.find(mode => mode.id === viewMode.value))
const activePath = computed(() => selectedPaths[viewMode.value])
const activeName = computed(() => baseName(activePath.value))

const steps = ref([])
// 算法运行进度（由主进程解析 gpd 日志推算）：{stationIndex,stationCount,stage,stageLabel,percent}
const progress = ref(null)
const logs = ref([])
const logScrollRef = ref(null)

let offEvent = null

/** 目录节点是否有可展开子项（深度截断的目录不再展开） */
function hasChildren(node) {
  return node.type === 'dir' && !node.depthLimited && Array.isArray(node.children) && node.children.length > 0
}

// ===== 树图标（VSCode 风格 SVG，文件统一形态、不做类型配色区分）=====
const SVG_CHEVRON_RIGHT = '<svg viewBox="0 0 16 16"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
const SVG_CHEVRON_DOWN = '<svg viewBox="0 0 16 16"><path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
const SVG_FOLDER_CLOSED = '<svg viewBox="0 0 16 16"><path d="M1.5 3h5L8 4.5h6.5V13H1.5V3z" fill="currentColor"/></svg>'
const SVG_FOLDER_OPEN = '<svg viewBox="0 0 16 16"><path d="M1.5 3h5L8 4.5h6V7H4.6L2.3 13H1.5V3z" fill="currentColor"/><path d="M3.6 14l2.2-6.3h9.7L13.3 14H3.6z" fill="currentColor" opacity="0.5"/></svg>'
const SVG_FILE = '<svg viewBox="0 0 16 16"><path d="M4 1.5h5.2L13 5.3v9.2H4V1.5z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9 1.8v3.7h3.7" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>'

function nodeIcon(node) {
  if (node.type === 'dir') return expandedMap[node.path] ? SVG_FOLDER_OPEN : SVG_FOLDER_CLOSED
  if (node.type === 'more') return ''
  return SVG_FILE
}

/** 展开状态扁平化为可见行（目录在前文件在后已由扫描保证） */
const treeRows = computed(() => {
  const rows = []
  if (!tree.value) return rows
  const walk = (node, depth) => {
    rows.push({ node, depth })
    if (node.type === 'dir' && expandedMap[node.path]) {
      for (const c of node.children || []) walk(c, depth + 1)
    }
  }
  walk(tree.value, 0)
  return rows
})

/** 取路径文件名 */
function baseName(path) {
  if (!path) return ''
  const parts = path.replace(/\//g, '\\').split('\\')
  return parts[parts.length - 1]
}

function isActive(node) {
  return node.path === activePath.value
}

function canSelect(node) {
  if (viewMode.value === 'pano') return node.type === 'image'
  if (viewMode.value === 'tour') return node.type === 'tour' || node.hasTour
  return node.type === 'cloud'
}

function setExpanded(node, expanded) {
  if (hasChildren(node)) expandedMap[node.path] = expanded
}

function onNodeClick(node) {
  if (canSelect(node)) selectedPaths[viewMode.value] = node.path
  else setExpanded(node, !expandedMap[node.path])
}

function expandDefault(node, depth = 0) {
  if (!node || node.type !== 'dir') return
  expandedMap[node.path] = true
  if (depth < 1) {
    for (const c of node.children || []) {
      if (c.type === 'dir') expandDefault(c, depth + 1)
    }
  }
}

async function loadTree() {
  treeError.value = ''
  try {
    tree.value = await api.scanTree(props.id)
    expandDefault(tree.value)
  } catch (e) {
    tree.value = null
    treeError.value = errText(e)
  }
}

// ===== 数据加载 =====
async function load() {
  loadError.value = ''
  project.value = null
  try {
    const p = await api.getProject(props.id)
    if (!p) {
      loadError.value = '项目不存在（可能已被移除）'
      return
    }
    project.value = p
    await loadTree()
  } catch (e) {
    loadError.value = errText(e)
  }
}

async function rescan() {
  try {
    project.value = await api.rescanProject(props.id)
    await loadTree()
    reloadKey.value++
    appendLog('已重新扫描项目产物')
  } catch (e) {
    appendLog(`扫描失败: ${errText(e)}`, 'warn')
  }
}

function goHome() {
  router.push({ name: 'home' })
}

function openDataDir() {
  if (project.value) api.openPath(project.value.rootPath)
}

// ===== 管线运行 =====
async function run() {
  if (running.value) return
  running.value = true
  try {
    // 异步执行，进度通过 pipeline 事件流接收；预检失败（未配置 gpd.exe 等）在此 reject
    await api.runPipeline({ projectId: props.id })
  } catch (e) {
    running.value = false
    appendLog(errText(e), 'warn')
    alert(errText(e))
  }
}

async function cancelRun() {
  try {
    await api.cancelPipeline()
  } catch (e) {
    appendLog(`取消失败: ${errText(e)}`, 'warn')
  }
}

function finishRunningSteps(status) {
  for (const s of steps.value) {
    if (s.status === 'running') s.status = status
  }
}

function handleEvent(ev) {
  if (ev.type === 'plan') {
    steps.value = ev.steps.map((s) => ({ ...s, status: 'pending' }))
    progress.value = null
  } else if (ev.type === 'step') {
    const s = steps.value.find((x) => x.id === ev.id)
    if (s) s.status = ev.status
    if (ev.status === 'error' && ev.detail) appendLog(ev.detail, 'warn')
  } else if (ev.type === 'progress') {
    progress.value = ev
  } else if (ev.type === 'log') {
    appendLog(ev.text, ev.level)
  } else if (ev.type === 'done') {
    running.value = false
    finishRunningSteps(ev.ok ? 'success' : 'error')
    progress.value = null
    if (ev.ok) {
      appendLog(`处理完成，耗时 ${(ev.elapsedMs / 1000).toFixed(1)}s`)
      if (ev.scan && project.value) project.value.scan = ev.scan
      loadTree()
      reloadKey.value++
    } else {
      appendLog(`处理失败: ${ev.error}`, 'warn')
    }
  } else if (ev.type === 'cancelled') {
    running.value = false
    finishRunningSteps('error')
    progress.value = null
    appendLog('已取消', 'warn')
  }
}

// ===== 日志 =====
function appendLog(text, level = 'info') {
  const t = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  logs.value.push({ text: `[${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}] ${text}`, level })
  if (logs.value.length > 2000) logs.value.splice(0, logs.value.length - 2000)
  nextTick(() => {
    const el = logScrollRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function clearLogs() {
  logs.value = []
  steps.value = []
  progress.value = null
}

watch(() => props.id, () => {
  viewMode.value = 'pano'
  for (const mode of viewModes) selectedPaths[mode.id] = ''
  load()
})

onMounted(async () => {
  offEvent = api.onPipelineEvent(handleEvent)
  await load()
  // 页面刷新后事件流丢失，用运行状态恢复按钮形态
  try {
    running.value = await api.isPipelineRunning()
  } catch {
    running.value = false
  }
})

onBeforeUnmount(() => {
  if (offEvent) offEvent()
})
</script>

<style scoped>
.workbench {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.wb-header {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
  flex-shrink: 0;
}
.btn-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.btn-back .ico-back {
  width: 14px;
  height: 14px;
  transition: transform 0.18s ease;
}
.btn-back:hover .ico-back {
  transform: translateX(-2px);
}
.wb-title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.wb-title h1 {
  font-size: 15px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.root-path {
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wb-actions {
  display: flex;
  gap: 8px;
}
.wb-error {
  margin: 24px auto;
  max-width: 520px;
  padding: 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  color: var(--text-dim);
  font-size: 13px;
}
.state-tip {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-dim);
}
.wb-main {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 12px;
  padding: 12px;
}

/* ===== 左侧目录树 ===== */
.wb-tree {
  width: 300px;
  flex-shrink: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.tree-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}
.tree-node {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  color: var(--text);
  text-align: left;
  font-size: 12px;
  border-radius: var(--radius-sm);
}
.tree-node:hover {
  background: var(--bg-panel-hover);
}
.tree-node.active {
  background: rgba(76, 141, 255, 0.15);
  color: var(--accent);
}
.tree-node.non-clickable {
  cursor: default;
  color: var(--text-faint);
}
.chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-faint);
}
.chevron :deep(svg) {
  width: 14px;
  height: 14px;
  display: block;
}
.node-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-dim);
}
.node-icon :deep(svg) {
  width: 15px;
  height: 15px;
  display: block;
}
.node-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.node-size {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--text-faint);
  font-family: var(--font-mono);
}
.tree-empty {
  padding: 8px 10px;
  font-size: 11px;
  color: var(--text-faint);
  line-height: 1.6;
}

/* ===== 右侧浏览区 ===== */
.wb-view {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.pane-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.pane-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-dim);
  flex-shrink: 0;
}
.pane-sub {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
}
.view-modes {
  display: flex;
  flex-shrink: 0;
  gap: 6px;
}
.view-modes .btn[aria-pressed='true'] {
  color: var(--accent);
  border-color: var(--accent);
  background: rgba(76, 141, 255, 0.12);
}
.pane-body {
  flex: 1;
  min-height: 0;
  padding: 8px;
  position: relative;
}
.pane-empty {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-faint);
  font-size: 13px;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
}

/* ===== 底部日志区 ===== */
.wb-log {
  height: 190px;
  flex-shrink: 0;
  margin: 0 12px 12px;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.log-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.steps {
  flex: 1;
  display: flex;
  gap: 8px;
  overflow: hidden;
}
.step {
  font-size: 11px;
  color: var(--text-faint);
  padding: 2px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  white-space: nowrap;
}
.step.running {
  color: var(--accent);
  border-color: rgba(76, 141, 255, 0.4);
}
.step.success {
  color: var(--success);
}
.step.error {
  color: var(--error);
}
.btn.sm {
  padding: 3px 10px;
  font-size: 11px;
}
.log-body {
  flex: 1;
  overflow-y: auto;
  padding: 8px 12px;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.8;
  /* 全局 body 禁用了文字选中，日志区恢复可选中复制 */
  user-select: text;
  cursor: text;
}
.log-line {
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--text-dim);
}
.log-line.warn {
  color: var(--warn);
}
.log-empty {
  color: var(--text-faint);
}
/* ===== 算法运行进度条 ===== */
.algo-progress {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.progress-text {
  font-size: 11px;
  color: var(--text-dim);
  white-space: nowrap;
}
.progress-track {
  flex: 1;
  height: 5px;
  border-radius: 3px;
  background: #21262d;
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  border-radius: 3px;
  background: linear-gradient(90deg, #1f6feb, #4c8dff);
  transition: width 0.4s ease;
}
.progress-percent {
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--accent);
  min-width: 34px;
  text-align: right;
}
</style>
